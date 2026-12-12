import assert from 'node:assert/strict';
import test from 'node:test';
import { createBriefHyperliquid, HYPE_PRICE, HYPE_HISTORY } from '../../server/dailyBriefHyperliquid.ts';

const now = Date.parse('2026-12-12T08:00:00Z');
const primary = (t = now) => JSON.stringify({ hyperliquid: { usd: 12, usd_24h_change: 0, last_updated_at: t / 1000 } });
const backup = { symbol: 'HYPE', id: 'hype-hyperliquid', last_updated: new Date(now).toISOString(),
  quotes: { USD: { price: 13, percent_change_24h: -1 } } };

test('a complete USD primary with zero change is accepted without a second call', async () => {
  const calls = [];
  const api = createBriefHyperliquid(async (url, route) => { calls.push([url, route]); return primary(); }, true, () => now);
  const data = JSON.parse(await api.quote());
  assert.equal(data.changePercent, 0);
  assert.equal(data.price, 12);
  assert.equal(data.source, 'CoinGecko');
  assert.deepEqual(calls, [[HYPE_PRICE, 'proxy']]);
});

test('429 respects Retry-After across requests and never uses another connection to retry a limited provider', async () => {
  for (const after of ['59', new Date(now + 59000).toUTCString()]) {
    let clock = now;
    const calls = [];
    const api = createBriefHyperliquid(async (url, route) => {
      calls.push([url, route]);
      if (url === HYPE_PRICE && clock < now + 59000) throw Object.assign(new Error('HTTP 429'), { status: 429, retryAfter: after });
      return url === HYPE_PRICE ? primary(clock) : JSON.stringify(backup);
    }, true, () => clock);
    const q = JSON.parse(await api.quote());
    assert.equal(q.price, 13);
    assert.equal(q.changePercent, -1);
    assert.equal(q.updatedAt, backup.last_updated);
    assert.match(q.sourceUrl, /coinpaprika\.com/);
    assert.equal(calls.length, 2);
    clock += 58000;
    await assert.rejects(api.history(), /RATE_LIMITED/);
    assert.equal(JSON.parse(await api.quote()).price, 13);
    assert.equal(calls.length, 3);
    clock += 1000;
    assert.equal(JSON.parse(await api.quote()).price, 12);
    assert.deepEqual(calls.filter(c => c[0] === HYPE_PRICE).map(c => c[1]), ['proxy', 'proxy']);
  }
});

test('rejects wrong assets, mixed currencies, missing change, future and stale observations', async () => {
  for (const bad of [
    { ...backup, id: 'another-hype' }, { ...backup, symbol: 'BTC' },
    { ...backup, last_updated: new Date(now + 61000).toISOString() },
    { ...backup, last_updated: new Date(now - 901000).toISOString() },
    { ...backup, quotes: { EUR: backup.quotes.USD } },
    { ...backup, quotes: { USD: { price: 13, percent_change_24h: null } } },
  ]) {
    const api = createBriefHyperliquid(async url => url === HYPE_PRICE ? primary(now - 901000) : JSON.stringify(bad), false, () => now);
    await assert.rejects(api.quote(), /HYPE_/);
  }
});

test('the 90-day series stays independent of spot and rejects corrupt, unordered or expired data', async () => {
  const prices = [[now - 86000000, 12], [now, 13]];
  for (const rows of [prices, [...prices].reverse(), [[now, 1]], [[1, 1], [2, 2]], [[now - 1, 1], [now, null]]]) {
    const api = createBriefHyperliquid(async url => { assert.equal(url, HYPE_HISTORY); return JSON.stringify({ prices: rows }); }, false, () => now);
    if (rows === prices) assert.deepEqual(JSON.parse(await api.history()).prices, prices);
    else await assert.rejects(api.history(), /HYPE_HISTORY/);
  }
});

