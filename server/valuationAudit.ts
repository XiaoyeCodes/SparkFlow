import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { ValuationDashboard, ValuationInputs, ValuationLookback } from '../src/lib/ibkr/valuationTypes.ts';

type AuditRow = { id: string; fetchedAt: string };
type Batch = { kind: 'valuation-audit'; directory: string; ids: string[] };

export interface StoredSnapshot {
  schemaVersion: 1;
  id: string;
  fetchedAt: string;
  inputs: ValuationInputs;
  windows: Record<ValuationLookback, ValuationDashboard & { snapshotId: string }>;
}

export function isStoredSnapshot(value: unknown, expectedId: string): value is StoredSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<StoredSnapshot>;
  if (candidate.schemaVersion !== 1 || candidate.id !== expectedId || !/^[a-f0-9]{24}$/.test(expectedId)
    || typeof candidate.fetchedAt !== 'string' || !Number.isFinite(Date.parse(candidate.fetchedAt))
    || candidate.inputs?.fetchedAt !== candidate.fetchedAt || !candidate.windows) return false;
  return ([1, 3, 5, 10] as const).every(years => {
    const item = candidate.windows?.[years];
    return Boolean(item && item.snapshotId === expectedId && item.fetchedAt === candidate.fetchedAt
      && item.lookbackYears === years && typeof item.rules?.version === 'string'
      && item.audit?.inputs?.fetchedAt === candidate.fetchedAt && Array.isArray(item.metrics)
      && Array.isArray(item.score?.contributions) && Array.isArray(item.chart?.points));
  });
}

// A cold directory can contain hundreds of MB of JSON. Only the validated
// index crosses the thread boundary. No worker stays alive between batches.
if (!isMainThread && workerData?.kind === 'valuation-audit') {
  const { directory, ids } = workerData as Batch;
  const rows: AuditRow[] = [];
  for (const id of ids) {
    if (!/^[a-f0-9]{24}$/.test(id)) continue;
    try {
      const data: unknown = JSON.parse(readFileSync(path.join(directory, id + '.json'), 'utf8'));
      if (isStoredSnapshot(data, id)) rows.push({ id, fetchedAt: data.fetchedAt });
    } catch { /* Deleted or damaged records stay unindexed and are retried on the next scan. */ }
  }
  parentPort!.postMessage(rows);
}

function inspectBatch(batch: Batch) {
  return new Promise<AuditRow[]>((resolve, reject) => {
    const worker = new Worker(new URL('./valuationAudit.ts', import.meta.url), { workerData: batch });
    let result: AuditRow[] | undefined;
    worker.once('message', rows => { result = rows; });
    worker.once('error', reject);
    worker.once('exit', code => {
      if (!code && result) resolve(result);
      else reject(new Error('AUDIT_INDEX_WORKER_FAILED'));
    });
  });
}

export async function scanAuditFiles(directory: string, ids: string[], bytes: number,
  readOne: (id: string) => Promise<AuditRow>) {
  // For a normal single new record or runtimes without TS support, avoid
  // starting a worker. The exact same schema guard is used on both paths.
  if (ids.length >= 4 && bytes >= 16 * 1024 * 1024 && 'typescript' in process.features && process.features.typescript) {
    const count = availableParallelism() >= 4 ? 2 : 1;
    try {
      const groups = await Promise.all(Array.from({ length: count }, (_, i) =>
        inspectBatch({ kind: 'valuation-audit', directory, ids: ids.filter((_, n) => n % count === i) })));
      return groups.flat();
    } catch {
      console.warn('[valuation] audit worker unavailable, validating on the main thread');
    }
  }
  const rows: AuditRow[] = [];
  for (const id of ids) {
    try {
      const { fetchedAt } = await readOne(id);
      rows.push({ id, fetchedAt });
    } catch { /* Do not list unreadable audits. */ }
  }
  return rows;
}
