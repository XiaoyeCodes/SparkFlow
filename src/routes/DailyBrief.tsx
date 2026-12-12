import { AlertTriangle, Bitcoin, Radio, RefreshCw } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type {
  DailyBriefChartPoint,
  DailyBriefAiSummaryResponse,
  DailyBriefArchivePreview,
  DailyBriefAssetGroup,
  DailyBriefEditorialEvent,
  DailyBriefEditorialMetric,
  DailyBriefEditorialSnapshot,
  DailyBriefNews,
  DailyBriefResponse,
  DailyBriefSummary,
  DailyBriefUpstreamQuote,
  DailyBriefVisualSeries,
} from "../lib/dailyBriefTypes";
import { DailyBriefVisualDashboard } from "../components/DailyBriefVisuals";
import "./DailyBrief.css";
import { invalidatePageData, pageDataFetch, peekPageData, rememberPageData } from '../lib/pageDataClient';
import { compareBriefRevisions, isCurrentDailyBrief, nextDailyBriefUpdateAt } from '../lib/dailyBriefFreshness';
import { hasBriefBtcTechnical, hasBriefCryptoHistory } from '../lib/dailyBriefCrypto';

const money = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

async function requestJson<T>(url: string, init?: RequestInit) {
  const response = await pageDataFetch(url, { headers: { Accept: "application/json" }, ...init });
  const text = await response.text();
  let payload: T & { detail?: string };
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(response.ok ? "接口返回的数据不完整，请重试" : `请求失败（${response.status}）`);
  }
  if (!response.ok) throw new Error(payload?.detail || `请求失败（${response.status}）`);
  return payload;
}

