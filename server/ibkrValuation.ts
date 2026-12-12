import { currentRiskContext } from '../src/lib/ibkr/valuationTypes.ts';
import { createHash, randomBytes } from 'node:crypto';
import { link, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { publicStateDirectory } from './runtimeConfig.ts';
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ValuationDashboard, ValuationInputs, ValuationLookback } from '../src/lib/ibkr/valuationTypes.ts';
import { isStoredSnapshot, scanAuditFiles, type StoredSnapshot } from './valuationAudit.ts';
import { loadValuationInputs } from './ibkrValuationData.ts';
import { computeValuationDashboard, VALUATION_RULES } from './ibkrValuationModel.ts';
import { allowedLocalRequest, allowedPublicReadRequest } from './localRequest.ts';

const horizons: ValuationLookback[] = [1, 3, 5, 10];
export const VALUATION_REFRESH_MS = 3600_000;
export const VALUATION_PUBLIC_CACHE_SECONDS = 3_600;
const RISK_RADAR_REPAIR_MS = 60_000;
export function createValuationService(options: {
  stateDir?: string;
  load?: (options?: { force?: boolean }) => Promise<ValuationInputs>;
} = {}) {
  const directory = path.join(options.stateDir ?? publicStateDirectory(), 'valuation-audit');
  const load = options.load ?? loadValuationInputs;
  let latest: StoredSnapshot | null = null;
  let pending: Promise<StoredSnapshot> | null = null;
  let checkedAt = 0;
  let riskRadarRepairAt = 0;
  let restored: Promise<void> | undefined;
  let refreshError: string | null = null;
  // Keep only validated metadata. An audit read still validates the entire file.
  const auditIndex = new Map<string, { fingerprint: string; fetchedAt: string }>();
  async function readSnapshot(id: string): Promise<StoredSnapshot> {
    const value: unknown = JSON.parse(await readFile(path.join(directory, `${id}.json`), 'utf8'));
    if (!isStoredSnapshot(value, id)) throw new Error('快照文件格式无效');
    return value;
  }
  async function persist(snapshot: StoredSnapshot): Promise<StoredSnapshot> {
    await mkdir(directory, { recursive: true });
    const temporary = path.join(directory, `${snapshot.id}.${randomBytes(6).toString('hex')}.tmp`);
    await writeFile(temporary, JSON.stringify(snapshot), 'utf8');
    let savedSnapshot = snapshot;
    try {
      // Link a complete temporary file atomically. An existing audit is immutable,
      // including when two service instances refresh the same inputs together.
      await link(temporary, path.join(directory, `${snapshot.id}.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      savedSnapshot = await readSnapshot(snapshot.id);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
    // A listing begun before the link won't include this snapshot.
    if (scanning) await scanning;
    const saved = await history();
    // Retain a bounded public-market audit, without deleting any account records.
    await Promise.all(saved.slice(48).map(row => unlink(path.join(directory, `${row.id}.json`)).catch(() => undefined)));
    return savedSnapshot;
  }
  async function restore() {
    if (!restored) restored = (async () => {
      try {
        const pointer = JSON.parse(await readFile(path.join(directory, 'latest.json'), 'utf8'));
        if (!/^[a-f0-9]{24}$/.test(pointer.id)) throw new Error('INVALID_POINTER');
        latest = await readSnapshot(pointer.id);
        checkedAt = Math.min(Date.now(), Number(pointer.checkedAt) || Date.parse(latest.fetchedAt));
        refreshError = latest.inputs.series.cape?.retrievalWarning ?? null;
      } catch {
        const saved = await history();
        if (saved[0]) { latest = await readSnapshot(saved[0].id); checkedAt = Math.min(Date.now(), Date.parse(latest.fetchedAt)); }
      }
      // Old audits remain immutable, but an incompatible snapshot must never be
      // served as the current display while its replacement loads.
      if (latest && latest.windows[5].rules.version !== VALUATION_RULES.version) {
        latest = null;
        checkedAt = 0;
      }
    })();
    return restored;
  }
  function refresh(force = false): Promise<StoredSnapshot> {
    if (pending) return pending;
    pending = (async () => {
      const inputs = structuredClone(await load({ force }));
      if (latest && !Object.values(inputs.series).some(series => series && series.current !== null && !['missing', 'stale'].includes(series.status))) {
        throw new Error('NO_FRESH_MARKET_DATA');
      }
      const computed = Object.fromEntries(horizons.map(years => [years, computeValuationDashboard(inputs, years)])) as Record<ValuationLookback, ValuationDashboard>;
      if (latest && riskRadarComplete(latest.windows[5]) && !riskRadarComplete(computed[5])) {
        throw new Error('INCOMPLETE_RISK_RADAR_DATA');
      }
      const id = createHash('sha256').update(JSON.stringify({ inputs, rules: computed[1].rules })).digest('hex').slice(0, 24);
      const windows = Object.fromEntries(horizons.map(years => [years, { ...computed[years], snapshotId: id }])) as StoredSnapshot['windows'];
      const snapshot = await persist({ schemaVersion: 1, id, fetchedAt: inputs.fetchedAt, inputs, windows });
      checkedAt = Date.now();
      latest = snapshot;
      refreshError = inputs.series.cape?.retrievalWarning ?? null;
      const pointer = path.join(directory, `latest.${randomBytes(6).toString('hex')}.tmp`);
      try {
        await writeFile(pointer, JSON.stringify({ id: snapshot.id, checkedAt }), 'utf8');
        await rename(pointer, path.join(directory, 'latest.json'));
      } finally { await unlink(pointer).catch(() => undefined); }
      return snapshot;
    })().catch(error => {
      refreshError = '行情更新失败，保留上次缓存';
      console.warn('[valuation] refresh failed', error instanceof Error && error.message === 'INCOMPLETE_RISK_RADAR_DATA'
        ? 'incomplete risk inputs' : 'source or storage unavailable');
      if (latest) checkedAt = Date.now();
      throw error;
    }).finally(() => { pending = null; });
    return pending;
  }
  async function current(force = false): Promise<StoredSnapshot> {
    await restore();
    if (latest) {
      if (Date.now() - checkedAt < (force ? 10_000 : VALUATION_REFRESH_MS)) return latest;
      if (!force) { void refresh().catch(() => undefined); return latest; }
    }
    return refresh(force);
  }
  function dashboard(snapshot: StoredSnapshot, years: ValuationLookback) {
    return { ...structuredClone(snapshot.windows[years]), cache: cacheMeta() };
  }
  function cacheMeta() {
    return {
      checkedAt: new Date(checkedAt).toISOString(), nextCheckAt: new Date(checkedAt + VALUATION_REFRESH_MS).toISOString(),
      refreshing: Boolean(pending), error: refreshError,
    };
  }
  function riskRadarComplete(view: ValuationDashboard) {
    // The radar uses each ETF's current P/E, not the five-year percentile.
    // Both must be usable before caching the combined response as complete.
    return currentRiskContext(view)
      && ['pe', 'qqqPe'].every(id => {
        const metric = view.metrics.find(item => item.id === id);
        return metric && metric.status !== 'missing' && metric.status !== 'stale'
          && metric.current !== null && Number.isFinite(metric.current) && metric.current > 0
          && Date.parse(metric.asOf || '') >= Date.now() - 10 * 86_400_000
          && Date.parse(metric.asOf || '') <= Date.now() + 86_400_000;
      });
  }
  function bundle(snapshot: StoredSnapshot) {
    return structuredClone({ id: snapshot.id, fetchedAt: snapshot.fetchedAt, windows: snapshot.windows });
  }
  let scanning: Promise<{ id: string; fetchedAt: string }[]> | null = null;
  async function history() {
    scanning ??= scan().finally(() => { scanning = null; });
    return (await scanning).map(row => ({ ...row }));
  }
  async function scan() {
    const files = (await readdir(directory).catch(() => [] as string[])).filter(file => /^[a-f0-9]{24}\.json$/.test(file));
    const available = new Set(files);
    for (const file of auditIndex.keys()) if (!available.has(file)) auditIndex.delete(file);
    const values: { id: string; fetchedAt: string }[] = [];
    const changed = new Map<string, string>();
    let bytes = 0;
    await Promise.all(files.map(async file => {
      const info = await stat(path.join(directory, file), { bigint: true }).catch(() => null);
      if (!info?.isFile()) return;
      const fingerprint = [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
      const id = file.slice(0, -5);
      const entry = auditIndex.get(file);
      if (entry?.fingerprint === fingerprint) {
        values.push({ id, fetchedAt: entry.fetchedAt });
      } else {
        auditIndex.delete(file);
        changed.set(id, fingerprint);
        bytes += Number(info.size);
      }
    }));
    const rows = await scanAuditFiles(directory, [...changed.keys()], bytes, readSnapshot);
    for (const row of rows) {
      auditIndex.set(row.id + '.json', { fingerprint: changed.get(row.id)!, fetchedAt: row.fetchedAt });
      values.push(row);
    }
    return values.sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt) || a.id.localeCompare(b.id));
  }
  async function audit(id: string) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('无效快照编号');
    return bundle(await readSnapshot(id));
  }
  return {
    get: async (years: ValuationLookback, force = false) => {
      if (!horizons.includes(years)) throw new Error('VALUATION_LOOKBACK_INVALID');
      return dashboard(await current(force), years);
    },
    riskRadar: async (force = false) => {
      let snapshot = await current(force);
      let view = snapshot.windows[5];
      // A transient source failure used to leave a fresh-looking empty snapshot
      // in memory for an hour. Repair it synchronously, while throttling repair
      // work so concurrent public visitors still share one upstream refresh.
      const needsRepair = !riskRadarComplete(view) || Boolean(refreshError && refreshError !== snapshot.inputs.series.cape?.retrievalWarning);
      if (needsRepair && !pending && !force && Date.now() - riskRadarRepairAt >= RISK_RADAR_REPAIR_MS) {
        riskRadarRepairAt = Date.now();
        try {
          snapshot = await refresh(true);
          view = snapshot.windows[5];
        } catch { /* Return the partial snapshot without allowing it into long-lived caches. */ }
      }
      const metric = (id: 'pe' | 'qqqPe') => view.metrics.find(item => item.id === id);
      return structuredClone({ fetchedAt: view.fetchedAt, treasury: view.treasury, sentiment: view.sentiment,
        riskRadar: view.riskRadar, valuations: { VOO: metric('pe'), QQQ: metric('qqqPe') },
        complete: riskRadarComplete(view), cache: cacheMeta() });
    },
    snapshot: async () => bundle(await current()), history, audit,
    refresh: async () => { await restore(); return current(true); },
  };
}

export function ibkrValuationPlugin(): Plugin {
  const service = createValuationService();
  const install = (server: { httpServer?: { once: (event: string, callback: () => void) => unknown } | null; middlewares: { use: (handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => unknown } }) => {
    // The app service maintains the hourly cache even when this page is closed.
    void service.riskRadar().catch(() => undefined);
    const timer = setInterval(() => { void service.refresh().catch(() => undefined); }, VALUATION_REFRESH_MS);
    timer.unref();
    // Retry incomplete risk inputs in the background instead of leaving that
    // first repair to a visitor arriving later in the hour.
    const repairTimer = setInterval(() => { void service.riskRadar().catch(() => undefined); }, RISK_RADAR_REPAIR_MS);
    repairTimer.unref();
    server.httpServer?.once('close', () => { clearInterval(timer); clearInterval(repairTimer); });
    server.middlewares.use((req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/api/ibkr-valuation' && !url.pathname.startsWith('/api/ibkr-valuation/')) return next();
      const send = (status: number, payload: unknown, cacheControl = 'no-store') => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', cacheControl);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(JSON.stringify(payload));
      };
      if (!allowedPublicReadRequest(req.headers)) return send(403, { error: '只允许同源读取公开行情' });
      if (req.method !== 'GET') return send(405, { error: '只读行情接口仅接受 GET' });
      void (async () => {
        if (url.pathname === '/api/ibkr-valuation/risk-radar') {
          const force = url.searchParams.get('fresh') === '1' && allowedLocalRequest(req.headers, req.socket.localPort ?? 0);
          res.setHeader('X-SparkFlow-Refresh-Mode', force ? 'forced-local' : 'scheduled-cache');
          const payload = await service.riskRadar(force);
          const cacheControl = force || payload.cache.error || payload.cache.refreshing ? 'no-store' : payload.complete
            ? `public, max-age=300, s-maxage=${VALUATION_PUBLIC_CACHE_SECONDS}, stale-while-revalidate=86400`
            : 'no-store';
          return send(200, payload, cacheControl);
        }
        if (url.pathname === '/api/ibkr-valuation/history') return send(200, { snapshots: await service.history() });
        if (url.pathname === '/api/ibkr-valuation/snapshot') return send(200, await service.snapshot());
        if (url.pathname.startsWith('/api/ibkr-valuation/audit/')) {
          const id = url.pathname.slice('/api/ibkr-valuation/audit/'.length);
          if (!/^[a-f0-9]{24}$/.test(id)) return send(400, { error: '无效快照编号' });
          try { return send(200, await service.audit(id)); } catch { return send(404, { error: '该快照不存在或已超出保留范围' }); }
        }
        if (url.pathname !== '/api/ibkr-valuation') return send(404, { error: '行情接口不存在' });
        const requested = url.searchParams.get('years') ?? '5';
        if (!['1', '3', '5', '10'].includes(requested)) return send(400, { error: '回看窗口仅支持 1 / 3 / 5 / 10 年' });
        // Public visitors can only read the shared snapshot. A force refresh is
        // intentionally honored on localhost; scheduled service refreshes own
        // all upstream traffic in production.
        const force = url.searchParams.get('fresh') === '1' && allowedLocalRequest(req.headers, req.socket.localPort ?? 0);
        const cacheControl = force ? 'no-store' : `public, max-age=300, s-maxage=${VALUATION_PUBLIC_CACHE_SECONDS}, stale-while-revalidate=86400`;
        res.setHeader('X-SparkFlow-Refresh-Mode', force ? 'forced-local' : 'scheduled-cache');
        return send(200, await service.get(Number(requested) as ValuationLookback, force), cacheControl);
      })().catch(() => { if (!res.writableEnded) send(503, { error: '市场数据暂不可用，请稍后刷新。上次导出的计算记录仍可离线查看。' }); });
    });
  };
  return { name: 'ibkr-valuation-monitor', configureServer: install, configurePreviewServer: install };
}
