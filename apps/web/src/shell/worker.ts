/**
 * The service worker of the app at `/`, which serves it offline (docs/decisions/0006-service-worker.md). A new version is installed beside the old
 * one, and waits until the app is hidden or reloaded.
 */
import { isOnWifi, isSavingData } from '../core/net.ts';

/** Set by v1 if the device stores forecasts. */
const PACKS = 'av.packs';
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
/** Null for the app at another address, which has no worker, and in development. */
function container(): ServiceWorkerContainer | null {
  const hasWorker = import.meta.env.PROD && location.pathname === '/' && 'serviceWorker' in navigator;
  return hasWorker ? navigator.serviceWorker : null;
}
/** The new version replaces the old one, unless another window shows the old one. */
const replace = ({ waiting }: ServiceWorkerRegistration): void => waiting?.postMessage('skip-waiting');

/** The new version may replace the page this long after a reload, ms. */
const START_MS = 3000;
/** Opens the version that waits after a reload, which the old worker answers with the old version. Called first, so the change is short. */
export async function adoptOnReload(): Promise<void> {
  const serviceWorker = container();
  const start = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (!serviceWorker?.controller || start?.type !== 'reload') return;
  const registration = await serviceWorker.getRegistration();
  if (!registration?.waiting) return;
  const reload = (): void => {
    if (performance.now() < START_MS) location.reload();
  };
  serviceWorker.addEventListener('controllerchange', reload, { once: true });
  replace(registration);
}

/** Registers the worker, and changes to a new version while the app is hidden. */
export async function keepWorker(): Promise<void> {
  const serviceWorker = container();
  if (!serviceWorker) return;
  let hasWorker = serviceWorker.controller !== null;
  if ((await isTurnedOff()) || (!hasWorker && !mayDownload())) return;
  const registration = await serviceWorker.register('/sw.js');
  let isReplaced = false;
  let isLeaving = false;
  const replaceIfHidden = (): void => {
    if (document.hidden && !isLeaving) replace(registration);
  };
  /* a reload hides the page too. Its answer has the old version, whose files go with the old worker */
  addEventListener('pagehide', () => {
    isLeaving = true;
  });
  addEventListener('pageshow', () => {
    isLeaving = false;
  });
  serviceWorker.addEventListener('controllerchange', () => {
    /* the first worker has the version that is open */
    isReplaced = hasWorker;
    hasWorker = true;
  });
  registration.addEventListener('updatefound', () =>
    registration.installing?.addEventListener('statechange', replaceIfHidden)
  );
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) replaceIfHidden();
    else if (isReplaced) location.reload();
    else void registration.update().catch(() => {});
  });
  replaceIfHidden();
}
