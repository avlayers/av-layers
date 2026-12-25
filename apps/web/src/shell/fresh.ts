/**
 * Keeps an open app on the current version. After a deploy an open tab may request files that no longer exist; it then reloads once. The service
 * worker (docs/decisions/0006-service-worker.md) serves the app offline and is replaced while the app is hidden.
 */
import { MINUTE_MS } from '@av/sky/math';
import { isOnWifi, isSavingData } from '../core/net.ts';

const RELOADED = 'wm.reloaded';
/** Least time between two reloads, so an outdated cache cannot cause a loop, ms. */
const AGAIN_MS = MINUTE_MS;
/** Set by v1 if the device stores forecasts. */
const PACKS = 'av.packs';

const revisionOf = (page: ParentNode): string | null =>
  page.querySelector('meta[name="build-deployment"]')?.getAttribute('content') || null;
/** A deploy without v2 redirects to v1, which has a revision as well. */
async function servedRevision(): Promise<string | null> {
  const response = await fetch(location.pathname, { cache: 'no-store' });
  return response.ok ? revisionOf(new DOMParser().parseFromString(await response.text(), 'text/html')) : null;
}
async function reloadIfOld(shown: string): Promise<void> {
  const served = await servedRevision();
  const last = Number(sessionStorage.getItem(RELOADED) ?? 0);
  if (!served || served === shown || Date.now() - last < AGAIN_MS) return;
  sessionStorage.setItem(RELOADED, String(Date.now()));
  location.reload();
}
export function reloadOnDeploy(): void {
  const shown = revisionOf(document);
  let isChecking = false;
  addEventListener('vite:preloadError', () => {
    if (!shown || isChecking) return;
    isChecking = true;
    reloadIfOld(shown)
      .catch(() => {
        /* offline: the next tap requests the file again */
      })
      .finally(() => {
        isChecking = false;
      });
  });
}

function keepsPacks(): boolean {
  try {
    return localStorage.getItem(PACKS) === '1';
  } catch {
    return false;
  }
}
/** The first copy of the app is over 1 MB, so it is stored only for an installed app, on a device that stores forecasts, or on Wi-Fi. */
const mayDownload = (): boolean =>
  keepsPacks() || !matchMedia('(display-mode: browser)').matches || (isOnWifi() && !isSavingData());
/** The site can turn all workers off. */
async function isTurnedOff(): Promise<boolean> {
  try {
    const response = await fetch('/sw-off.json', { cache: 'no-store' });
    return ((await response.json()) as { readonly off?: unknown }).off === true;
  } catch {
    return false;
  }
}
/** Only the app at `/` has a worker. */
export async function keepWorker(): Promise<void> {
  if (!import.meta.env.PROD || location.pathname !== '/' || !('serviceWorker' in navigator)) return;
  const { serviceWorker } = navigator;
  const isFirst = !serviceWorker.controller;
  if ((await isTurnedOff()) || (isFirst && !mayDownload())) return;
  const registration = await serviceWorker.register('/sw.js');
  let hasWorker = !isFirst;
  let isReplaced = false;
  const handOver = (): void => {
    if (document.hidden) registration.waiting?.postMessage('skip-waiting');
  };
  /* a worker that replaces another one has a new version of the app */
  serviceWorker.addEventListener('controllerchange', () => {
    isReplaced = hasWorker;
    hasWorker = true;
  });
  registration.addEventListener('updatefound', () =>
    registration.installing?.addEventListener('statechange', handOver)
  );
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) handOver();
    else if (isReplaced) location.reload();
    else void registration.update().catch(() => {});
  });
  handOver();
}
