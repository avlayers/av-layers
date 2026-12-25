/**
 * Keeps an open app on the newest version. A tab that lived through a deploy asks for files the site no longer has: it loads itself again, once. The
 * service worker (docs/decisions/0006-service-worker.md) serves the app without a signal, and hands over to its successor while nobody looks.
 */
import { isOnWifi, isSparse } from '../core/net.ts';

const RELOADED = 'wm.reloaded';
/** A second reload waits: a stale cache must not loop, ms. */
const AGAIN_MS = 60_000;
/** Where v1 notes that this phone keeps forecasts. */
const PACKS = 'av.packs';

const revisionOf = (page: ParentNode): string | null =>
  page.querySelector('meta[name="build-deployment"]')?.getAttribute('content') || null;
async function revisionServed(): Promise<string | null> {
  const answer = await fetch(location.pathname, { cache: 'no-store' });
  if (!answer.ok || answer.redirected) return null;
  return revisionOf(new DOMParser().parseFromString(await answer.text(), 'text/html'));
}
/** The address brings the view back, so a reload costs a blink. */
async function reloadIfOld(shown: string): Promise<void> {
  const served = await revisionServed();
  const last = Number(sessionStorage.getItem(RELOADED) ?? 0);
  if (!served || served === shown || Date.now() - last < AGAIN_MS) return;
  sessionStorage.setItem(RELOADED, String(Date.now()));
  location.reload();
}
export function reloadOnDeploy(): void {
  const shown = revisionOf(document);
  let isAsking = false;
  addEventListener('vite:preloadError', () => {
    if (!shown || isAsking) return;
    isAsking = true;
    reloadIfOld(shown)
      .catch(() => {
        /* no signal: the part is asked for again with the next tap */
      })
      .finally(() => {
        isAsking = false;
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
/** The first copy of the app is more than a megabyte: only for an app on the home screen, a phone that keeps forecasts, or on Wi-Fi. */
const mayDownload = (): boolean =>
  keepsPacks() || !matchMedia('(display-mode: browser)').matches || (isOnWifi() && !isSparse());
/** The site can call all workers back. */
async function isCalledBack(): Promise<boolean> {
  try {
    const answer = await fetch('/sw-off.json', { cache: 'no-store' });
    return ((await answer.json()) as { readonly off?: unknown }).off === true;
  } catch {
    return false;
  }
}
/** Only the app in front has a worker: it answers at the address the other one does not have. */
export async function keepWorker(): Promise<void> {
  if (!import.meta.env.PROD || location.pathname !== '/' || !('serviceWorker' in navigator)) return;
  const { serviceWorker } = navigator;
  const isFirst = !serviceWorker.controller;
  if ((await isCalledBack()) || (isFirst && !mayDownload())) return;
  const registration = await serviceWorker.register('/sw.js');
  let isRuled = !isFirst;
  let isReplaced = false;
  const handOver = (): void => {
    if (document.hidden) registration.waiting?.postMessage('skip-waiting');
  };
  /* the first worker takes over quietly; one that replaces another brings a new version with it */
  serviceWorker.addEventListener('controllerchange', () => {
    isReplaced = isRuled;
    isRuled = true;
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
