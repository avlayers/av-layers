/** After a deploy an open tab may request files that no longer exist. It then reloads. */
import { reloadIfServed } from './reload.ts';

const revisionOf = (page: ParentNode): string | null =>
  page.querySelector('meta[name="build-deployment"]')?.getAttribute('content') || null;
export function reloadOnDeploy(): void {
  const shown = revisionOf(document);
  if (!shown) return;
  /* a deploy without v2 redirects to v1, which has a revision as well */
  const isNew = (page: Document): boolean => ![null, shown].includes(revisionOf(page));
  addEventListener('vite:preloadError', () => void reloadIfServed({ isWanted: isNew }));
}
