import { flagPacks, hasPacks } from './pack-flag';

const PRESENTED_WAIT_MS = 15_000;

/** Removes the worker and its shell once the last pack is deleted. */
export async function removeWorker(): Promise<void> {
  for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  await caches.delete('av-shell-v1');
}

/** Whether `/sw-off.json` switches packs off; the worker checks the same switch on every page load. */
export const switchedOff = (): Promise<boolean> => fetch('/sw-off.json', { cache: 'no-store' }).then(response => response.json()).then((body: { off?: unknown }) => body.off === true, () => false);

/**
 * Keeps a long-lived page on the current worker: a home-screen app is resumed, not reopened, so it never navigates
 * and a new worker would wait for good. Each return to the front checks for one; a worker that waits takes over once
 * the page is hidden, and the page reloads into its shell when it is next shown.
 */
function keepCurrent(registration: ServiceWorkerRegistration): void {
  let replaced = false, controlled = navigator.serviceWorker.controller !== null;
  // The first worker claiming the page that installed it replaces nothing.
  navigator.serviceWorker.addEventListener('controllerchange', () => { replaced = controlled; controlled = true; });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') registration.waiting?.postMessage('skip-waiting');
    else if (replaced) window.location.reload();
    else void registration.update().catch(() => {});
  });
}

let watched = false;
async function register(): Promise<void> {
  if (!(await switchedOff())) {
    const registration = await navigator.serviceWorker.register('/sw.js');
    if (!watched) { watched = true; keepCurrent(registration); }
    return;
  }
  // Switched off: the worker deletes what it stored; the page forgets its packs and removes the worker too.
  flagPacks(false);
  await removeWorker();
}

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
    register().catch(() => {});
  };
  const observer = typeof PerformanceObserver === 'function' ? new PerformanceObserver(list => { if (list.getEntriesByName('av:presented').length) start(); }) : null;
  const timer = setTimeout(start, PRESENTED_WAIT_MS);
  observer?.observe({ type: 'mark', buffered: true });
}

/** Registers the worker for a first download; it claims the page, so what downloads is served without a reload. */
export const ensureWorker = (): Promise<void> => register();

