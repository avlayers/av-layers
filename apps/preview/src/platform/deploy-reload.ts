const RELOADED_KEY = 'av.reloaded', RELOAD_GAP_MS = 60_000;
const revision = (doc: ParentNode): string | null => doc.querySelector('meta[name="build-deployment"]')?.getAttribute('content') || null;
const recentlyReloaded = (): boolean => {
  const age = Date.now() - Number(sessionStorage.getItem(RELOADED_KEY) ?? 0);
  return age >= 0 && age < RELOAD_GAP_MS;
};

/**
 * Recovers when a lazy chunk fails across a deploy or a dropped request (browsers up to Chromium 153 and Firefox 139
 * keep a rejected `import()` for the life of the document). Once the served page carries a deployment mark (our app,
 * not a captive portal), writes the URL and reloads once; a second reload waits out `RELOAD_GAP_MS`, and offline or
 * `busy()` (a pack download) defers the reload until the next retry, `online`, or visible `visibilitychange`.
 */
export function reloadOnDeploy(signal: AbortSignal, busy: () => boolean, beforeReload?: () => void): void {
  if (!revision(document)) return;
  let failed = false, checking: Promise<void> | null = null;
  const check = () => {
    if (checking || signal.aborted || navigator.onLine === false || busy()) return;
    try { if (recentlyReloaded()) return; } catch { return; }
    checking = fetch('/', { cache: 'no-store', signal })
      .then(response => response.ok && !response.redirected ? response.text() : '')
      .then(html => {
        const served = html && revision(new DOMParser().parseFromString(html, 'text/html'));
        if (!served || signal.aborted || navigator.onLine === false || busy() || recentlyReloaded()) return;
        sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
        try { beforeReload?.(); } catch { /* best-effort URL write */ }
        location.reload();
      })
      .catch(() => { /* no signal, or blocked storage: the feature's own retry stays */ })
      .finally(() => { checking = null; });
  };
  addEventListener('vite:preloadError', () => { failed = true; check(); }, { signal });
  addEventListener('online', () => { if (failed) check(); }, { signal });
  document.addEventListener('visibilitychange', () => { if (failed && document.visibilityState === 'visible') check(); }, { signal });
}
