import { PACKS_KEY } from '@av/versions';
import { writeStored } from '../../platform/storage';
import { SHELL_CACHE, SHOWN_MS } from './pack-shell';

interface Opening { activate(worker: ServiceWorker): void; reload(): void }

let watch: AbortController | null = null, watched: ServiceWorkerRegistration | null = null, removed = false;

function keepCurrent(registration: ServiceWorkerRegistration, opening?: Opening): void {
  if (registration === watched) return;
  // A first claim and a registration replacing one we removed both leave the page in place.
  let controlled = !removed && !watched && !!navigator.serviceWorker.controller;
  watch?.abort(); watch = new AbortController();
  watched = registration;
  const { signal } = watch;
  let replaced = false, shown = 0;
  const reload = opening?.reload ?? (() => window.location.reload());
  const activate = () => registration.waiting?.postMessage('skip-waiting');
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    replaced = controlled; controlled = true;
    // A suspended page can learn of the new worker just after it is shown.
    if (replaced && !document.hidden && performance.now() - shown < SHOWN_MS) reload();
  }, { signal });
  // On reload, the incoming tab must attach its controllerchange listener before takeover.
  window.addEventListener('pagehide', event => { if (!event.persisted) watch?.abort(); }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) activate();
    else if (replaced) reload();
    else { shown = performance.now(); void registration.update().catch(() => {}); }
  }, { signal });
  // The page can hide before installation finishes, or open with the next shell already waiting.
  const installed = () => { if (document.hidden) activate(); };
  const installing = () => registration.installing?.addEventListener('statechange', installed, { once: true, signal });
  registration.addEventListener('updatefound', installing, { signal });
  installing();
  if (controlled && registration.waiting && performance.now() < SHOWN_MS) {
    if (opening) opening.activate(registration.waiting);
    else activate();
  } else installed();
}

/** Observe a shared registration without recreating one another tab removed. */
export function watchController(registration: ServiceWorkerRegistration, opening?: Opening): void {
  if (!removed && !watched) keepCurrent(registration, opening);
}

/** A browser tab's own reload runs a waiting update, as it would without the worker: one more reload within 3 s of opening. */
export function adoptOnReload(registration: ServiceWorkerRegistration, opening: Opening): void {
  if (!registration.waiting || performance.now() >= SHOWN_MS) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (performance.now() < SHOWN_MS) opening.reload(); }, { once: true });
  opening.activate(registration.waiting);
}

/** Removes the worker and its shell once packs are switched off. */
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
    keepCurrent(await navigator.serviceWorker.register('/sw.js'));
    return;
  }
  // Switched off: the worker deletes what it stored; the page forgets its packs and removes the worker too.
  writeStored(PACKS_KEY, null);
  await removeWorker();
}
