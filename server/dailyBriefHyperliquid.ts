import { alternateRoute } from './alternateRoute.ts';

export const HYPE_PRICE = 'https://api.coingecko.com/api/v3/simple/price?ids=hyperliquid&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true';
export const HYPE_HISTORY = 'https://api.coingecko.com/api/v3/coins/hyperliquid/market_chart?vs_currency=usd&days=90&interval=daily';
const SECONDARY = 'https://api.coinpaprika.com/v1/tickers/hype-hyperliquid?quotes=USD';
const MINUTE = 60_000;
type Transport = (url: string, route: 'direct' | 'proxy', timeout: number, signal?: AbortSignal) => Promise<string>;

// A spot quote and its 24h return must be a pair from the same USD observation.
// The last chart point may be a daily close. It is never used as a spot fallback.
function parseQuote(text: string, primary: boolean, now: number) {
  const data = JSON.parse(text);
  if (!primary && (data?.id !== 'hype-hyperliquid' || data.symbol !== 'HYPE')) throw new Error('HYPE_ID_MISMATCH');
  const price = primary ? data?.hyperliquid?.usd : data.quotes?.USD?.price;
  const changePercent = primary ? data?.hyperliquid?.usd_24h_change : data.quotes?.USD?.percent_change_24h;
  const at = primary ? data?.hyperliquid?.last_updated_at * 1000 : Date.parse(data.last_updated);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(changePercent)
    || !Number.isFinite(at) || at > now + MINUTE || now - at > 15 * MINUTE) throw new Error('HYPE_QUOTE_INVALID');
  return JSON.stringify({
    price, changePercent, updatedAt: new Date(at).toISOString(),
    source: primary ? 'CoinGecko' : 'CoinPaprika · 备用美元报价及 24h 涨跌幅，历史来自 CoinGecko',
    sourceUrl: primary ? 'https://www.coingecko.com/en/coins/hyperliquid' : 'https://coinpaprika.com/coin/hype-hyperliquid/',
  });
}

function parseHistory(text: string, now: number) {
  const rows = JSON.parse(text)?.prices;
  let last = 0;
  if (!Array.isArray(rows) || rows.length < 2) throw new Error('HYPE_HISTORY_MISSING');
  for (const row of rows) {
    if (!Array.isArray(row) || !Number.isFinite(row[0]) || row[0] <= last || row[0] > now + MINUTE
      || !Number.isFinite(row[1]) || row[1] <= 0) throw new Error('HYPE_HISTORY_INVALID');
    last = row[0];
  }
  if (now - last > 2 * 86_400_000) throw new Error('HYPE_HISTORY_STALE');
  return text;
}

export function createBriefHyperliquid(request: Transport, hasProxy: boolean, now = Date.now) {
  const resume = new Map<string, number>();
  async function read(url: string, validate: (text: string) => string, timeout: number) {
    const host = new URL(url).hostname;
    if ((resume.get(host) ?? 0) > now()) throw new Error('HYPE_RATE_LIMITED');
    const attempt = async (route: 'proxy' | 'direct', signal?: AbortSignal) => {
      try {
        return validate(await request(url, route, timeout, signal));
      } catch (reason) {
        const error = reason as { status?: number; retryAfter?: string };
        if (error?.status !== 429) throw reason;
        const header = error.retryAfter?.trim() || '';
        const until = /^\d+$/.test(header) ? now() + Number(header) * 1000 : Date.parse(header);
        resume.set(host, Math.max(resume.get(host) ?? 0, Number.isFinite(until) && until > now() ? until : now() + MINUTE));
        // A rate limit applies to the provider, not just this connection.
        // End this race without releasing another route to the same provider.
        return null;
      }
    };
    const result = hasProxy ? await alternateRoute(signal => attempt('proxy', signal),
      signal => attempt('direct', signal), 1500) : await attempt('direct');
    if (result === null) throw new Error('HYPE_RATE_LIMITED');
    return result;
  }
  return {
    async quote() {
      try {
        return await read(HYPE_PRICE, text => parseQuote(text, true, now()), 5500);
      } catch (error) {
        console.warn('[daily-brief] HYPE primary unavailable, checking CoinPaprika',
          error instanceof Error && error.message === 'HYPE_RATE_LIMITED' ? 'HTTP 429' : 'invalid or unavailable quote');
        return read(SECONDARY, text => parseQuote(text, false, now()), 5500);
      }
    },
    history: () => read(HYPE_HISTORY, text => parseHistory(text, now()), 10_000),
  };
}

