/** Runs `task` when the page is idle: `requestIdleCallback`, or a 300 ms timer where the browser lacks it (Safari). Returns a cancel. */
export function whenIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === 'function') { const id = requestIdleCallback(() => task(), { timeout: 2000 }); return () => cancelIdleCallback(id); }
  const id = setTimeout(task, 300);
  return () => clearTimeout(id);
}
