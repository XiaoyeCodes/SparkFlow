import type {
  DailyBriefEditorialSnapshot, DailyBriefMarket, DailyBriefNews, DailyBriefPosition, DailyBriefSnapshot, DailyBriefSummary,
} from '../src/lib/dailyBriefTypes.ts';

function summarizeRules(markets: DailyBriefMarket[], macro: DailyBriefMarket[], news: DailyBriefNews[], positions: DailyBriefPosition[]): DailyBriefSummary {
  const changed = markets.filter((item) => item.changePercent !== null);
  const average = changed.length ? changed.reduce((sum, item) => sum + (item.changePercent || 0), 0) / changed.length : 0;
  const vix = macro.find((item) => item.id === 'vix');
  const vixLevel = vix?.value ?? null;
  const tone: DailyBriefSummary['tone'] = vixLevel !== null && vixLevel >= 28
    ? 'risk'
    : average <= -1
      ? 'cautious'
      : average >= 1
        ? 'calm'
        : 'balanced';
  const regime = tone === 'risk' ? '风险偏好承压' : tone === 'cautious' ? '市场偏谨慎' : tone === 'calm' ? '风险偏好回暖' : '多空信号交错';
  const ranked = [...changed].sort((left, right) => Math.abs(right.changePercent || 0) - Math.abs(left.changePercent || 0));
  const highlights = ranked.slice(0, 3).map((item) => `${item.name}${(item.changePercent || 0) >= 0 ? '上涨' : '下跌'} ${Math.abs(item.changePercent || 0).toFixed(2)}%`);
  if (news[0]) highlights.push(`高权重新闻：${news[0].title}`);
  const risks = [
    vixLevel !== null ? `VIX 当前 ${vixLevel.toFixed(2)}，${vixLevel >= 22 ? '波动风险偏高' : '尚未进入高波动区间'}` : 'VIX 数据暂不可用，避免把缺失值视为低风险',
    ...ranked.filter((item) => (item.changePercent || 0) < 0).slice(0, 2).map((item) => `${item.name}弱于其他核心市场`),
  ].slice(0, 3);
  const watchlist = [
    '观察美债收益率与美元是否同向走强',
    '关注中港股开盘后的量价确认，不仅看隔夜叙事',
    '重大新闻至少用第二个可靠来源交叉验证',
  ];
  const rating = tone === 'risk' ? '谨慎' : tone === 'cautious' ? '中性偏谨慎' : tone === 'calm' ? '中性偏积极' : '中性';
  const score = tone === 'risk' ? 28 : tone === 'cautious' ? 42 : tone === 'calm' ? 66 : 52;
  return {
    headline: `${regime}，今天先确认价格与新闻是否相互印证。`,
    regime,
    tone,
    highlights: highlights.slice(0, 3),
    risks,
    watchlist,
    portfolioNotes: positions.length
      ? [`已读取 ${positions.length} 个 IBKR 持仓；优先检查与今日波动最大的市场是否重叠。`]
      : ['IBKR 暂未连接，本次简报不生成个性化持仓判断。'],
    assessment: {
      rating,
      score,
      confidence: changed.length >= 4 && news.length >= 3 ? '中' : '低',
      rationale: `${regime}；评级由核心市场广度、VIX 与当日高权重新闻共同归纳。`,
      advice: [
        { label: '仓位纪律', detail: positions.length ? '先检查现有持仓与今日波动最大的资产是否重叠，避免因同一风险因子形成隐性集中。' : '未连接持仓，因此只给出市场层面的风险提示，不生成个性化仓位比例。' },
        { label: '关键风险', detail: risks[0] || '波动率数据不足，暂不把安静行情视为低风险。' },
        { label: '加密观察', detail: '结合 BTC 价格、现货 ETF 资金流与链上活跃度确认方向，单一指标不构成结论。' },
        { label: '潜在机会', detail: '只跟踪价格与基本面信息相互印证的资产，避免因单日涨跌追逐叙事。' },
        { label: '下周关注', detail: watchlist[0] || '关注下一个高影响事件及其对美元、美债收益率和核心风险资产的同步传导。' },
      ],
      disclaimer: '以上内容仅用于信息整理与风险检查，不构成任何投资建议。',
    },
  };
}

// Reuse the exact same rule inputs after selective repairs. No extra AI call.
export function briefRules(markets: DailyBriefMarket[], macro: DailyBriefMarket[], news: DailyBriefNews[], e: DailyBriefEditorialSnapshot) {
  const { stockFearGreed, cryptoFearGreed, vix } = e.sentiment;
  const latestBtc = e.crypto.find(item => item.symbol === 'BTC')?.price ?? e.btcReferencePrice ?? null;
  const fallback = summarizeRules(markets, macro, news, []);
  fallback.headline = `${stockFearGreed.value === null ? '美股情绪待更新' : `美股情绪${stockFearGreed.label || '中性'}（${stockFearGreed.display}）`}；${cryptoFearGreed.value === null ? '加密情绪待更新' : `加密情绪${cryptoFearGreed.label || '中性'}（${cryptoFearGreed.display}）`}。VIX ${vix.display}，BTC 信号覆盖度 ${e.signals.coverage}%，请先确认价格与事件是否相互印证。`;
  fallback.highlights = [
    `标普500 ${e.indices.find((item) => item.symbol === 'GSPC')?.changePercent?.toFixed(2) ?? '—'}%，VIX ${vix.display}。`,
    `BTC ${latestBtc === null ? '暂无数据' : `$${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(latestBtc)}`}，资金费率 ${e.onchain.fundingRate?.display || '暂无数据'}。`,
    `链上指标可用度 ${[e.sentiment.mvrvZScore, e.sentiment.lthSupplyRatio, e.onchain.sopr, e.onchain.lthSopr, e.onchain.puellMultiple].filter((item) => Number.isFinite(item?.value)).length}/5。`,
  ];
  fallback.watchlist = e.events.map((event) => `${event.date.slice(5).replace('-', '/')} ${event.title}`);
  return fallback;
}

export function reconcileBrief(snapshot: DailyBriefSnapshot) {
  const e = snapshot.editorial;
  if (!e || !snapshot.repair) return;
  if (snapshot.summaryMode === 'rules') snapshot.summary = briefRules(snapshot.markets, snapshot.macro, snapshot.news, e);
  const repairs: Record<string, string[]> = {
    'alternative-fng': ['crypto-fng'], 'cnn-fng': ['cnn-fng'],
    'yahoo-market': e.indices.map(item => 'yahoo:^' + item.symbol),
    'binance-market': ['crypto:0', 'crypto:3'], 'coinmetrics-chain': ['coinmetrics', 'btc-cycle'],
    'glassnode-chain': ['glassnode:sopr'], 'news-feed': ['news'],
  };
  for (const source of snapshot.sources) {
    if (source.ok || (source.id === 'news-feed' && snapshot.day1)) continue;
    const ready = repairs[source.id]?.map(key => snapshot.repair?.[key]).find(item => item?.state === 'ready');
    if (ready) {
      source.ok = true;
      source.fetchedAt = ready.checkedAt;
      source.detail = '初次读取未完成，后台已取得有效数据。';
    }
  }
}