function shanghaiTime(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

function changeLabel(value: number | null | undefined, digits = 2) {
  return value === null || value === undefined ? "—" : `${value >= 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function changeClass(value: number | null | undefined) {
  return value === null || value === undefined || value === 0 ? "is-neutral" : value > 0 ? "is-positive" : "is-negative";
}

function eventChipLabel(event: DailyBriefEditorialEvent) {
  if (/\bFOMC\b/i.test(event.title)) return "FOMC 会议";
  const ticker = event.title.match(/^\s*([A-Z][A-Z.\-]*)\s*·/i)?.[1]?.toUpperCase();
  if (ticker && /财报/.test(event.title)) {
    const estimated = event.time === "预计" || /预计|市场预期/.test(`${event.title} ${event.source}`);
    return `${ticker} 财报${estimated ? "（预计）" : ""}`;
  }
  return event.title;
}

function sentimentTone(value: number | null) {
  if (value === null) return "muted";
  if (value < 25) return "negative";
  if (value < 45 || value >= 75) return "warning";
  return "positive";
}

function metricCurrentStatus(label: string, metric: DailyBriefEditorialMetric) {
  const value = metric.value;
  if (value === null || value === undefined) return "暂不可用";
  if (label === "美股 F&G" || label === "加密 F&G") {
    if (value <= 25) return "极度恐惧";
    if (value < 45) return "偏恐惧";
    if (value <= 55) return "中性观望";
    if (value < 75) return "轻度贪婪";
    return "极度贪婪";
  }
  if (label === "VIX 波动率") {
    if (value < 15) return "波动偏低";
    if (value < 20) return "波动正常";
    if (value < 30) return "波动抬升";
    return "高波动预警";
  }
  if (label === "MVRV Z-Score") {
    if (value < 1) return "估值偏低";
    if (value < 3) return "估值合理";
    if (value < 5) return "估值偏高";
    return "高估警戒";
  }
  if (/变化$/.test(label)) {
    if (value <= -10) return "情绪快速降温";
    if (value < -1) return "情绪降温";
    if (value <= 1) return "情绪稳定";
    if (value < 10) return "情绪升温";
    return "情绪快速升温";
  }
  return metric.label || "持续观察";
}

function fearGreedChangeMetric(metric: DailyBriefEditorialMetric, sourceLabel: string): DailyBriefEditorialMetric {
  const value = metric.change ?? null;
  return {
    ...metric,
    value,
    display: value === null ? "暂无数据" : `${value >= 0 ? "+" : ""}${value.toFixed(1)}p`,
    label: `当前 ${metric.display} · ${metric.label || sourceLabel}`,
    note: `${sourceLabel} 较前值变化`,
    change: null,
    status: value === null ? "unavailable" : metric.status,
  };
}

function AssetCard({ quote, index, prior }: { quote: DailyBriefUpstreamQuote; index: number; prior?: string }) {
  const displaySymbol = quote.symbol === "HYPE" ? "HYP" : quote.symbol;
  const marketState = prior ? '上期' : quote.status === 'cached' ? 'CACHE' : quote.marketState === "24H" ? "24H" : quote.marketState === "UNAVAILABLE" ? "OFFLINE" : "DELAYED";
  return <a
    className={`editorial-asset-card ${changeClass(quote.changePercent)}`}
    href={quote.sourceUrl || "#"}
    target="_blank"
    rel="noreferrer"
    title={[prior ? `本期暂缺，显示 ${shanghaiTime(prior)} 版的延迟行情` : '', quote.source, quote.updatedAt ? `报价截至 ${shanghaiTime(quote.updatedAt)}` : '', quote.status === 'cached' ? '上次成功的缓存报价' : '', quote.historyCachedAt ? '日线缓存于 ' + quote.historyCachedAt : ''].filter(Boolean).join(' · ') || undefined}
    style={{ "--asset-delay": `${index * 42}ms` } as CSSProperties}
  >
    <i className="editorial-asset-corner" />
    <div className="editorial-asset-id"><span>{displaySymbol}</span><em>{marketState}</em></div>
    <small>{quote.name}</small>
    <MiniQuoteChart quote={quote} />
    <div className="editorial-asset-price"><strong>{quote.display || (quote.price === null ? "—" : `$${money.format(quote.price)}`)}</strong><div className="editorial-asset-change"><b>{changeLabel(quote.changePercent)}</b><span>Δ SESSION</span></div></div>
    <div className="editorial-asset-meter"><i /></div>
  </a>;
}

const AssetGroupPanel = memo(function AssetGroupPanel({ group, previous }: {
  group: DailyBriefAssetGroup;
  previous?: DailyBriefResponse['previousQuotes'];
}) {
  return <section className={`editorial-asset-group is-${group.id}`}>
    <header><h3>{group.label}<span>{group.items.filter((item) => item.price !== null).length}/{group.items.length} ONLINE</span></h3></header>
    <div className="editorial-asset-grid">{group.items.map((quote, index) => {
      const prior = quote.price === null && previous?.items.find(item => item.symbol === quote.symbol && item.sourceUrl === quote.sourceUrl);
      return <AssetCard quote={prior || quote} prior={prior ? previous?.generatedAt : undefined} index={index} key={quote.symbol} />;
    })}</div>
  </section>;
});

function MiniQuoteChart({ quote }: { quote: DailyBriefUpstreamQuote }) {
  const points = (quote.history || []).filter((point) => Number.isFinite(point.value) && point.value > 0);
  if (points.length < 2) return <span className="editorial-stock-chart-empty">3M 同步中</span>;
  const width = 152;
  const height = 42;
  const padding = 4;
  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const path = points.map((point, index) => {
    const x = points.length === 1 ? 0 : index / (points.length - 1) * width;
    const y = padding + (1 - (point.value - min) / range) * (height - padding * 2);
    return `${index ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(" ");
  const latest = points[points.length - 1]!;
  const first = points[0]!;
  const change = (latest.value / first.value - 1) * 100;
  const color = change >= 0 ? "#78e9c7" : "#f06b7d";
  const gradientId = `stock-chart-${quote.symbol.replace(/[^a-z0-9]/gi, "-")}`;
  const lastX = width;
  const lastY = padding + (1 - (latest.value - min) / range) * (height - padding * 2);
  return <div className="editorial-stock-chart">
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${quote.symbol} 近 3 个月价格走势`}>
      <defs><linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity=".24" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path className="editorial-stock-chart-baseline" d={`M0,${(height / 2).toFixed(2)} L${width},${(height / 2).toFixed(2)}`} />
      <path d={`${path} L${width},${height} L0,${height} Z`} fill={`url(#${gradientId})`} />
      <path d={path} fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
      <circle cx={lastX} cy={lastY} r="4.5" fill={color} opacity=".2" /><circle cx={lastX} cy={lastY} r="2" fill={color} />
    </svg>
    <small className={changeClass(change)}>{changeLabel(change, 1)} · 3M{quote.historyCachedAt ? ' 缓存' : ''}</small>
  </div>;
}

function QuotePrice({ quote }: { quote: DailyBriefUpstreamQuote }) {
  return <div className="editorial-stock-row">
    <div className="editorial-stock-id"><b>{quote.symbol}</b><span>{quote.name}</span></div><MiniQuoteChart quote={quote} />
    <div className="editorial-stock-number"><strong>{quote.display || (quote.price === null ? "—" : `$${money.format(quote.price)}`)}</strong><span className={changeClass(quote.changePercent)}>{changeLabel(quote.changePercent)}</span></div>
  </div>;
}

function Mag7DataPanel({ data }: { data?: DailyBriefEditorialSnapshot }) {
  return <section className="editorial-market-data-panel is-mag7"><h3>Mag7 数据 <span>DELAYED</span></h3>{(data?.stocks || []).map((quote) => <QuotePrice quote={quote} key={quote.symbol} />)}{!data?.stocks.length ? <div className="editorial-empty">美股行情暂不可用</div> : null}</section>;
}

function compactUsd(value: number) {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${Math.round(value)}`;
}

function CryptoDataPanel({ data, btc }: { data?: DailyBriefEditorialSnapshot; btc?: DailyBriefUpstreamQuote }) {
  const signalRows = (["top", "bottom"] as const).map((kind) => ({
    kind,
    value: data?.signals[kind] ?? null,
    label: `BTC ${kind === "top" ? "逃顶" : "抄底"}信号`,
  }));
  const liquidations = data?.binanceLiquidations;
  const hasLiquidations = liquidations?.totalUsd !== null && liquidations?.totalUsd !== undefined
    && liquidations.longUsd !== null && liquidations.longUsd !== undefined
    && liquidations.shortUsd !== null && liquidations.shortUsd !== undefined;
  return <section className="editorial-market-data-panel is-crypto"><h3>加密 &amp; BTC 链上数据 <span>LIVE / DAILY</span></h3><div className="editorial-btc-hero"><div><strong>{btc?.display || (btc?.price === null || btc?.price === undefined ? "—" : `$${money.format(btc.price)}`)}</strong><span className={changeClass(btc?.changePercent)}>{changeLabel(btc?.changePercent)} · 24H</span></div><MarketChart series={(data?.marketSeries || []).filter((item) => item.symbol === "BTC")} /></div>
    <div className="editorial-onchain-table">{data ? <>{signalRows.map(({ kind, label, value }) => <div className={`editorial-onchain-signal is-${kind}`} key={kind} title={data.signals.methodology}><span>{label}</span><b>{signalLabel(value, kind)} · {value === null ? "—" : `${value}/100`}<i className={value === null ? "is-off" : ""} /></b></div>)}{[
      ["200周均线倍数", data.onchain.wma200Multiple], ["Puell Multiple", data.onchain.puellMultiple], ["资金费率", data.onchain.fundingRate],
      ["未平仓合约", data.onchain.openInterest], ["市值占比", data.onchain.dominance],
    ].map(([label, metric]) => { const item = metric as DailyBriefEditorialMetric; return <a href={item.sourceUrl} target="_blank" rel="noreferrer" key={label as string}><span>{label as string}</span><b>{item.display}<i className={item.value === null ? "is-off" : ""} /></b></a>; })}{hasLiquidations && liquidations ? <a className="editorial-liquidation-summary" href={liquidations.sourceUrl} target="_blank" rel="noreferrer" title="由公开 Binance 爆仓流聚合，统计窗口为过去 24 小时"><span>Binance 24H 爆仓</span><b>{compactUsd(liquidations.totalUsd!)}</b><small><em>多单 {compactUsd(liquidations.longUsd!)}</em><em>空单 {compactUsd(liquidations.shortUsd!)}</em></small></a> : null}</> : null}</div>
  </section>;
}

type Day1MetricRow = { label: string; value: string; signal: string; tone?: "positive" | "negative" | "neutral" };

function Day1BtcMetricsPanel({ data }: { data?: DailyBriefEditorialSnapshot }) {
  const metrics = data?.day1BtcMetrics;
  const hasMetrics = Boolean(metrics && [metrics.etfFlowUsd, metrics.fundingRate, metrics.longShortRatio, metrics.lthMvrv, metrics.nupl, metrics.lthSopr, metrics.sthSopr].some((value) => value !== null));
  if (!metrics || !hasMetrics) return null;
  const metricUsd = (value: number | null) => value === null ? "—" : compactUsd(Math.abs(value));
  const fixed = (value: number | null, digits = 2) => value === null ? "—" : value.toFixed(digits);
  const flowRows: Day1MetricRow[] = [
    { label: "ETF 净流入", value: metrics.etfFlowUsd === null ? "—" : `${metrics.etfFlowUsd >= 0 ? "+" : "-"}${metricUsd(metrics.etfFlowUsd)}`, signal: metrics.etfFlowUsd === null ? "待更新" : metrics.etfFlowUsd >= 0 ? "净流入" : "净流出", tone: metrics.etfFlowUsd === null ? "neutral" : metrics.etfFlowUsd >= 0 ? "positive" : "negative" },
    { label: "Funding Rate", value: metrics.fundingRate === null ? "—" : `${metrics.fundingRate >= 0 ? "+" : ""}${fixed(metrics.fundingRate, 3)}%`, signal: metrics.fundingRate === null ? "待更新" : Math.abs(metrics.fundingRate) < 0.03 ? "中性" : metrics.fundingRate > 0 ? "多头付费" : "空头付费" },
    { label: "多空比", value: fixed(metrics.longShortRatio, 2), signal: metrics.longShortRatio === null ? "待更新" : metrics.longShortRatio > 1.08 ? "多头略强" : metrics.longShortRatio < 0.92 ? "空头略强" : "多空均衡" },
    { label: "恐惧贪婪指数", value: metrics.fearGreed === null ? "—" : `${Math.round(metrics.fearGreed)} / 100`, signal: metrics.fearGreed === null ? "待更新" : metrics.fearGreed >= 75 ? "未到极端" : metrics.fearGreed >= 55 ? "情绪偏热" : metrics.fearGreed <= 25 ? "情绪偏冷" : "中性" },
  ];
  const onchainRows: Day1MetricRow[] = [
    { label: "LTH-MVRV", value: fixed(metrics.lthMvrv), signal: metrics.lthMvrv === null ? "待更新" : metrics.lthMvrv < 1 ? "LTH 低估区" : metrics.lthMvrv < 2.5 ? "LTH 正常盈利" : "LTH 盈利偏高" },
    { label: "NUPL", value: fixed(metrics.nupl, 3), signal: metrics.nupl === null ? "待更新" : metrics.nupl < 0 ? "投降区" : metrics.nupl < 0.25 ? "复苏阶段" : metrics.nupl < 0.5 ? "乐观阶段" : "盈利偏高" },
    { label: "LTH-SOPR", value: fixed(metrics.lthSopr, 3), signal: metrics.lthSopr === null ? "待更新" : metrics.lthSopr > 1 ? "正常分配" : "LTH 亏损实现" },
    { label: "STH-SOPR", value: fixed(metrics.sthSopr, 3), signal: metrics.sthSopr === null ? "待更新" : metrics.sthSopr > 1 ? "短线获利" : "短线承压" },
    { label: "LTH 持有量", value: metrics.lthSupplyPercent === null ? "—" : `${fixed(metrics.lthSupplyPercent, 1)}%`, signal: metrics.lthSupplyPercent === null ? "待更新" : metrics.lthSupplyPercent >= 75 ? "长期持仓高" : "长期持仓回落" },
    { label: "365日均线", value: metrics.ma365Ratio === null ? "—" : `${fixed(metrics.ma365Ratio)}x`, signal: metrics.ma365Ratio === null ? "待更新" : metrics.ma365Ratio >= 1 ? "高于年均线" : "低于年均线" },
    { label: "200周均线", value: metrics.wma200Multiple === null ? "—" : `${fixed(metrics.wma200Multiple)}x`, signal: metrics.wma200Multiple === null ? "待更新" : metrics.wma200Multiple >= 1 ? "高于长期均线" : "低于长期均线" },
    { label: "周线 RSI", value: fixed(metrics.weeklyRsi, 1), signal: metrics.weeklyRsi === null ? "待更新" : metrics.weeklyRsi >= 70 ? "周线偏热" : metrics.weeklyRsi <= 30 ? "周线偏冷" : "正常区间" },
    { label: "24H 成交量", value: metricUsd(metrics.volume24h), signal: metrics.volumeChangePercent === null ? "待更新" : `${metrics.volumeChangePercent >= 0 ? "+" : ""}${fixed(metrics.volumeChangePercent, 0)}% vs 30D` },
  ];
  const rows = [...flowRows, ...onchainRows];
  return <section className="editorial-day1-metrics" aria-label="Day1 Global BTC 指标">
    <header><strong>BTC 关键指标</strong><a href={metrics.sourceUrl} target="_blank" rel="noreferrer">DAY1 · LIVE</a></header>
    <div className="editorial-day1-column-head"><span>指标</span><span>当前</span><span>信号</span></div>
    <div className="editorial-day1-rows">{rows.map((row) => <div className="editorial-day1-row" key={row.label}><b>{row.label}</b><strong className={row.tone ? `is-${row.tone}` : ""}>{row.value}</strong><span>{row.signal}</span></div>)}</div>
  </section>;
}

function SideNewsPanel({ news }: { news: DailyBriefNews[] }) {
  const items = news.slice(0, 4);
  return <section className="editorial-side-news">
    <header><div><Radio size={13} /><span>市场快讯</span></div><em><i />LIVE WIRE</em></header>
    <div className="editorial-side-news-list">
      {items.map((item, index) => <a href={item.url || "#"} target="_blank" rel="noreferrer" key={item.id}>
        <div><i className={index === 0 ? "is-primary" : ""} /><span>{item.category || "市场"}</span><time>{item.publishedAt ? shanghaiTime(item.publishedAt) : "LIVE"}</time></div>
        <strong>{item.title}</strong>
        <small>{item.source || "GLOBAL WIRE"}</small>
      </a>)}
      {!items.length ? <div className="editorial-side-news-empty">正在同步市场快讯…</div> : null}
    </div>
  </section>;
}

function TrendBars({ points }: { points: DailyBriefChartPoint[] }) {
  return <div className="editorial-bar-chart" role="img" aria-label="7日加密恐惧贪婪指数走势">
    {points.length ? points.slice(-7).map((point, index, all) => <div className="editorial-bar-column" key={point.time}>
      <i className={index === all.length - 1 ? "is-today" : ""} style={{ height: `${Math.max(6, Math.min(100, point.value))}%` }}><b>{Math.round(point.value)}</b></i>
      <span>{point.time.slice(5).replace("-", "/")}</span>
    </div>) : <div className="editorial-empty">暂无历史序列</div>}
  </div>;
}

function pathFor(points: DailyBriefChartPoint[], width: number, height: number, min: number, max: number) {
  const spread = max - min || 1;
  return points.map((point, index) => {
    const x = points.length <= 1 ? 0 : index / (points.length - 1) * width;
    const y = 6 + (1 - (point.value - min) / spread) * (height - 12);
    return `${index ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(" ");
}

function MarketChart({ series }: { series: DailyBriefVisualSeries[] }) {
  const values = series.flatMap((item) => item.points.map((point) => point.value));
  const min = values.length ? Math.min(...values) : 95;
  const max = values.length ? Math.max(...values) : 105;
  const mag7 = series.find((item) => item.symbol === "MAG7");
  const btc = series.find((item) => item.symbol === "BTC");
  return <div className="editorial-market-chart">{series.length ? <svg viewBox="0 0 600 90" preserveAspectRatio="none" role="img" aria-label="MAG7 与 BTC 近30日归一化走势">
    <defs><linearGradient id="editorial-jade-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#6fae8d" stopOpacity=".3" /><stop offset="100%" stopColor="#6fae8d" stopOpacity="0" /></linearGradient></defs>
    {mag7?.points.length ? <><path className="area" d={`${pathFor(mag7.points, 600, 90, min, max)} L600,90 L0,90 Z`} /><path className="mag7" d={pathFor(mag7.points, 600, 90, min, max)} /></> : null}
    {btc?.points.length ? <path className="btc" d={pathFor(btc.points, 600, 90, min, max)} /> : null}
  </svg> : <div className="editorial-empty">30 日价格序列暂不可用</div>}</div>;
}

function Highlight({ text }: { text: string }) {
  const pattern = /(风险|承压|下跌|谨慎|极度恐惧|恐惧|改善|上涨|回暖|机会|贪婪|中性|未触发|观察|等待|暂无数据|\$?[\d,.]+(?:%|x)?)/g;
  return <>{text.split(pattern).filter(Boolean).map((part, index) => {
    const tone = /风险|承压|下跌|谨慎|极度恐惧/.test(part) ? "negative" : /改善|上涨|回暖|机会|未触发/.test(part) ? "positive" : /恐惧|贪婪|观察|等待|\d/.test(part) ? "warning" : "";
    return tone ? <span className={`editorial-highlight is-${tone}`} key={`${index}-${part}`}>{part}</span> : <span key={`${index}-${part}`}>{part}</span>;
  })}</>;
}

function signalLabel(value: number | null, kind: "top" | "bottom") {
  if (value === null) return "数据不足";
  if (value >= 70) return kind === "top" ? "高位预警" : "信号增强";
  if (value >= 45) return "观察中";
  return "未触发";
}

const EMPTY_GROUPS: DailyBriefAssetGroup[] = [];

export function DailyBrief() {
  const [brief, setBrief] = useState<DailyBriefResponse | null>(() => peekPageData<DailyBriefResponse>('/api/daily-brief') ?? null);
  const [loading, setLoading] = useState(!brief);
  const [error, setError] = useState("");
  const [archive, setArchive] = useState<DailyBriefArchivePreview | null>(null);
  const [modelSummary, setModelSummary] = useState<DailyBriefSummary | null>(null);
  const [aiRefreshNonce, setAiRefreshNonce] = useState(0);
  const leftDockRef = useRef<HTMLElement>(null);
  const rightDockRef = useRef<HTMLElement>(null);
  const assetGroupsRef = useRef<HTMLDivElement>(null);
  const [sideDockHeight, setSideDockHeight] = useState(0);

  const briefRequest = useRef<AbortController | null>(null);
  const load = useCallback(async (refresh = false, revalidate = false) => {
    briefRequest.current?.abort();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort('brief-timeout'), 55_000);
    briefRequest.current = controller;
    setLoading(true);
    setError("");
    setBrief(current => isCurrentDailyBrief(current?.snapshot) ? current : null);
    if (refresh) {
      setModelSummary(null);
      invalidatePageData('/api/daily-brief');
      invalidatePageData('/api/daily-brief/details?view=flows');
      invalidatePageData('/api/daily-brief/details?view=performance');
    }
    try {
      const payload = refresh ? await requestJson<DailyBriefResponse>("/api/daily-brief/refresh", { method: "POST", signal: controller.signal }) : await requestJson<DailyBriefResponse>("/api/daily-brief", { signal: controller.signal, cache: revalidate ? "no-cache" : "default" });
      if (controller.signal.aborted) return;
      if (!isCurrentDailyBrief(payload.snapshot)) {
        throw new Error('最近24小时内的简报缓存尚未就绪，后台正在准备。');
      }
      if (refresh) rememberPageData('/api/daily-brief', payload);
      setBrief(current => {
        if (!current || !isCurrentDailyBrief(current.snapshot)) return payload;
        const order = compareBriefRevisions(current.snapshot, payload.snapshot);
        if (order > 0) return current;
        // A repair can share an edition timestamp with an earlier, incomplete
        // response. Only reuse the chart inputs when their actual data matches.
        if (order === 0 && !refresh && current.snapshot.editorial
          && JSON.stringify(current.snapshot.editorial) === JSON.stringify(payload.snapshot.editorial)) {
          return { ...payload, snapshot: { ...payload.snapshot, editorial: current.snapshot.editorial } };
        }
        return payload;
      });
      if (refresh) setAiRefreshNonce((current) => current + 1);
    } catch (reason) {
      if (briefRequest.current !== controller) return;
      if (controller.signal.reason === 'brief-timeout') setError('简报请求超时，页面会自动重试。');
      else if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      window.clearTimeout(timeout);
      if (briefRequest.current === controller) {
        if (!controller.signal.aborted || controller.signal.reason === 'brief-timeout') setLoading(false);
        briefRequest.current = null;
      }
    }
  }, []);

  useEffect(() => {
    void load();
    // Re-arm even if the hourly refresh fails or still returns the old edition.
    let timer: number;
    const schedule = () => {
      timer = window.setTimeout(() => {
        schedule();
        if (briefRequest.current) return;
        invalidatePageData('/api/daily-brief');
        void load(false, true);
      }, Math.max(1, nextDailyBriefUpdateAt() - Date.now()));
    };
    schedule();
    return () => { briefRequest.current?.abort(); window.clearTimeout(timer); };
  }, [load]);

  const snapshot = brief?.snapshot;
  const awaitingEdition = !snapshot;
  useEffect(() => {
    if (!awaitingEdition) { setArchive(null); return; }
    const controller = new AbortController();
    void requestJson<{ previous: DailyBriefArchivePreview | null }>('/api/daily-brief/status?view=archive-preview', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setArchive(result.previous); })
      .catch(() => {});
    return () => controller.abort();
  }, [awaitingEdition]);
  const data: DailyBriefEditorialSnapshot | undefined = snapshot?.editorial;
  const cryptoNeedsRepair = Boolean(data && (['BTC', 'ETH', 'SOL'].some(symbol => {
    const quote = data.crypto.find(item => item.symbol === symbol);
    return quote?.status === 'cached' || quote?.historyCachedAt || !Number.isFinite(quote?.price ?? NaN) || !(Number(quote?.price) > 0) || !hasBriefCryptoHistory(quote?.history);
  }) || !hasBriefBtcTechnical(data.btcTechnical) || !data.crypto.some(quote => quote.symbol === 'HYPE'
    && Number(quote.price) > 0 && (quote.history?.length ?? 0) >= 2)));
  const needsEarlyRetry = awaitingEdition || cryptoNeedsRepair || brief?._pageCache?.state === 'stale'
    || data?.assetGroups.some(group => group.items.some(item => !Number.isFinite(item.price ?? NaN) || (item.history?.length ?? 0) < 2))
    || Boolean(data && (data.sentiment.vix.value == null || !data.sentiment.stockComponents.length || data.futuresLongShort?.longAccount == null || data.derivativesSentiment?.score == null));
  useEffect(() => {
    const recover = () => {
      if (document.visibilityState === 'visible' && !briefRequest.current) void load(false, true);
    };
    const timer = window.setInterval(recover, needsEarlyRetry ? 15_000 : 60_000);
    document.addEventListener('visibilitychange', recover);
    window.addEventListener('online', recover);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', recover);
      window.removeEventListener('online', recover);
    };
  }, [needsEarlyRetry, load]);

  useEffect(() => {
    if (!snapshot) { setModelSummary(null); return; }
    // The server owns reuse across visitors and model/configuration changes.
    // Legacy localStorage summaries cannot establish which model produced them.
    const controller = new AbortController();
    setModelSummary(null);
    void requestJson<DailyBriefAiSummaryResponse>("/api/daily-brief/ai-summary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshot: { date: snapshot.date, slot: snapshot.slot, generatedAt: snapshot.generatedAt } }),
      signal: controller.signal,
    }).then((payload) => {
      if (controller.signal.aborted) return;
      if (payload.snapshot.date !== snapshot.date || payload.snapshot.slot !== snapshot.slot
        || payload.snapshot.generatedAt !== snapshot.generatedAt || Date.parse(payload.cache.expiresAt) <= Date.now()) {
        throw new Error('AI 摘要与当前简报版次不一致');
      }
      setModelSummary(payload.summary);
    }).catch(() => {
      if (controller.signal.aborted) return;
      // The edition summary is already visible when model generation fails.
      console.warn('[daily-brief] AI 摘要暂不可用，保留简报摘要');
    });
    return () => controller.abort();
  }, [snapshot?.date, snapshot?.slot, snapshot?.generatedAt, aiRefreshNonce]);

  const summary = modelSummary || snapshot?.summary;
  const btc = data?.crypto.find((item) => item.symbol === "BTC");
  const components = useMemo(() => {
    const order = [
      "market_momentum_sp500",
      "put_call_options",
      "safe_haven_demand",
      "junk_bond_demand",
      "market_volatility_vix",
    ];
    const byId = new Map((data?.sentiment.stockComponents || []).map((item) => [item.id, item]));
    const selected = order.map((id) => byId.get(id)).filter((item) => item?.value !== null && item?.value !== undefined);
    const total = selected.reduce((sum, item) => sum + Math.max(0, item?.value || 0), 0);
    return selected.map((item) => ({ ...item!, share: total ? Math.round(Math.max(0, item?.value || 0) / total * 100) : 0 }));
  }, [data?.sentiment.stockComponents]);
  const donut = useMemo(() => {
    const total = components.reduce((sum, item) => sum + Math.max(0, item.value || 0), 0);
    if (!total) return "conic-gradient(rgba(255,255,255,.08) 0 100%)";
    let cursor = 0;
    return `conic-gradient(${components.map((item) => { const start = cursor; cursor += Math.max(0, item.value || 0) / total * 100; return `${item.color} ${start}% ${cursor}%`; }).join(",")})`;
  }, [components]);
  const tickerAlerts = [
    summary?.headline ? { title: summary.headline, category: "市场" } : null,
    ...(snapshot?.news || []).slice(0, 5).map((item) => ({ title: item.title, category: item.category || "热点", url: item.url })),
  ].filter((item): item is { title: string; category: string; url?: string } => Boolean(item));
  const aiLines = [["宏观", summary?.highlights[0]], ["加密", summary?.highlights[1]], ["链上", summary?.highlights[2]], ["策略", summary?.regime]].filter((item): item is string[] => Boolean(item[1]));
  const day1Analysis = snapshot?.day1?.analysis;

  const assetGroups = data?.assetGroups ?? EMPTY_GROUPS;
  const previous = brief?.previousQuotes && Date.now() - Date.parse(brief.previousQuotes.generatedAt) < 2 * 3600_000
    && Date.parse(brief.previousQuotes.generatedAt) < Date.parse(snapshot?.generatedAt || '')
    ? brief.previousQuotes : undefined;
  const leftAssetGroups = assetGroups.filter((group) => group.id !== "crypto").sort((left, right) => (left.id === "technology" ? 0 : 1) - (right.id === "technology" ? 0 : 1));
  const rightAssetGroups = assetGroups.filter((group) => group.id === "crypto");

  useLayoutEffect(() => {
    const leftDock = leftDockRef.current;
    const rightDock = rightDockRef.current;
    if (!leftDock || !rightDock) return;
    const syncHeight = () => {
      if (!window.matchMedia("(min-width: 1800px)").matches) {
        leftDock.style.removeProperty("height");
        rightDock.style.removeProperty("height");
        setSideDockHeight((current) => current === 0 ? current : 0);
        return;
      }
      // Measure the intrinsic card stacks, not the previously synchronized
      // height. This avoids a ResizeObserver feedback loop when the right-side
      // BTC panels flex to consume the difference.
      leftDock.style.height = "auto";
      rightDock.style.height = "auto";
      const leftHeight = leftDock.getBoundingClientRect().height;
      const rightHeight = rightDock.getBoundingClientRect().height;
      leftDock.style.removeProperty("height");
      rightDock.style.removeProperty("height");
      if (!leftHeight || !rightHeight) return;
      const longestDock = Math.ceil(Math.max(leftHeight, rightHeight));
      setSideDockHeight((current) => current === longestDock ? current : longestDock);
    };
    const observer = new ResizeObserver(syncHeight);
    observer.observe(leftDock);
    observer.observe(rightDock);
    window.addEventListener("resize", syncHeight);
    syncHeight();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncHeight);
      leftDock.style.removeProperty("height");
      rightDock.style.removeProperty("height");
    };
  }, [assetGroups, snapshot?.news]);

  useLayoutEffect(() => {
    const container = assetGroupsRef.current;
    if (!container) return;
    const groups = Array.from(container.querySelectorAll<HTMLElement>(".editorial-asset-group"));
    const defensive = groups.find((group) => group.classList.contains("is-defensive"));
    const comparisonGroups = groups.filter((group) => !group.classList.contains("is-defensive"));
    if (!defensive || !comparisonGroups.length) return;

    let frame = 0;
    const syncAssetGroupHeight = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const isThreeColumnLayout = window.matchMedia("(min-width: 1081px) and (max-width: 1799px)").matches;
        defensive.style.removeProperty("--asset-group-height");
        if (!isThreeColumnLayout) return;
        const targetHeight = Math.round(Math.max(...comparisonGroups.map((group) => group.getBoundingClientRect().height)));
        if (!targetHeight) return;
        defensive.style.setProperty("--asset-group-height", `${targetHeight}px`);
      });
    };

    const observer = new ResizeObserver(syncAssetGroupHeight);
    comparisonGroups.forEach((group) => observer.observe(group));
    window.addEventListener("resize", syncAssetGroupHeight);
    syncAssetGroupHeight();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", syncAssetGroupHeight);
    };
  }, [assetGroups]);

  if (!snapshot) return <main className="daily-brief-editorial"><section className="editorial-wrap" aria-label="每日简报">
    <h2>每日简报</h2>
    <p role="status">{error || '正在获取本期行情与资讯，数据就绪后会自动显示。'}</p>
    {archive && <article className="editorial-archive">
      <h3>上期简报摘要 · <time dateTime={archive.date}>{archive.date}</time></h3>
      <p>{archive.headline}</p>
      {archive.titles.length > 0 && <ul>{archive.titles.map((title, index) => <li key={index}>{title}</li>)}</ul>}
    </article>}
    {error && <button className="editorial-refresh-all" type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={15} /><span>重新加载</span></button>}
  </section></main>;

  return <div className="daily-brief-editorial" style={{ "--editorial-side-dock-height": sideDockHeight ? `${sideDockHeight}px` : "auto" } as CSSProperties}>
    {assetGroups.length ? <>
      <aside className="editorial-side-dock is-left" aria-label="市场数据左侧轨道" ref={leftDockRef}><Mag7DataPanel data={data} />{leftAssetGroups.map((group) => <AssetGroupPanel group={group} previous={previous} key={group.id} />)}</aside>
      <aside className="editorial-side-dock is-right" aria-label="市场数据右侧轨道" ref={rightDockRef}>{rightAssetGroups.map((group) => <AssetGroupPanel group={group} previous={previous} key={group.id} />)}<CryptoDataPanel data={data} btc={btc} /><Day1BtcMetricsPanel data={data} /><div><SideNewsPanel news={snapshot?.news || []} /></div></aside>
    </> : null}
    <div className="editorial-wrap">
      {error ? <div className="editorial-error">{error}</div> : null}
      {brief?.cache.stale || brief?._pageCache?.state === 'stale' ? <p role="status" className="editorial-intelligence-foot">当前显示 {snapshot.date} {shanghaiTime(snapshot.generatedAt)} 的缓存简报，新版就绪后会自动显示。</p> : null}

      {previous && <p role="status" className="editorial-intelligence-foot">部分行情正在补齐。标有“上期”的卡片来自 {shanghaiTime(previous.generatedAt)} 版，不计入本期在线数和计算。</p>}
      <section className="editorial-lead" aria-label="预留数据区域">
        <div className="editorial-lead-metrics"><div className="editorial-tile-grid">{data ? [
          ["美股 F&G", data.sentiment.stockFearGreed], ["VIX 波动率", data.sentiment.vix],
          ["CNN F&G 变化", fearGreedChangeMetric(data.sentiment.stockFearGreed, "CNN Fear & Greed"), changeClass(data.sentiment.stockFearGreed.change).replace("is-", "")],
          ["加密 F&G", data.sentiment.cryptoFearGreed], ["MVRV Z-Score", data.sentiment.mvrvZScore],
          ["Crypto F&G 变化", fearGreedChangeMetric(data.sentiment.cryptoFearGreed, "Crypto Fear & Greed"), changeClass(data.sentiment.cryptoFearGreed.change).replace("is-", "")],
        ].map(([label, metric, tone]) => { const item = metric as DailyBriefEditorialMetric; return <a className={`editorial-tile is-${tone || sentimentTone(item.value)}`} href={item.sourceUrl} target="_blank" rel="noreferrer" key={label as string}><span>{label as string}</span><strong>{item.display}</strong><small className="editorial-tile-status">{metricCurrentStatus(label as string, item)}</small></a>; }) : Array.from({ length: 6 }, (_, index) => <div className="editorial-tile" key={index}><span>同步中</span><strong>—</strong><small>等待数据</small></div>)}</div></div>
        <div className="editorial-added-visuals"><DailyBriefVisualDashboard data={data} analysis={day1Analysis} summary={summary} btc={btc} /></div>
        <div className="editorial-intelligence">
          <div className="editorial-intelligence-head"><div><span>AI MARKET READING</span><b>Day1 Global 深度解读</b></div><em>AI 生成</em></div>
          {day1Analysis ? <>
            <div className="editorial-intelligence-grid">
              <article><header><span>01 / MACRO</span><b>宏观市场</b></header><p><Highlight text={day1Analysis.macroAnalysis} /></p></article>
              {day1Analysis.cryptoAnalysis ? <article><header><span>02 / CRYPTO</span><b>加密市场</b></header><p><Highlight text={day1Analysis.cryptoAnalysis} /></p></article> : null}
            </div>
            {day1Analysis.actionSuggestions ? <article className="editorial-intelligence-action"><header><span>03 / PLAYBOOK</span><b>行动建议</b></header><p><Highlight text={day1Analysis.actionSuggestions} /></p></article> : null}
          </> : <div className="editorial-intelligence-list">{aiLines.map(([label, text], index) => <article key={label}><span>{String(index + 1).padStart(2, "0")}</span><div><b>{label}</b><p><Highlight text={text} /></p></div></article>)}</div>}
          <div className="editorial-intelligence-foot"><span>{day1Analysis ? "新闻与 AI 摘要 · Day1 Global" : `来源 · ${snapshot?.sources.filter((item) => item.ok).length || 0} 组专业接口`}</span><span>生成 · {shanghaiTime(day1Analysis?.generatedAt || snapshot?.generatedAt)}</span></div>
        </div>
        <div className="editorial-lead-foot"><AlertTriangle size={13} /><span>以上内容仅用于信息整理与风险检查，不构成任何投资建议。</span></div>
        <p className="editorial-intelligence-foot editorial-edition-status" role="status">{snapshot ? `更新 ${shanghaiTime(snapshot.generatedAt)} · 每小时后台更新，页面自动同步；行情截至生成时，休市沿用最近交易日数据${brief?._pageCache?.state === 'stale' ? ' · 新版准备中，显示上次成功缓存' : ''}` : '简报缓存准备中 · 每小时后台更新'}</p>
        {Object.values(snapshot?.repair || {}).some(item => item.state !== 'ready') ? <details className="editorial-intelligence-foot editorial-repair-status"><summary>部分数据待补齐（自动重试，不影响已缓存数据）</summary>{Object.entries(snapshot?.repair || {}).filter(([, item]) => item.state !== 'ready').map(([id, item]) => <p key={id}>{item.label} · {item.detail}</p>)}</details> : null}
        <div className="editorial-chip-row">{(data?.events || []).slice(0, 5).map((event) => <a href={event.url} target="_blank" rel="noreferrer" key={event.id} title={`${event.date} ${event.title}`}><b>{event.date.slice(5).replace("-", "/")}</b><span>{eventChipLabel(event)}</span></a>)}<button className="editorial-refresh-all" type="button" onClick={() => void load(true)} disabled={loading} title="重新拉取行情、新闻、链上指标与 AI 摘要"><RefreshCw size={15} className={loading ? "is-spinning" : ""} /><span>{loading ? "正在刷新数据" : "刷新全部数据"}</span><small>LIVE</small></button></div>
      </section>

      <div className="editorial-report-grid"><main className="editorial-main-column is-full">

        <section className="editorial-assets-section"><div className="editorial-section-head"><h2>跨资产数据矩阵</h2><small>YAHOO FINANCE · BINANCE · COINGECKO · COIN METRICS</small></div>
          <div className="editorial-asset-groups" ref={assetGroupsRef}>{assetGroups.map((group) => <AssetGroupPanel group={group} previous={previous} key={group.id} />)}{!assetGroups.length ? <div className="editorial-assets-loading"><Radio size={17} />正在建立跨资产数据链路…</div> : null}</div>

        </section>

        <section className="editorial-original-market-section"><div className="editorial-section-head"><h2>Mag7 &amp; 加密数据</h2><small>YAHOO FINANCE · BINANCE · COIN METRICS · GLASSNODE</small></div><div className="editorial-table-pair"><Mag7DataPanel data={data} /><CryptoDataPanel data={data} btc={btc} /></div></section>
      </main>

      </div>
    </div>

    <footer className="editorial-ticker"><div><i />GLOBAL ALERT</div><div className="editorial-ticker-window"><div className="editorial-ticker-track">{[...tickerAlerts, ...tickerAlerts].map((alert, index) => alert.url ? <a href={alert.url} target="_blank" rel="noreferrer" title={`打开：${alert.title}`} key={`${index}-${alert.title}`}><b>{alert.category}</b>{alert.title}</a> : <span key={`${index}-${alert.title}`}><b>{alert.category}</b>{alert.title}</span>)}</div></div></footer>
  </div>;
}
