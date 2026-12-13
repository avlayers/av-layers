const RELOADED_KEY = 'av.reloaded', RELOAD_GAP_MS = 60_000;
const revision = (doc: ParentNode): string | null => doc.querySelector('meta[name="build-deployment"]')?.getAttribute('content') || null;

/**
 * A tab open across a deploy asks for chunks the new deploy no longer serves. The feature fails as it would on a lost
 * signal; once the served page carries another deployment mark (a deploy, not the signal, and not a captive portal's
 * page), one reload fetches the current chunks and the URL brings the view back. A second deploy reload waits out
 * RELOAD_GAP_MS, so a stale cache cannot loop. While `busy` (a pack download running in the page), the feature's own retry stays.
 */
export function reloadOnDeploy(signal: AbortSignal, busy: () => boolean): void {
  const shown = revision(document);
  if (!shown) return;
  let checking: Promise<void> | null = null;
  addEventListener('vite:preloadError', () => {
    checking ??= fetch('/', { cache: 'no-store' }).then(response => response.ok && !response.redirected ? response.text() : '').then(html => {
      const served = html && revision(new DOMParser().parseFromString(html, 'text/html'));
      if (!served || served === shown || busy()) return;
      if (Date.now() - Number(sessionStorage.getItem(RELOADED_KEY) ?? 0) < RELOAD_GAP_MS) return;
      sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
      location.reload();
    }).catch(() => { /* no signal, or blocked storage: the feature's own retry stays */ }).finally(() => { checking = null; });
  }, { signal });
}
