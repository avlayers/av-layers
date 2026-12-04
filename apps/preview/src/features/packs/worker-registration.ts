const PRESENTED_WAIT_MS = 15_000;

async function register(): Promise<void> {
  // The worker checks the same switch on every page load and removes itself; a switched-off worker is not registered again.
  const off = await fetch('/sw-off.json', { cache: 'no-store' }).then(response => response.json()).then((body: { off?: unknown }) => body.off === true, () => false);
  if (!off) await navigator.serviceWorker.register('/sw.js');
}

/** Registers the service worker of a production build once the first forecast is on screen (`av:presented`), or after `PRESENTED_WAIT_MS`. */
export function registerWorkerWhenPresented(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  let started = false;
  const start = () => {
    if (started) return;
    started = true; observer?.disconnect(); clearTimeout(timer);
    // Private windows and blocked storage reject registration; the app runs without the worker.
    register().catch(() => {});
  };
  const observer = typeof PerformanceObserver === 'function' ? new PerformanceObserver(list => { if (list.getEntriesByName('av:presented').length) start(); }) : null;
  const timer = setTimeout(start, PRESENTED_WAIT_MS);
  observer?.observe({ type: 'mark', buffered: true });
}
