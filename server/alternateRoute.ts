/**
 * For idempotent public reads only. A fast primary makes one request. A failed
 * or slow primary releases one alternate, and only a validated result wins.
 * Each transport must also impose its own timeout on the entire response.
 */
export async function alternateRoute<T>(
  primary: (signal: AbortSignal) => Promise<T>,
  alternate: (signal: AbortSignal) => Promise<T>,
  delayMs: number,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const timer = setTimeout(release, delayMs);
  try {
    const first = Promise.resolve().then(() => primary(signal)).catch(error => { release(); throw error; });
    const second = gate.then(() => {
      signal.throwIfAborted();
      return alternate(signal);
    });
    return await Promise.any([first, second]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    release();
  }
}
