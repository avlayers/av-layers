/**
 * Keeps an open app on the newest version. A tab that lived through a deploy asks for files the site no longer has: it loads itself again, once. The
 * service worker (docs/decisions/0006-service-worker.md) serves the app without a signal, and hands over to its successor while nobody looks.
 */
const RELOADED = 'wm.reloaded';
const AGAIN_MS = 60_000;
const revision = (page: ParentNode): string | null =>
  page.querySelector('meta[name="build-deployment"]')?.getAttribute('content') || null;

/** The address brings the view back, so a reload costs a blink. A second one waits a minute: a stale cache must not loop. */
export function reloadOnDeploy(): void {
  const shown = revision(document);
  let asking = false;
  addEventListener('vite:preloadError', () => {
    if (!shown || asking) return;
    asking = true;
    void fetch(location.pathname, { cache: 'no-store' })
      .then(answer => (answer.ok && !answer.redirected ? answer.text() : ''))
      .then(html => {
        const served = html && revision(new DOMParser().parseFromString(html, 'text/html'));
        if (!served || served === shown || Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0) < AGAIN_MS)
          return;
        sessionStorage.setItem(RELOADED, String(Date.now()));
        location.reload();
      })
      .catch(() => {
        /* no signal: the part is asked for again with the next tap */
      })
      .finally(() => {
        asking = false;
      });
  });
}

interface Link {
  readonly type?: string;
  readonly saveData?: boolean;
  readonly effectiveType?: string;
}
/** The first copy of the app is more than a megabyte: only for an app on the home screen, a phone that keeps forecasts, or on Wi-Fi. */
function mayDownload(): boolean {
  const { type, saveData, effectiveType = '' } = (navigator as Navigator & { connection?: Link }).connection ?? {};
  let keeps = false;
  try {
    keeps = localStorage.getItem('av.packs') === '1';
  } catch {
    /* blocked */
  }
  return (
    keeps ||
    !matchMedia('(display-mode: browser)').matches ||
    (type === 'wifi' && !saveData && !effectiveType.includes('2g'))
  );
}
/** Only the app in front has a worker: it answers at the address the other one does not have. */
export async function keepWorker(): Promise<void> {
  if (!import.meta.env.PROD || location.pathname !== '/' || !('serviceWorker' in navigator)) return;
  const { serviceWorker } = navigator;
  const off = await fetch('/sw-off.json', { cache: 'no-store' })
    .then(answer => answer.json() as Promise<{ readonly off?: unknown }>)
    .then(
      ({ off }) => off === true,
      () => false
    );
  if (off || (!serviceWorker.controller && !mayDownload())) return;
  const registration = await serviceWorker.register('/sw.js');
  let ruled = !!serviceWorker.controller;
  let replaced = false;
  const handOver = (): void => {
    if (document.hidden) registration.waiting?.postMessage('skip-waiting');
  };
  serviceWorker.addEventListener('controllerchange', () => {
    replaced = ruled;
    ruled = true;
  });
  registration.addEventListener('updatefound', () =>
    registration.installing?.addEventListener('statechange', handOver)
  );
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) handOver();
    else if (replaced) location.reload();
    else void registration.update().catch(() => {});
  });
  handOver();
}
