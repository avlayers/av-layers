import { flagPacks, SHELL_CACHE } from './pack-flag';

/** How long after the page is shown a new worker's takeover still reloads it. */
const SHOWN_MS = 3_000;

/**
 * Keeps a long-lived page on the current worker: a home-screen app is resumed, not reopened, so it never navigates
 * and a new worker would wait for good. Each return to the front checks for one; a worker that waits takes over once
 * the page is hidden, and the page reloads into its shell when it is next shown.
 * `controlled` is whether a worker this page did not just remove controls it.
 */
function keepCurrent(registration: ServiceWorkerRegistration, signal: AbortSignal, controlled: boolean): void {
  let replaced = false, shown = 0;
  const reload = () => window.location.reload();
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // The first worker claiming the page that installed it replaces nothing.
    replaced = controlled; controlled = true;
    // A suspended page can learn of the new worker just after it is shown: its old assets are gone by then.
    if (replaced && !document.hidden && Date.now() - shown < SHOWN_MS) reload();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) registration.waiting?.postMessage('skip-waiting');
    else if (replaced) reload();
    else { shown = Date.now(); void registration.update().catch(() => {}); }
  }, { signal });
}

let watch: AbortController | null = null, watched: ServiceWorkerRegistration | null = null, removed = false;

/** Removes the worker and its shell once the last pack is deleted. */
export async function removeWorker(): Promise<void> {
  // The page keeps its controller until it reloads, so the next worker registered here replaces nothing.
  watch?.abort(); watch = watched = null; removed = true;
  for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  await caches.delete(SHELL_CACHE);
}

/** How long the switch may take to answer; past it, as on any failure, packs stay on. */
const SWITCH_MS = 10_000;
/** Whether `/sw-off.json` switches packs off; the worker checks the same switch on every page load. */
export const switchedOff = (): Promise<boolean> => fetch('/sw-off.json', { cache: 'no-store', signal: AbortSignal.timeout(SWITCH_MS) }).then(response => response.json()).then((body: { off?: unknown }) => body.off === true, () => false);

/** Registers the worker, or removes it while packs are switched off. A first download's worker claims the page, so what downloads is served without a reload. */
export async function ensureWorker(): Promise<void> {
  if (!(await switchedOff())) {
    const registration = await navigator.serviceWorker.register('/sw.js');
    // Another tab can remove the worker too: a registration this page was not watching replaces nothing either.
    if (registration !== watched) {
      watch?.abort(); watch = new AbortController();
      keepCurrent(registration, watch.signal, !removed && !watched && !!navigator.serviceWorker.controller);
      watched = registration;
    }
    return;
  }
  // Switched off: the worker deletes what it stored; the page forgets its packs and removes the worker too.
  flagPacks(false);
  await removeWorker();
}
