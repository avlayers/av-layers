/**
 * Wraps a lazy dynamic `import()` so failed stylesheets retry by `scope` (Vite marks every dep seen on first try and
 * only throws the first rejected CSS URL), concurrent scopes capture only their own stylesheets without cross-poisoning,
 * declared `sharedScopes` wait & retry shared CSS (e.g. `windgram-chart.css`) before caching a module, and dead links
 * heal non-blockingly once connectivity returns.
 */
const failedLinks = new WeakSet<HTMLLinkElement>();
const loadedLinks = new WeakSet<HTMLLinkElement>();
const clonedLinks = new WeakSet<HTMLLinkElement>();
const claimedLinks = new WeakSet<HTMLLinkElement>();
const failedByScope = new Map<string, Set<HTMLLinkElement>>();
const pendingByScope = new Map<string, Map<HTMLLinkElement, Promise<void>>>();
const inFlightByScope = new Map<string, Promise<unknown>>();
const retryingLinks = new WeakMap<HTMLLinkElement, Promise<HTMLLinkElement | null>>();
let listening = false;

const VITE_CSS_ERROR = /Unable to preload CSS for (\S+)/;

function ensureListener(): void {
  if (
    listening
    || typeof document === 'undefined'
    || typeof document.addEventListener !== 'function'
    || typeof document.head?.querySelectorAll !== 'function'
    || typeof HTMLLinkElement !== 'function'
  ) return;
  listening = true;
  document.addEventListener('error', event => {
    const el = event.target;
    if (el instanceof HTMLLinkElement && el.rel === 'stylesheet') failedLinks.add(el);
  }, true);
  document.addEventListener('load', event => {
    const el = event.target;
    if (el instanceof HTMLLinkElement && el.rel === 'stylesheet') loadedLinks.add(el);
  }, true);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', () => healAllFailed());
  }
}

const headStylesheets = (): HTMLLinkElement[] =>
  typeof document === 'undefined' || typeof document.head?.querySelectorAll !== 'function'
    ? []
    : [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];

function addFailed(scope: string, link: HTMLLinkElement): void {
  let set = failedByScope.get(scope);
  if (!set) {
    set = new Set();
    failedByScope.set(scope, set);
  }
  set.add(link);
}

function trackPending(scope: string, link: HTMLLinkElement): void {
  let pending = pendingByScope.get(scope);
  if (!pending) {
    pending = new Map();
    pendingByScope.set(scope, pending);
  }
  if (pending.has(link)) return;
  const done = new Promise<void>(resolve => {
    const finish = (errored: boolean) => {
      pending!.delete(link);
      if (errored && link.isConnected && !link.sheet) addFailed(scope, link);
      resolve();
    };
    link.addEventListener('load', () => finish(false), { once: true });
    link.addEventListener('error', () => finish(true), { once: true });
  });
  pending.set(link, done);
}

function replaceAcrossScopes(link: HTMLLinkElement, replacement: HTMLLinkElement | null): void {
  for (const set of failedByScope.values()) {
    if (!set.has(link)) continue;
    set.delete(link);
    if (replacement) set.add(replacement);
  }
}

function retryLink(link: HTMLLinkElement): Promise<HTMLLinkElement | null> {
  const active = retryingLinks.get(link);
  if (active) return active;
  if (!link.isConnected || link.sheet) return Promise.resolve(null);
  const promise = new Promise<HTMLLinkElement | null>(resolve => {
    const fresh = link.cloneNode() as HTMLLinkElement;
    clonedLinks.add(fresh);
    claimedLinks.add(fresh);
    fresh.addEventListener('load', () => resolve(null), { once: true });
    fresh.addEventListener('error', () => { failedLinks.add(fresh); resolve(fresh); }, { once: true });
    link.after(fresh);
    link.remove();
  });
  retryingLinks.set(link, promise);
  return promise;
}

