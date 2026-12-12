import test from 'node:test';
import assert from 'node:assert/strict';
import { briefRules, reconcileBrief } from '../../server/dailyBriefRules.ts';

test('selective repairs update rule text and source status but preserve the edition and AI text', () => {
  const missing = { value: null, display: '暂无数据' };
  const e = {
    sentiment: { stockFearGreed: missing, cryptoFearGreed: missing, vix: missing, mvrvZScore: missing, lthSupplyRatio: missing },
    signals: { coverage: 0 }, indices: [], crypto: [], events: [],
    onchain: { sopr: missing, lthSopr: missing, puellMultiple: missing, fundingRate: missing },
  };
  const checkedAt = '2026-09-17T04:02:00.000Z';
  const edition = '2026-09-17T04:00:00.000Z';
  const snapshot = { generatedAt: edition, summaryMode: 'rules', markets: [], macro: [], news: [], editorial: e,
    summary: briefRules([], [], [], e), sources: [{ id: 'cnn-fng', ok: false }, { id: 'glassnode-chain', ok: false }],
    repair: { 'cnn-fng': { state: 'ready', checkedAt }, 'glassnode:sopr': { state: 'blocked', checkedAt } } };
  assert.match(snapshot.summary.headline, /美股情绪待更新/);
  e.sentiment.stockFearGreed = { value: 31, display: '31', label: '恐惧' };
  e.sentiment.vix = { value: 21.5, display: '21.50' };
  e.crypto = [{ symbol: 'BTC', price: 12345 }];
  e.signals.coverage = 50;
  snapshot.macro = [{ id: 'vix', value: 21.5 }];
  reconcileBrief(snapshot);
  assert.match(snapshot.summary.headline, /美股情绪恐惧（31）.*VIX 21\.50.*50%/);
  assert.match(snapshot.summary.highlights[1], /12,345/);
  assert.equal(snapshot.generatedAt, edition);
  assert.equal(snapshot.sources[0].fetchedAt, checkedAt);
  assert.equal(snapshot.sources[1].ok, false);
  snapshot.summaryMode = 'ai';
  const model = snapshot.summary = { headline: 'original text' };
  reconcileBrief(snapshot);
  assert.equal(snapshot.summary, model);
});
