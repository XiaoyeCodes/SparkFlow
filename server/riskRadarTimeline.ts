import { Agent, ProxyAgent, fetch as upstreamFetch } from 'undici';
import { alternateRoute } from './alternateRoute.ts';
import { configuredProxy, publicStateDirectory } from './runtimeConfig.ts';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

type Ticker = 'VOO' | 'QQQ';
type Point = { date: string; value: number };
type PricePoint = { date: string; close: number };

export type RiskTimelineValues = {
  marketCapRatio: number;
  cape: number;
  tenYear: number;
  twoYear: number;
  fear: number;
  price: number;
  sma: number;
  pe: number | null;
  volatility: number;
  drawdown: number;
  creditSpread: number;
  nfci: number;
  vix: number;
  debtService: number | null;
  priorCurveMin: number | null;
};

export type RiskTimelinePoint = {
  date: string;
  values: RiskTimelineValues;
  sentimentMode: 'cnn' | 'price-proxy';
  valuationMode: 'trailing' | 'scaled-forward' | 'unavailable';
};

export type RiskTimelinePayload = {
  generatedAt: string;
  period: { requestedYears: number; start: string; end: string };
  series: Array<{
    ticker: Ticker;
    proxyLabel: string;
    firstDate: string;
    lastDate: string;
    points: RiskTimelinePoint[];
  }>;
  sources: Array<{ label: string; url: string }>;
  methodology: string[];
  cache?: {
    storedAt: string;
    checkedAt: string;
    nextCheckAt: string;
    refreshing: boolean;
    stale: boolean;
    error: string | null;
  };
};

const DAY = 86_400_000;
const CACHE_MS = 60 * 60_000;
const MAX_STALE_MS = 14 * DAY;
const CACHE_FILE = path.join(publicStateDirectory(), 'risk-radar-timeline.json');
const proxyUrl = configuredProxy('SPARKFLOW_VALUATION_PROXY');
const proxy = proxyUrl ? new ProxyAgent(proxyUrl) : new Agent();
type TimelineCache = { at: number; checkedAt: number; value: RiskTimelinePayload; error: string | null };
let cache: TimelineCache | null = null;
let flight: Promise<RiskTimelinePayload> | null = null;
let restoreFlight: Promise<void> | null = null;

// An expired snapshot can still describe the past, but must never feed the
// current gauge or be re-saved as a new observation.
type StressInputs = Pick<RiskTimelineValues, 'creditSpread' | 'nfci' | 'vix' | 'debtService' | 'priorCurveMin'>;
let archive: RiskTimelinePayload | undefined;
let stress: Partial<Record<Ticker, { date: string; values: StressInputs }>> = {};
let failureAt = 0;
let failedSources: string[] = [];

export function riskTimelineRecovery(knownArchive?: string) {
  return {
    archive: knownArchive === archive?.generatedAt ? undefined : archive,
    stress, failedSources, refreshing: Boolean(flight),
  };
}

const SOURCE_URLS = {
  marketCap: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=NCBEILQ027S',
  gdp: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=GDP',
  tenYear: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10',
  twoYear: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2',
  cape: 'https://www.multpl.com/shiller-pe/table/by-month',
  spxPe: 'https://www.multpl.com/s-p-500-pe-ratio/table/by-month',
  ndxPe: 'https://historyofmarket.com/api/ndx/forward-pe.json',
  sentiment: 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata/2021-02-01',
  creditSpread: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=BAA10Y',
  nfci: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=NFCI',
  vix: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS',
  debtService: 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=TDSP',
} as const;

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value));
}

function plainText(value: string) {
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;|&#xA0;/gi, ' ').replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Math.min(0x10ffff, parseInt(code, 16))))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Math.min(0x10ffff, Number(code))))
    .replace(/\s+/g, ' ').trim();
}