function recordErrorLinks(
  scope: string,
  before: ReadonlySet<HTMLLinkElement>,
  owned: ReadonlySet<HTMLLinkElement>,
  err: unknown
): void {
  const url = err instanceof Error ? VITE_CSS_ERROR.exec(err.message)?.[1] : undefined;
  const matchesUrl = (link: HTMLLinkElement) => Boolean(url && (link.getAttribute('href') === url || link.href.endsWith(url)));
  for (const link of owned) {
    if (!link.isConnected || link.sheet) continue;
    // A link that already fired load with sheet === null (e.g. captive portal / bad MIME) will never fire again.
    if (failedLinks.has(link) || loadedLinks.has(link) || matchesUrl(link)) addFailed(scope, link);
    else trackPending(scope, link);
  }
  for (const link of headStylesheets()) {
    if (!link.isConnected || link.sheet || owned.has(link) || clonedLinks.has(link) || claimedLinks.has(link)) continue;
    if (matchesUrl(link)) {
      claimedLinks.add(link);
      addFailed(scope, link);
      continue;
    }
    // Async mock/deferred loaders append unclaimed errored links after returning; never claim another scope's pending links.
    if (!before.has(link) && failedLinks.has(link)) {
      claimedLinks.add(link);
      addFailed(scope, link);
    }
  }
}

/** Non-blocking recovery of dead stylesheets when connectivity returns (`online` event). */
function healAllFailed(): void {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const links = new Set<HTMLLinkElement>();
  for (const set of failedByScope.values()) {
    for (const link of set) links.add(link);
  }
  for (const link of links) {
    void retryLink(link).then(replacement => replaceAcrossScopes(link, replacement));
  }
}

export async function importWithStyles<T>(
  importer: () => Promise<T>,
  scope = 'default',
  sharedScopes?: readonly string[]
): Promise<T> {
  ensureListener();
  const waitScopes = sharedScopes?.length ? [scope, ...sharedScopes] : [scope];
  // Wait before registering inFlightByScope so mutually dependent sharedScopes cannot deadlock.
  for (;;) {
    const busy = waitScopes.map(s => inFlightByScope.get(s)).filter((p): p is Promise<unknown> => Boolean(p));
    if (!busy.length) break;
    await Promise.all(busy.map(p => p.catch(() => {})));
  }
  const run = (async (): Promise<T> => {
    for (const dep of waitScopes) {
      const pending = pendingByScope.get(dep);
      if (pending?.size) await Promise.all([...pending.values()]);
    }
    const staleOrigins = new Map<HTMLLinkElement, string[]>();
    for (const dep of waitScopes) {
      const stale = failedByScope.get(dep);
      if (!stale?.size) continue;
      for (const link of stale) {
        const origins = staleOrigins.get(link);
        if (origins) origins.push(dep);
        else staleOrigins.set(link, [dep]);
      }
      stale.clear();
    }
    if (staleOrigins.size) {
      const results = await Promise.all([...staleOrigins].map(([link, origins]) =>
        retryLink(link).then(replacement => ({ link, origins, replacement }))
      ));
      let stillFailed = false;
      for (const { link, origins, replacement } of results) {
        replaceAcrossScopes(link, replacement);
        if (replacement) {
          for (const origin of origins) addFailed(origin, replacement);
          stillFailed = true;
        }
      }
      if (stillFailed) throw new Error('stylesheet');
    }
    const before = new Set(headStylesheets());
    const promise = importer();
    // Vite's __vitePreload appends this chunk's stylesheet links synchronously before returning the promise.
    const owned = new Set(headStylesheets().filter(link => !before.has(link) && !clonedLinks.has(link) && !claimedLinks.has(link)));
    for (const link of owned) claimedLinks.add(link);
    try {
      return await promise;
    } catch (err) {
      recordErrorLinks(scope, before, owned, err);
      throw err;
    }
  })();
  inFlightByScope.set(scope, run);
  try {
    return await run;
  } finally {
    if (inFlightByScope.get(scope) === run) inFlightByScope.delete(scope);
  }
}
