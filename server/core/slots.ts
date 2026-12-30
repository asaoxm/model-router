/**
 * First come, first served access to something that does one job at a time. `take` resolves to a function that
 * gives the place back, or to null when the line is too long or the caller has gone.
 */
export function createLine(maxWaiting: number): { take: (signal?: AbortSignal) => Promise<(() => void) | null> } {
  let busy = false;
  const waiting: Array<() => void> = [];
  const next = () => {
    const start = waiting.shift();
    if (start) start(); else busy = false;
  };
  const ticket = () => {
    let done = false;
    return () => { if (!done) { done = true; next(); } };
  };
  return {
    take(signal) {
      if (signal?.aborted) return Promise.resolve(null);
      if (!busy) { busy = true; return Promise.resolve(ticket()); }
      if (waiting.length >= maxWaiting) return Promise.resolve(null);
      return new Promise((resolve) => {
        const leave = () => { waiting.splice(waiting.indexOf(start), 1); resolve(null); };
        const start = () => { signal?.removeEventListener("abort", leave); resolve(ticket()); };
        waiting.push(start);
        signal?.addEventListener("abort", leave, { once: true });
      });
    },
  };
}
