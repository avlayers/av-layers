/** Registers the service worker once the first forecast is on screen, or removes it when `/sw-off.json` says so. */
const PRESENTED_WAIT_MS = 15_000;

/** Unregisters the worker and deletes everything it and the pack downloader stored. */
async function removeWorker(): Promise<void> {
  for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  for (const name of await caches.keys()) if (name.startsWith('av-')) await caches.delete(name);
  indexedDB.deleteDatabase('av-packs');
}

async function register(): Promise<void> {
  let off = false;
  // Unreachable offline: the worker stays.
  try { off = (await (await fetch('/sw-off.json', { cache: 'no-store' })).json() as { off?: unknown }).off === true; } catch { /* keep */ }
  if (off) await removeWorker();
  else await navigator.serviceWorker.register('/sw.js');
}

export function registerWorkerWhenPresented(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  let started = false;
  const start = () => {
    if (started) return;
    started = true; observer?.disconnect(); clearTimeout(timer);
    register().catch(error => console.error('Service worker registration failed', error));
  };
  const observer = typeof PerformanceObserver === 'function' ? new PerformanceObserver(list => { if (list.getEntriesByName('av:presented').length) start(); }) : null;
  const timer = setTimeout(start, PRESENTED_WAIT_MS);
  observer?.observe({ type: 'mark', buffered: true });
}
