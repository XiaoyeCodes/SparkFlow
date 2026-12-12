export type ValuationLookback = 1 | 3 | 5 | 10;
export type ValuationSeriesId = 'vix' | 'spx' | 'ndx' | 'pe' | 'qqqPe' | 'forwardYield' | 'treasury10y' | 'fearGreed'
  | 'marketCap' | 'gdp' | 'cape' | 'treasury2y';
export type ValuationMetricId = 'vix' | 'spx' | 'ndx' | 'pe' | 'qqqPe' | 'forwardYield' | 'erp';
export type ValuationStatus = 'live' | 'delayed' | 'frozen' | 'close' | 'snapshot' | 'stale' | 'missing';

export interface ValuationPoint { date: string; value: number }
export interface ValuationSeries {
  retrievalWarning?: string;
  points: ValuationPoint[];
  current: number | null;
  asOf: string | null;
  source: string;
  sourceUrl: string | null;
  status: ValuationStatus;
  note: string;
}
export interface ValuationInputs {
  fetchedAt: string;
  series: Record<Exclude<ValuationSeriesId, 'qqqPe' | 'marketCap' | 'gdp' | 'cape' | 'treasury2y'>, ValuationSeries>
    & Partial<Record<'qqqPe' | 'marketCap' | 'gdp' | 'cape' | 'treasury2y', ValuationSeries>>;
}
export interface ValuationCoverage {
  complete: boolean;
  start: string | null;
  end: string | null;
  samples: number;
  requiredStart: string;
  reason: string | null;
}
export interface ValuationMetric {
  id: ValuationMetricId;
  label: string;
  current: number | null;
  unit: 'index' | 'times' | 'percent';
  percentile: number | null;
  deviationPercent: number | null;
  trendValue: number | null;
  asOf: string | null;
  source: string;
  sourceUrl: string | null;
  status: ValuationStatus;
  note: string;
  coverage: ValuationCoverage;
  eligible: boolean;
}
export interface ValuationContribution {
  id: 'spx' | 'ndx' | 'pe' | 'erp' | 'vix' | 'fearGreed';
  label: string;
  /** Percentage of the total score, summing to 100. */
  weight: number;
  /** Buy signal in [0, 100], before weighting. */
  signal: number | null;
  /** signal × weight / 100, without intermediate rounding. */
  points: number | null;
  reason: string | null;
}
export interface ValuationRules {
  version: string;
  formula: string;
  weights: Record<ValuationContribution['id'], number>;
  methodology: string[];
}
export interface ValuationSnapshot {
  retrievalWarning?: string;
  current: number | null;
  asOf: string | null;
  status: ValuationStatus;
  source: string;
  sourceUrl: string | null;
  note: string;
  eligible: boolean;
}
export interface ValuationChart {
  label: string;
  points: { date: string; value: number; trend: number }[];
  note: string;
}
export interface ValuationDashboard {
  cache?: { checkedAt: string; nextCheckAt: string; refreshing: boolean; error: string | null };
  fetchedAt: string;
  lookbackYears: ValuationLookback;
  window: { start: string; end: string };
  metrics: ValuationMetric[];
  score: {
    value: number | null;
    label: string;
    conclusion: string;
    contributions: ValuationContribution[];
    coverageWeight: number;
    missing: string[];
  };
  chart: ValuationChart;
  charts: Record<'spx' | 'ndx' | 'vix', ValuationChart>;
  sentiment: ValuationSnapshot;
  treasury: ValuationSnapshot;
  riskRadar: Record<'marketCap' | 'gdp' | 'cape' | 'treasury2y', ValuationSnapshot>;
  rules: ValuationRules;
  /** Raw input values, timestamps and rules required for deterministic replay. */
  audit: { inputs: ValuationInputs; lookbackYears: ValuationLookback; rules: ValuationRules; contributions: ValuationContribution[] };
}

export const VALUATION_MAX_AGE_DAYS: Record<ValuationSeriesId | 'erp', number> = {
  spx: 7, ndx: 7, vix: 7, pe: 7, qqqPe: 7, forwardYield: 45, treasury10y: 7, fearGreed: 7, erp: 7,
  marketCap: 270, gdp: 270, cape: 45, treasury2y: 7,
};

// A persisted snapshot was eligible when it was created. A later reader must
// also check the original observation dates against the same model windows.
export function currentRiskContext(view: Pick<ValuationDashboard, 'riskRadar' | 'treasury' | 'sentiment'>, now = Date.now()) {
  const usable = (item: ValuationSnapshot | undefined, id: ValuationSeriesId) => {
    const asOf = Date.parse(item?.asOf || '');
    return item?.eligible && item.status !== 'missing' && item.status !== 'stale' && Number.isFinite(item.current)
      && asOf <= now && now - asOf <= VALUATION_MAX_AGE_DAYS[id] * 86_400_000;
  };
  return usable(view.riskRadar?.marketCap, 'marketCap') && usable(view.riskRadar?.gdp, 'gdp')
    && usable(view.riskRadar?.cape, 'cape') && usable(view.riskRadar?.treasury2y, 'treasury2y')
    && usable(view.treasury, 'treasury10y') && usable(view.sentiment, 'fearGreed');
}