async function fetchSource<T>(url: string, decode: (text: string, headers: { get(name: string): string | null }) => T, timeoutMs = 18_000) {
  const directFirst = new URL(url).hostname.endsWith('stlouisfed.org') || new URL(url).hostname === 'historyofmarket.com';
  const attempt = async (dispatcher?: ProxyAgent | Agent, stop?: AbortSignal) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await upstreamFetch(url, {
      dispatcher,
      signal: stop ? AbortSignal.any([stop, timeout]) : timeout,
      headers: {
        'User-Agent': 'Mozilla/5.0 SparkFlow/1.0',
        Accept: 'text/html,application/json,text/csv,*/*',
        ...(url.includes('dataviz.cnn.io') ? { Referer: 'https://www.cnn.com/markets/fear-and-greed', Origin: 'https://www.cnn.com' } : {}),
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP_${response.status}`);
    }
    const text = await response.text();
    if (text.length > 9_000_000) throw new Error('RISK_TIMELINE_RESPONSE_TOO_LARGE');
    // Validate inside the route race. A redirect to an HTML error page must
    // not cancel a healthy alternative or poison the retry cache.
    return decode(text, response.headers);
  };
  if (!proxyUrl) return attempt();
  return alternateRoute(signal => attempt(directFirst ? undefined : proxy, signal),
    signal => attempt(directFirst ? proxy : undefined, signal), 2200);
}

function parseFred(csv: string, id: string): Point[] {
  const rows = csv.trim().split(/\r?\n/);
  const header = rows.shift()?.split(',') || [];
  const dateIndex = header.findIndex(value => /DATE/i.test(value));
  const valueIndex = header.findIndex(value => value.trim() === id);
  if (dateIndex < 0 || valueIndex < 0) return [];
  return rows.flatMap((row) => {
    const columns = row.split(',');
    const rawValue = columns[valueIndex]?.trim();
    const value = Number(rawValue);
    const date = columns[dateIndex]?.trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && rawValue && rawValue !== '.' && finite(value) ? [{ date, value }] : [];
  });
}

const fredIds = {
  tenYear: 'DGS10', twoYear: 'DGS2', creditSpread: 'BAA10Y', nfci: 'NFCI',
  vix: 'VIXCLS', debtService: 'TDSP', marketCap: 'NCBEILQ027S', gdp: 'GDP',
} as const;
type FredKey = keyof typeof fredIds;
// Eight allowlisted series only. Repeated attempts to recover a different
// source can reuse a valid response within the publisher's freshness window.
const fredCache = new Map<FredKey, { points: Point[]; until: number }>();

async function loadFred(key: FredKey, force: boolean) {
  const cached = fredCache.get(key);
  if (!force && cached && cached.until > Date.now()) return cached.points;
  fredCache.delete(key);
  return fetchSource(SOURCE_URLS[key], (text, headers) => {
    const points = parseFred(text, fredIds[key]);
    if (!points.length || points.some((row, i) => !Number.isFinite(Date.parse(row.date))
      || (i > 0 && row.date <= points[i - 1].date))) throw new Error('RISK_FRED_INVALID');
    const policy = headers.get('cache-control') || '';
    const maxAge = Number(policy.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1] || 0);
    const now = Date.now();
    const age = Math.max(0, Number(headers.get('age') || 0) * 1000, now - (Date.parse(headers.get('date') || '') || now));
    const ttl = Math.min(300_000, maxAge * 1000 - age);
    if (/\bpublic\b/i.test(policy) && !/no-store|no-cache|private/i.test(policy) && ttl > 0) {
      fredCache.set(key, { points, until: now + ttl });
    }
    return points;
  });
}

function parseMultpl(html: string): Point[] {
  const points: Point[] = [];
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(cell => plainText(cell[1]));
    if (cells.length !== 2) continue;
    const stamp = Date.parse(`${cells[0]} UTC`);
    const value = Number(cells[1].replace(/[^\d.\-]/g, ''));
    if (Number.isFinite(stamp) && finite(value) && value > 0) points.push({ date: new Date(stamp).toISOString().slice(0, 10), value });
  }
  return points.sort((a, b) => a.date.localeCompare(b.date));
}

function parseYahoo(payload: string, ticker: 'SPY' | 'QQQ'): PricePoint[] {
  const result = JSON.parse(payload)?.chart?.result?.[0];
  if (result?.meta?.symbol !== ticker) throw new Error('RISK_PRICE_SYMBOL_MISMATCH');
  const timestamps = Array.isArray(result?.timestamp) ? result.timestamp as number[] : [];
  const closes = Array.isArray(result?.indicators?.quote?.[0]?.close) ? result.indicators.quote[0].close as unknown[] : [];
  const points = timestamps.flatMap((timestamp, index) => {
    const close = Number(closes[index]);
    return finite(close) && close > 0 ? [{ date: new Date(timestamp * 1000).toISOString().slice(0, 10), close }] : [];
  });
  if (points.length < 253 || points.some((p, i) => i > 0 && p.date <= points[i - 1].date)) throw new Error('RISK_PRICE_SERIES_INVALID');
  return points;
}

function yahooUrl(symbol: string) {
  const period1 = Math.floor(Date.UTC(1995, 0, 1) / 1000);
  const period2 = Math.floor(Date.now() / 1000) + 86_400;
  return `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d&events=history`;
}

function parseNdxValuation(text: string) {
  const value = JSON.parse(text) as Record<string, any>;
  const forward = Array.isArray(value.forward) ? value.forward.flatMap((row: any) => (
    typeof row?.date === 'string' && Number.isFinite(Date.parse(row.date)) && finite(Number(row?.value)) && Number(row.value) > 0 ? [{ date: row.date, value: Number(row.value) }] : []
  )) : [];
  if (!forward.length) throw new Error('RISK_NDX_FORWARD_EMPTY');
  const trailing = Number(value.current?.trailing);
  const currentForward = Number(value.current?.forward);
  const assumedScale = !(finite(trailing) && trailing > 0 && finite(currentForward) && currentForward > 0);
  const scale = assumedScale ? 1.23 : trailing / currentForward;
  return { points: forward.map((row: Point) => ({ ...row, value: row.value * scale })), scale, assumedScale };
}

function parseCnnSentiment(text: string): Point[] {
  const historical = JSON.parse(text)?.fear_and_greed_historical?.data;
  if (!Array.isArray(historical)) return [];
  return historical.flatMap((row: any) => {
    if (row?.x == null || row?.y == null || row.y === '') return [];
    const stamp = Number(row.x);
    const value = Number(row?.y);
    return finite(stamp) && finite(value) ? [{ date: new Date(stamp).toISOString().slice(0, 10), value }] : [];
  }).sort((a: Point, b: Point) => a.date.localeCompare(b.date));
}

function latestAt(points: Point[], date: string, maxAgeDays: number) {
  let low = 0; let high = points.length - 1; let match: Point | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (points[middle].date <= date) { match = points[middle]; low = middle + 1; } else high = middle - 1;
  }
  if (!match || Date.parse(date) - Date.parse(match.date) > maxAgeDays * DAY) return null;
  return match.value;
}

function monthEndIndices(points: PricePoint[]) {
  const result: number[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const month = points[index].date.slice(0, 7);
    if (points[index + 1]?.date.slice(0, 7) !== month) result.push(index);
  }
  return result;
}

function standardDeviation(values: number[]) {
  if (values.length < 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
}

function priorCurveMinimum(tenYear: Point[], twoYear: Point[], date: string) {
  const end = new Date(`${date}T00:00:00Z`);
  const spreads: number[] = [];
  for (let offset = 0; offset <= 18; offset += 1) {
    const sample = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - offset, 15)).toISOString().slice(0, 10);
    const longRate = latestAt(tenYear, sample, 21);
    const shortRate = latestAt(twoYear, sample, 21);
    if (longRate !== null && shortRate !== null) spreads.push(longRate - shortRate);
  }
  return spreads.length ? Math.min(...spreads) : null;
}

function buildSeries(ticker: Ticker, prices: PricePoint[], sources: {
  marketCap: Point[]; gdp: Point[]; cape: Point[]; tenYear: Point[]; twoYear: Point[];
  spxPe: Point[]; ndxPe: Point[]; sentiment: Point[]; creditSpread: Point[]; nfci: Point[]; vix: Point[]; debtService: Point[];
}, cutoff: string): RiskTimelinePayload['series'][number] {
  const points: RiskTimelinePoint[] = [];
  for (const index of monthEndIndices(prices)) {
    const item = prices[index];
    if (item.date < cutoff || index < 252) continue;
    // Quarterly national-account series are published with a lag. Keep the
    // latest released quarter active through the next release window so the
    // timeline uses the same vintage as the current gauge.
    const marketCap = latestAt(sources.marketCap, item.date, 220);
    const gdp = latestAt(sources.gdp, item.date, 220);
    const cape = latestAt(sources.cape, item.date, 70);
    const tenYear = latestAt(sources.tenYear, item.date, 21);
    const twoYear = latestAt(sources.twoYear, item.date, 21);
    const pe = latestAt(ticker === 'VOO' ? sources.spxPe : sources.ndxPe, item.date, ticker === 'VOO' ? 70 : 35);
    const creditSpread = latestAt(sources.creditSpread, item.date, 21);
    const nfci = latestAt(sources.nfci, item.date, 21);
    const vix = latestAt(sources.vix, item.date, 21);
    const debtService = latestAt(sources.debtService, item.date, 260);
    if ([marketCap, gdp, cape, tenYear, twoYear, creditSpread, nfci, vix].some(value => value === null) || !gdp) continue;
    const smaWindow = prices.slice(index - 199, index + 1);
    const volatilityWindow = prices.slice(index - 60, index + 1);
    const returns = volatilityWindow.slice(1).map((row, offset) => Math.log(row.close / volatilityWindow[offset].close));
    const deviation = (item.close / (smaWindow.reduce((sum, row) => sum + row.close, 0) / smaWindow.length) - 1) * 100;
    const volatility = (standardDeviation(returns) ?? 0) * Math.sqrt(252) * 100;
    const trailingYear = prices.slice(index - 251, index + 1);
    const peak = Math.max(...trailingYear.map(row => row.close));
    const drawdown = (item.close / peak - 1) * 100;
    const return125 = index >= 125 ? (item.close / prices[index - 125].close - 1) * 100 : 0;
    const observedSentiment = latestAt(sources.sentiment, item.date, 45);
    const sentimentProxy = clamp(50 + deviation * 1.25 + return125 * .55 - (volatility - 18) * .35 + drawdown * .65, 0, 100);
    const sma = item.close / (1 + deviation / 100);
    points.push({
      date: item.date,
      values: {
        marketCapRatio: marketCap! / gdp! * .1,
        cape: cape!, tenYear: tenYear!, twoYear: twoYear!, fear: observedSentiment ?? sentimentProxy,
        price: item.close, sma, pe, volatility, drawdown,
        creditSpread: creditSpread!, nfci: nfci!, vix: vix!, debtService,
        priorCurveMin: priorCurveMinimum(sources.tenYear, sources.twoYear, item.date),
      },
      sentimentMode: observedSentiment === null ? 'price-proxy' : 'cnn',
      valuationMode: pe === null ? 'unavailable' : ticker === 'VOO' ? 'trailing' : 'scaled-forward',
    });
  }
  if (!points.length) throw new Error(`${ticker}_RISK_TIMELINE_EMPTY`);
  return {
    ticker,
    proxyLabel: ticker === 'VOO' ? 'VOO · SPY 历史代理' : 'QQQ',
    firstDate: points[0].date,
    lastDate: points.at(-1)!.date,
    points,
  };
}

async function buildTimeline(force: boolean): Promise<RiskTimelinePayload> {
  const now = new Date();
  const cutoff = new Date(Date.UTC(now.getUTCFullYear() - 30, now.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const failed = new Set<string>();
  async function required<T>(key: string, work: Promise<T>, fallback: T) {
    try { return await work; }
    catch { failed.add(key); return fallback; }
  }
  const fred = (key: FredKey) => required(key, loadFred(key, force), []);
  const price = (id: 'SPY' | 'QQQ') => required(id, fetchSource(yahooUrl(id), text => parseYahoo(text, id)), []);
  const multpl = (key: 'cape' | 'spxPe') => required(key, fetchSource(SOURCE_URLS[key], text => {
    const points = parseMultpl(text);
    if (!points.length) throw new Error('RISK_VALUATION_EMPTY');
    return points;
  }), []);
  const [spy, qqq, marketCap, gdp, tenYear, twoYear, credit, conditions, volatility, debt,
    cape, spxPe, ndxPe, sentiment] = await Promise.all([
    price('SPY'), price('QQQ'), fred('marketCap'), fred('gdp'), fred('tenYear'), fred('twoYear'),
    fred('creditSpread'), fred('nfci'), fred('vix'), fred('debtService'), multpl('cape'), multpl('spxPe'),
    required('ndxPe', fetchSource(SOURCE_URLS.ndxPe, parseNdxValuation), null),
    fetchSource(SOURCE_URLS.sentiment, parseCnnSentiment).catch(() => {
      console.warn('[risk-timeline] sentiment unavailable, using documented price proxy');
      return [];
    }),
  ]);
  const rates = { tenYear, twoYear, creditSpread: credit, nfci: conditions, vix: volatility, debtService: debt };
  // Keep the independently verified current inputs even if a historical
  // multiple cannot be downloaded. Never copy these from the archive.
  stress = {};
  for (const [ticker, series] of [['VOO', spy], ['QQQ', qqq]] as const) {
    const date = series.at(-1)?.date;
    if (!date || Date.parse(date) > Date.now() || Date.now() - Date.parse(date) > 7 * DAY) continue;
    const creditSpread = latestAt(rates.creditSpread, date, 21);
    const nfci = latestAt(rates.nfci, date, 21);
    const vix = latestAt(rates.vix, date, 21);
    const debtService = latestAt(rates.debtService, date, 260);
    if (creditSpread === null || nfci === null || vix === null
      || latestAt(rates.tenYear, date, 21) === null || latestAt(rates.twoYear, date, 21) === null) continue;
    stress[ticker] = { date, values: { creditSpread, nfci, vix, debtService,
      priorCurveMin: priorCurveMinimum(rates.tenYear, rates.twoYear, date) } };
  }
  failedSources = [...failed].sort();
  if (failed.size || !ndxPe) throw new Error('RISK_TIMELINE_SOURCES: ' + failedSources.join(', '));
  const sources = { ...rates, marketCap, gdp, cape, spxPe, ndxPe: ndxPe.points, sentiment };
  const series = [buildSeries('VOO', spy, sources, cutoff), buildSeries('QQQ', qqq, sources, cutoff)];
  return {
    generatedAt: new Date().toISOString(),
    period: { requestedYears: 30, start: cutoff, end: series.map(item => item.lastDate).sort().at(-1)! },
    series,
    sources: [
      { label: 'Yahoo Finance · SPY / QQQ 历史日线', url: 'https://finance.yahoo.com/' },
      { label: 'Federal Reserve / BEA · FRED', url: 'https://fred.stlouisfed.org/' },
      { label: 'Robert Shiller / Multpl · CAPE 与 S&P 500 P/E', url: SOURCE_URLS.cape },
      { label: 'History of Market · NDX 12个月预期 P/E', url: SOURCE_URLS.ndxPe },
      { label: 'CNN · Fear & Greed', url: 'https://www.cnn.com/markets/fear-and-greed' },
      { label: 'FRED · Baa企业债利差 / NFCI / VIX / 家庭债务偿付率', url: 'https://fred.stlouisfed.org/' },
    ],
    methodology: [
      '每月取最后一个交易日，分别计算潜在脆弱性与即时市场压力；页面总状态取两层中较高者。',
      'VOO 在成立前及全历史连续计算使用 SPY 作为同指数行情代理。',
      `QQQ 长期估值使用 NDX 12个月预期 P/E，并按${ndxPe.assumedScale ? '模型预设比例（缺少同期比值）' : '当前同期 trailing/forward 比例'} ${ndxPe.scale.toFixed(2)} 换算为估值代理。`,
      'CNN 无公开历史读数的月份使用价格趋势、125日收益、波动率与回撤构建的情绪代理；图中按重建走势展示，不视为逐月官方存档。',
      '信用压力采用FRED长期Baa企业债相对10年期美债利差；融资环境采用Chicago Fed NFCI，期权压力采用Cboe VIX。QQQ早期P/E缺失时仅在该层按可用权重归一化，并显示覆盖度。',
    ],
  };
}

function validTimeline(value: unknown, historicalOnly = false): value is RiskTimelinePayload {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as RiskTimelinePayload;
  const generatedAt = Date.parse(candidate.generatedAt || '');
  if (!Number.isFinite(generatedAt) || generatedAt > Date.now() + 60_000 || (!historicalOnly && Date.now() - generatedAt > MAX_STALE_MS)) return false;
  return Array.isArray(candidate.series)
    && candidate.series.length === 2
    && new Set(candidate.series.map(s => s?.ticker)).size === 2
    && Array.isArray(candidate.sources) && Array.isArray(candidate.methodology)
    && candidate.series.every(series => (series?.ticker === 'VOO' || series?.ticker === 'QQQ')
      && Array.isArray(series.points) && series.points.length > 1
      && series.points.every((p, i) => Number.isFinite(Date.parse(p?.date)) && Date.parse(p.date) <= generatedAt
        && (!i || p.date > series.points[i - 1].date) && p.values && finite(p.values.price) && p.values.price > 0
        && Object.values(p.values).every(value => value === null || finite(value))));
}

function cacheView(snapshot: TimelineCache, refreshing = Boolean(flight)): RiskTimelinePayload {
  const now = Date.now();
  return {
    ...snapshot.value,
    cache: {
      storedAt: new Date(snapshot.at).toISOString(),
      checkedAt: new Date(snapshot.checkedAt).toISOString(),
      nextCheckAt: new Date(snapshot.checkedAt + (snapshot.error ? 60_000 : CACHE_MS)).toISOString(),
      refreshing,
      stale: now - snapshot.at >= CACHE_MS,
      error: snapshot.error,
    },
  };
}

async function restoreCache() {
  if (!restoreFlight) restoreFlight = (async () => {
    try {
      const stored = JSON.parse(await readFile(CACHE_FILE, 'utf8')) as Partial<TimelineCache> & { version?: number };
      if (stored.version !== 1 || !validTimeline(stored.value, true)) return;
      if (Date.now() - Date.parse(stored.value.generatedAt) > MAX_STALE_MS) {
        archive = stored.value;
        return;
      }
      const at = Number(stored.at);
      const checkedAt = Number(stored.checkedAt);
      if (!Number.isFinite(at) || !Number.isFinite(checkedAt)) return;
      cache = { at, checkedAt: Math.min(Date.now(), checkedAt), value: stored.value, error: null };
    } catch { /* A missing or damaged cache is rebuilt from the public sources. */ }
  })();
  return restoreFlight;
}

async function persistCache(snapshot: TimelineCache) {
  await mkdir(path.dirname(CACHE_FILE), { recursive: true });
  const temporary = `${CACHE_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ version: 1, ...snapshot }), 'utf8');
    await rename(temporary, CACHE_FILE);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

function refreshTimeline(force = false): Promise<RiskTimelinePayload> {
  if (flight) return flight;
  flight = buildTimeline(force).then(async value => {
    const now = Date.now();
    if (!validTimeline(value)) throw new Error('RISK_TIMELINE_INVALID');
    failureAt = 0;
    archive = undefined;
    cache = { at: now, checkedAt: now, value, error: null };
    await persistCache(cache).catch(() => console.warn('[risk-timeline] snapshot persistence failed'));
    return cacheView(cache, false);
  }).catch(error => {
    failureAt = Date.now();
    if (!cache || failureAt - Date.parse(cache.value.generatedAt) > MAX_STALE_MS) throw error;
    cache.checkedAt = Date.now();
    cache.error = '历史数据更新失败，继续显示最近一次成功缓存';
    return cacheView(cache, false);
  }).finally(() => { flight = null; });
  return flight;
}

export async function getRiskRadarTimeline(force = false, allowPreview = false) {
  await restoreCache();
  const now = Date.now();
  if (cache && now - Date.parse(cache.value.generatedAt) > MAX_STALE_MS) {
    archive = cache.value;
    cache = null;
  }
  if (!cache) {
    if (!flight && now - failureAt < (force ? 10_000 : 30_000)) throw new Error('RISK_TIMELINE_RETRY_PENDING');
    const pending = flight ?? refreshTimeline(force);
    if (!force && allowPreview && archive) {
      // Serve the labelled archive immediately. A normal GET joins this same flight.
      void pending.catch(() => console.warn('[risk-timeline] incomplete inputs', failedSources.join(', ')));
      return null;
    }
    return pending;
  }
  if (force) {
    if (now - cache.checkedAt < 10_000) return cacheView(cache);
    return refreshTimeline(true);
  }
  if (now - cache.checkedAt >= (cache.error ? 60_000 : CACHE_MS)) {
    void refreshTimeline().catch(() => { /* A cache can expire during an in-flight refresh. */ });
    return cacheView(cache, true);
  }
  return cacheView(cache);
}
