import type { DailyBriefSnapshot } from '../src/lib/dailyBriefTypes.ts';
import { withinBriefDeadline } from './dailyBriefDeadline.ts';

export type DailyBriefRepairTask = {
  id: string;
  label: string;
  needed: (snapshot: DailyBriefSnapshot) => boolean;
  blocked?: (snapshot: DailyBriefSnapshot) => string | undefined;
  lane?: 'crypto-spot' | 'yahoo';
  load: (snapshot: DailyBriefSnapshot) => Promise<(draft: DailyBriefSnapshot) => void>;
};

/** Independent, bounded workers so slow spot quotes cannot block candle recovery. */
export async function runDailyBriefRepairs(options: {
  tasks: DailyBriefRepairTask[];
  get: () => DailyBriefSnapshot;
  commit: (change: (draft: DailyBriefSnapshot) => void) => Promise<void>;
  now?: () => number;
  active?: () => boolean;
}) {
  const now = options.now ?? Date.now;
  async function pool(tasks: DailyBriefRepairTask[], workers: number) {
    let next = 0;
    await Promise.all(Array.from({ length: workers }, async () => {
      while (next < tasks.length) {
        if (options.active && !options.active()) return;
        const task = tasks[next++];
        const current = options.get();
        if (!task.needed(current)) continue;
        const previous = current.repair?.[task.id];
        if (previous?.nextRetryAt && Date.parse(previous.nextRetryAt) > now()) continue;
        const blocked = task.blocked?.(current);
        let patch: ((draft: DailyBriefSnapshot) => void) | undefined;
        let error = blocked;
        if (!blocked) {
          try { patch = await withinBriefDeadline(task.load(structuredClone(current)), 40_000); }
          catch (reason) {
            const timedOut = reason instanceof Error && (reason.name === 'TimeoutError' || reason.message.includes('超时'));
            error = timedOut ? '数据源请求超时，稍后自动重试' : '数据源请求失败，稍后自动重试';
            console.warn('[daily-brief] source failed', task.id, timedOut ? 'timeout' : reason instanceof Error ? reason.name : 'unknown');
          }
        }
        await options.commit(draft => {
          if (!task.needed(draft)) return;
          try {
            const candidate = structuredClone(draft);
            patch?.(candidate);
            Object.assign(draft, candidate);
          } catch { error = '数据格式未通过校验，稍后自动重试'; }
          const incomplete = task.needed(draft);
          const attempts = incomplete ? (previous?.attempts ?? 0) + 1 : 0;
          const delay = blocked ? 300_000 : Math.min(300_000, 30_000 * 2 ** Math.min(attempts - 1, 4));
          draft.repair = { ...draft.repair, [task.id]: {
            label: task.label, state: !incomplete ? 'ready' : blocked ? 'blocked' : 'failed', attempts,
            checkedAt: new Date(now()).toISOString(),
            ...(incomplete ? { nextRetryAt: new Date(now() + delay).toISOString(), detail: error || '来源尚未提供完整数据，稍后自动重试' } : {}),
          } };
        }).catch((reason: NodeJS.ErrnoException) => {
          // Keep unrelated sources running but make failed persistence diagnosable.
          console.warn('[daily-brief] could not persist repair', task.id, reason?.code || reason?.name, reason?.syscall || '');
        });
      }
    }));
  }
  await Promise.all([
    pool(options.tasks.filter(task => !task.lane), 2),
    // A full equity outage used to put sentiment and futures behind 30+ quotes.
    pool(options.tasks.filter(task => task.lane === 'yahoo'), 3),
    pool(options.tasks.filter(task => task.lane === 'crypto-spot'), 2),
  ]);
}
