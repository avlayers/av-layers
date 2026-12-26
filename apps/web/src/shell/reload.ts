/** Reloads the page. The forecast is only in memory, so the page stays on the screen as long as the site does not answer. */
import { MINUTE_MS } from '@av/sky/math';

const RELOADED = 'wm.reloaded';
/** Least time between two reloads, so that an outdated cache or a weak connection cannot cause a loop, ms. */
const AGAIN_MS = MINUTE_MS;
/** Longest wait for the site, ms. */
const PATIENCE_MS = 10_000;

function wasReloaded(): boolean {
  const age = Date.now() - Number(sessionStorage.getItem(RELOADED) ?? 0);
  return age >= 0 && age < AGAIN_MS;
}
/** The page as the site serves it now. */
async function servedPage(patience: number): Promise<Document> {
  const response = await fetch(location.pathname, { cache: 'no-store', signal: AbortSignal.timeout(patience) });
  if (!response.ok) throw new Error(String(response.status));
  return new DOMParser().parseFromString(await response.text(), 'text/html');
}
interface Reload {
  readonly patience?: number;
  readonly isWanted?: (page: Document) => boolean;
}
let isAsking = false;
export async function reloadIfServed({ patience = PATIENCE_MS, isWanted = () => true }: Reload = {}): Promise<void> {
  if (isAsking) return;
  isAsking = true;
  try {
    if (wasReloaded() || !isWanted(await servedPage(patience))) return;
    sessionStorage.setItem(RELOADED, String(Date.now()));
    location.reload();
  } catch {
    /* no connection, or no storage to prevent a loop */
  } finally {
    isAsking = false;
  }
}
