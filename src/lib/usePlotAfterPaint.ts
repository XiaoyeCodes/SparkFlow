import { useEffect, useState } from 'react';

// Plotly builds several thousand SVG nodes in a single task. On a cache hit,
// paint the selected ticker and its metrics before drawing the full plot.
// Requests, data and ranges are unaffected. A rapid switch cancels the old job.
export function usePlotAfterPaint(hasCachedData: boolean) {
  const [ready, setReady] = useState(!hasCachedData);
  useEffect(() => {
    if (ready) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setReady(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [ready]);
  return ready;
}
