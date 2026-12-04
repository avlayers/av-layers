import { hasPacks } from './pack-flag';

const PRESENTED_WAIT_MS = 15_000;

/**
 * The service worker serves packs, so only a device that holds one runs it: a visit without packs
 * has no worker, and pays nothing for one. Registers once the first forecast is on screen
 * (`av:presented`), or after `PRESENTED_WAIT_MS`.
 */
export function registerWorkerWhenPresented(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !hasPacks()) return;
  let started = false;
  const start = () => {
    if (started) return;
    started = true; observer?.disconnect(); clearTimeout(timer);
    // Private windows and blocked storage reject registration; the app runs without the worker.
    import('./worker-control').then(({ ensureWorker }) => ensureWorker()).catch(() => {});
  };
  const observer = typeof PerformanceObserver === 'function' ? new PerformanceObserver(list => { if (list.getEntriesByName('av:presented').length) start(); }) : null;
  const timer = setTimeout(start, PRESENTED_WAIT_MS);
  observer?.observe({ type: 'mark', buffered: true });
}
