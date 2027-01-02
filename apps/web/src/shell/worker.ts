/**
 * The service worker at `/`, which serves `/` and `/v2/` offline (docs/decisions/0006-service-worker.md). A new version is installed beside the old
 * one. It waits until the page is reloaded, or in an installed app until that is hidden.
 */
import { isOnWifi, isSavingData } from '@av/state';
import { keepsPacks } from '@av/state/store';
import { onReleased, reloadIfServed, reloadsHeld } from './reload.ts';

/** Installed, or on a device that stores forecasts. Nobody reloads such an app. */
const isKept = (): boolean => keepsPacks() || !matchMedia('(display-mode: browser)').matches;
/** The first copy of the app is over 1 MB. */
const mayDownload = (): boolean => isKept() || (isOnWifi() && !isSavingData());
/** The site can turn all workers off. */
async function isTurnedOff(): Promise<boolean> {
  try {
    const response = await fetch('/sw-off.json', { cache: 'no-store' });
    return ((await response.json()) as { readonly off?: unknown }).off === true;
  } catch {
    return false;
  }
}
/** Null for an address without a worker (such as `/v1/`), and in development. */
export function container(): ServiceWorkerContainer | null {
  const { pathname } = location;
  const hasPath = pathname === '/' || pathname === '/v2' || pathname.startsWith('/v2/');
  const hasWorker = import.meta.env.PROD && hasPath && 'serviceWorker' in navigator;
  return hasWorker ? navigator.serviceWorker : null;
}
/** The new version replaces the old one, unless another window shows the old one. */
const replace = ({ waiting }: ServiceWorkerRegistration): void => waiting?.postMessage('skip-waiting');

/** The new version may replace the page this long after the app was opened or shown, ms. Later it would disturb the pilot. */
const JUST_MS = 3000;
/** The version on the screen is not the one of the worker, whose files are not those of the page. */
let isReplaced = false;
/** Time since the page was opened, when the app was shown last, ms. */
let shownAt = 0;
function changeVersion(): void {
  const now = performance.now();
  if (!isReplaced || document.hidden || now - shownAt > JUST_MS || reloadsHeld()) return;
  /* a page that has just been opened has no forecast to lose */
  if (now < JUST_MS) location.reload();
  else void reloadIfServed({ patience: JUST_MS });
}
/** Longest wait for a new version to be stored and take over, ms. */
const TAKE_MS = 30_000;
/**
 * Whether a reload now gets the site's version. The worker answers it with the page of its own version, whose files
 * the site may have deleted, so a new version is stored and put in charge first.
 */
export function takeNewVersion(): Promise<boolean> {
  const serviceWorker = container();
  /* a worker that took over already answers with the new page */
  if (!serviceWorker?.controller || isReplaced) return Promise.resolve(true);
  let isLate = false;
  const isTaken = new Promise<boolean>(resolve => {
    setTimeout(() => {
      isLate = true;
      resolve(false);
    }, TAKE_MS);
    serviceWorker.addEventListener('controllerchange', () => resolve(true), { once: true });
  });
  const offer = async (): Promise<boolean> => {
    const registration = await serviceWorker.getRegistration();
    const next =
      registration &&
      (registration.installing ?? registration.waiting ?? (await registration.update(), registration.installing));
    if (!next) return false;
    const tell = (): void => {
      if (!isLate && next.state === 'installed' && !reloadsHeld()) replace(registration);
    };
    next.addEventListener('statechange', tell);
    tell();
    return isTaken;
  };
  return Promise.race([isTaken, offer()]);
}
/** Called first, so that no change of the worker is missed. Opens the version that waits after a reload, which the old worker answers itself. */
export async function openNewVersion(): Promise<void> {
  const serviceWorker = container();
  if (!serviceWorker) return;
  let hasWorker = serviceWorker.controller !== null;
  serviceWorker.addEventListener('controllerchange', () => {
    /* the first worker has the version that is open */
    isReplaced = hasWorker;
    hasWorker = true;
    changeVersion();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) shownAt = performance.now();
    changeVersion();
  });
  const start = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (!hasWorker || start?.type !== 'reload') return;
  const registration = await serviceWorker.getRegistration();
  if (registration) replace(registration);
}

function replaceWhileHidden(registration: ServiceWorkerRegistration): void {
  let isLeaving = false;
  const replaceIfHidden = (): void => {
    if (document.hidden && !isLeaving && !reloadsHeld()) replace(registration);
  };
  /* a reload hides the page too. Its answer has the old version, whose files go with the old worker */
  addEventListener('pagehide', () => {
    isLeaving = true;
  });
  addEventListener('pageshow', () => {
    isLeaving = false;
  });
  registration.addEventListener('updatefound', () =>
    registration.installing?.addEventListener('statechange', replaceIfHidden)
  );
  document.addEventListener('visibilitychange', replaceIfHidden);
  /* a download that ends while the app is hidden lets the new version in, with no other event to come */
  onReleased(replaceIfHidden);
  replaceIfHidden();
}
/** Registers the worker, and looks for a new version whenever the app is shown. */
export async function keepWorker(): Promise<void> {
  const serviceWorker = container();
  if (!serviceWorker || (await isTurnedOff()) || (!serviceWorker.controller && !mayDownload())) return;
  const registration = await serviceWorker.register('/sw.js', { scope: '/' });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !isReplaced) void registration.update().catch(() => {});
  });
  if (isKept()) replaceWhileHidden(registration);
}
