/** After a deploy an open tab may request files that no longer exist. It then reloads once. */
import { MINUTE_MS } from '@av/sky/math';

const RELOADED = 'wm.reloaded';
/** Least time between two reloads, so an outdated cache cannot cause a loop, ms. */
const AGAIN_MS = MINUTE_MS;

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
