/// <reference lib="webworker" />
// The app's service worker: it serves the precached shell and the forecast builds packs hold (docs/decisions/0006-service-worker.md).
import { SHELL_CACHE } from '@av/versions';
import { clearPackStore, openPackStore, PACK_DATABASE, type PackStore } from '@av/packs/store';
import { PACK_CHANNEL } from '@av/packs/reply';
import { createHeldResponder, decodedResponse, readText } from '@av/packs/worker';

declare const self: ServiceWorkerGlobalScope & {
  __SHELL_PAGES: Array<{ url: string; revision: string }>;
  __SHELL_ASSETS: string;
  /** The 3D view's files, by name in `/assets/`. */
  __ON_OPEN: string;
  __ON_OPEN_AHEAD: string;
  __V2_REV?: string;
};

const SHELL = '/index.html', LAUNCH_SHELL = '/launches.html', V2_SHELL = '/v2/index.html', V2_MANIFEST = '/v2/manifest.webmanifest';
const V2_LIST = '/v2/precache.json';
const V2_PREFIX = 'av-v2-', V2_REV = self.__V2_REV ?? '', V2_CACHE = V2_REV ? V2_PREFIX + V2_REV : '';
const NO_STORE: RequestInit = { cache: 'no-store' };
const KILL_DELAY_MS = 2_000, LAUNCH_WAIT_MS = 3_000, MAX_LAUNCH_BYTES = 64 * 1024;

const API_ORIGIN = new URL(import.meta.env.AV_API_BASE ?? 'http://localhost:8787').origin;
let store: Promise<PackStore> | undefined;
const open = () => store ??= openPackStore(() => { store = undefined; }).catch(error => { store = undefined; throw error; });
const channel = new BroadcastChannel(PACK_CHANNEL);
const held = createHeldResponder({ store: open, caches, channel, fetch });
// Only a change in how many packs the device holds can change what `holdOnOpen` stores.
channel.onmessage = () => {
  void held.refresh();
  void open().then(db => db.count('packs')).then(count => { if (count !== packs) void holdOnOpen(); }, () => {});
};

const assetsIn = (files?: string) => (files ?? '').split(' ').filter(Boolean).map(file => `/assets/${file}`);
/** Files the first opening of a 3D view stores; `ahead` are the front app's, stored with a pack. */
const onOpen = new Set(assetsIn(self.__ON_OPEN)), ahead = assetsIn(self.__ON_OPEN_AHEAD);
async function storeOnOpen(request: RequestInfo): Promise<Response> {
  const response = await fetch(request);
  if (response.status === 200 && !off) await (await caches.open(SHELL_CACHE)).put(request, response.clone()).catch(() => {});
  return response;
}
const matchOnOpen = (path: string) => caches.match(path, { cacheName: SHELL_CACHE }).catch(() => undefined);
let holding: Promise<void> | undefined, packs = 0;
/**
 * Stores the 3D view's files while the device holds a pack, so it opens offline. Install never waits on it, so a
 * release is ready without them. A hidden takeover does (activation drops the old ones), and so do a page load and
 * a pack message that changes the count of packs `packs` last stored for.
 */
const holdOnOpen = (): Promise<void> => holding ??= (async () => {
  const count = off || !ahead.length ? 0 : await (await open()).count('packs');
  for (const path of count ? ahead : []) if (!await matchOnOpen(path) && (await storeOnOpen(path)).status !== 200) return;
  packs = count;
})().catch(() => {}).finally(() => { holding = undefined; });

const allWindows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });
const dropCaches = (match: (name: string) => boolean) =>
  caches.keys().then(names => Promise.all(names.map(name => match(name) && caches.delete(name))));
const isV2Nav = (p: string) => p === '/v2' || p === '/v2/' || p === V2_SHELL;
const isV2Url = (u: string) => u === V2_SHELL || u === V2_MANIFEST || shellKeys.has(u) || (u.startsWith('/assets/') && !u.includes('..'));
const matchV2 = (path: string) => caches.match(path, { cacheName: V2_CACHE }).catch(() => undefined);

// Keep Workbox 7's revision keys so updates and rollbacks share the installed files.
const shellKeys = new Map<string, string>();
for (const { url, revision } of self.__SHELL_PAGES) shellKeys.set(url, `${url}?__WB_REVISION__=${revision}`);
for (const file of self.__SHELL_ASSETS.split(' ')) {
  if (!file) continue;
  const path = file.startsWith('/') ? file : `/assets/${file}`;
  shellKeys.set(path, path);
}

function shellResponse(path: string, response: Response): Response {
  if (response.status !== 200) throw new Error(`Cannot cache ${path}: ${response.status}`);
  if (!response.redirected) return response;
  const { origin, pathname } = new URL(response.url);
  const canonical = pathname === path || (path === SHELL && pathname === '/')
    || (path === LAUNCH_SHELL && (pathname === '/launches' || pathname === '/launches/'))
    || (path === V2_SHELL && isV2Nav(pathname));
  if (origin !== self.location.origin || !canonical) throw new Error(`Unexpected redirect for ${path}`);
  // A navigation cannot use a cached response with the redirected flag.
  return new Response(response.body, response);
}

/** Fill only missing keys, one body at a time. A failed install leaves the active worker's files intact. */
async function installShell(): Promise<void> {
  const cache = await caches.open(SHELL_CACHE);
  for (const [path, key] of shellKeys) {
    if (await cache.match(key)) continue;
    const response = await fetch(path, { cache: path === key ? 'default' : 'reload', mode: 'same-origin' });
    await cache.put(key, shellResponse(path, response));
  }
}

/** Old pages and lazy chunks stay available until their worker hands over. */
async function pruneShell(): Promise<void> {
  const cache = await caches.open(SHELL_CACHE);
  const keep = new Set([...shellKeys.values(), ...onOpen].map(key => new URL(key, self.location.origin).href));
  for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request);
}

function matchShell(path: string): Promise<Response | undefined> {
  const key = shellKeys.get(path);
  return key ? caches.match(key, { cacheName: SHELL_CACHE }).catch(() => undefined) : Promise.resolve(undefined);
}

async function v2Files(response?: Response): Promise<string[]> {
  if (response?.status !== 200) throw 0;
  const body = await response.json() as { revision?: unknown; urls?: unknown };
  if (body.revision !== V2_REV || !Array.isArray(body.urls) || !body.urls.includes(V2_SHELL) || !body.urls.includes(V2_MANIFEST)
    || !body.urls.every((u): u is string => typeof u === 'string' && isV2Url(u))) throw 0;
  return body.urls;
}

let v2Sync: Promise<void> | undefined, v2Abort: AbortController | undefined;
function syncV2(strict = false): Promise<void> {
  return v2Sync ??= (async () => {
    const abort = v2Abort = new AbortController();
    const { signal } = abort;
    let fresh = false;
    try {
      const page = await matchV2(V2_SHELL);
      const manifest = page && await matchV2(V2_MANIFEST);
      if (off || (manifest && await v2Files(await matchV2(V2_LIST)).catch(() => false))) return;
      const urls = await v2Files(await fetch(V2_LIST, { ...NO_STORE, signal }));
      const cache = await caches.open(V2_CACHE);
      // A previous worker could have stored the same revision before we kept the list.
      fresh = !page;
      await cache.put(V2_LIST, Response.json({ revision: V2_REV, urls }));
      const put = async (url: string) => {
        const r = await fetch(url, url[1] === 'a' ? { signal } : { ...NO_STORE, signal });
        if (off) throw 0;
        await cache.put(url, shellResponse(url, r));
      };
      if (page) {
        if (!manifest) await put(V2_MANIFEST);
        return;
      }
      const rest = urls.filter(u => u !== V2_SHELL && !shellKeys.has(u));
      const settled = await Promise.allSettled(rest.map(u => put(u).catch(err => { abort.abort(); throw err; })));
      if (off || settled.some(result => result.status === 'rejected')) throw 0;
      await put(V2_SHELL);
      if (off) throw 0;
    } catch (error) {
      abort.abort();
      if (fresh) await caches.delete(V2_CACHE).catch(() => {});
      if (strict) throw error;
    } finally {
      if (v2Abort === abort) v2Abort = undefined;
      v2Sync = undefined;
    }
  })();
}

/** buildWorker uses the first eight SHA-256 bytes for files whose URL stays the same across deploys. */
async function matchesRevision(key: string, response: Response): Promise<boolean> {
  const digest = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
  const revision = Array.from(new Uint8Array(digest, 0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
  return key.endsWith('=' + revision);
}

/** Read keys only, including shared files kept with the front app. A download repairs missing files. */
async function v2Ready(download: boolean): Promise<boolean> {
  if (off || (!V2_CACHE && !shellKeys.has(V2_SHELL))) return false;
  if (V2_CACHE) await (download ? syncV2() : v2Sync);
  const files = V2_CACHE ? await v2Files(await matchV2(V2_LIST)) : [...shellKeys.keys()];
  const held = async (name: string) => {
    const cache = await caches.open(name);
    return { cache, keys: new Set((await cache.keys()).map(request => request.url)) };
  };
  const main = await held(SHELL_CACHE), side = V2_CACHE && await held(V2_CACHE);
  for (const path of files) {
    const key = shellKeys.get(path) ?? path;
    const store = side && !shellKeys.has(path) ? side : main;
    if (store.keys.has(new URL(key, self.location.origin).href)) continue;
    const revised = key !== path;
    if (!download || (!revised && !path.startsWith('/assets/'))) return false;
    const response = shellResponse(path, revised ? await fetch(path, NO_STORE) : await fetch(path));
    if (revised && !await matchesRevision(key, response)) return false;
    if (off) return false;
    await store.cache.put(key, response);
  }
  return !off;
}

// A rollback can still be pruning the shared shell and deleting other v2 caches when the next install starts.
function priorActivation(): Promise<void> {
  const active = self.registration.active;
  if (active?.state !== 'activating') return Promise.resolve();
  return new Promise((resolve, reject) => active.addEventListener('statechange', () =>
    active.state === 'activated' ? resolve() : reject(new Error('Previous activation abandoned')), { once: true }));
}

self.addEventListener('install', event => {
  const ready = priorActivation();
  event.waitUntil(ready.then(installShell));
  if (!V2_CACHE) return;
  event.waitUntil(ready.then(() => Promise.all([allWindows(), caches.keys()]))
    .then(([windows, names]) => (names.some(n => n.startsWith(V2_PREFIX)) || windows.some(w => w.url && isV2Nav(new URL(w.url).pathname))) ? syncV2(true) : undefined));
});

self.addEventListener('activate', event => {
  // Claiming lets the page that installed the worker download packs without a reload.
  event.waitUntil(Promise.all([
    pruneShell(),
    self.clients.claim(),
    self.registration.navigationPreload?.disable().catch(() => {}),
    dropCaches(name => name.startsWith(V2_PREFIX) && name !== V2_CACHE)
  ]));
});

// A pack holder's or the installed app's page asks a waiting worker to take over at startup or while hidden (worker-control.ts), then reloads into the new shell.
// Only once no other window is in front: the old shell's lazy files go with the old worker.
self.addEventListener('message', event => {
  if (event.data === 'v2-shell' || event.data === 'v2-save') {
    event.waitUntil(v2Ready(event.data === 'v2-save').catch(() => false).then(ready => event.ports[0]?.postMessage(ready)));
    return;
  }
  if (event.data !== 'skip-waiting') return;
  const sender = (event.source as Client | null)?.id;
  event.waitUntil(allWindows()
    // While every window is hidden the pilot sees no wait, and the old 3D files stay until this worker activates.
    .then(windows => windows.every(client => client.visibilityState === 'hidden') ? holdOnOpen() : undefined)
    .then(allWindows)
    .then(windows => windows.every(client => client.id === sender || client.visibilityState === 'hidden') ? self.skipWaiting() : event.ports[0]?.postMessage(false)));
});

/** Set once `/sw-off.json` switched the worker off: it answers nothing from then on. */
let off = false;

/**
 * Switches this worker off when `/sw-off.json` says `{"off": true}`: it stops answering requests,
 * deletes its caches and packs, and unregisters. Runs on every page load, whatever the page's own scripts do.
 */
async function killSwitch(): Promise<void> {
  // Keep the navigation alive through startup. Chromium can stall a takeover during the first asset requests.
  const committed = new Promise<void>(resolve => setTimeout(resolve, KILL_DELAY_MS));
  try {
    const body = await (await fetch('/sw-off.json', NO_STORE)).json() as { off?: unknown };
    await committed;
    if (body.off !== true) return;
    off = true;
    v2Abort?.abort();
    await v2Sync?.catch(() => {});
    // Emptied rather than only deleted: a page that holds the database open blocks its deletion. A database that will not open still leaves the caches and the registration to go.
    try {
      const db = await open();
      await clearPackStore(db);
      await held.refresh();
      db.close(); store = undefined;
      indexedDB.deleteDatabase(PACK_DATABASE);
    } catch { /* the caches still go */ }
    await dropCaches(name => name.startsWith('av-'));
    // Not awaited: the browser runs it after the update check it holds back while this event is open.
    void self.registration.unregister();
  } catch { return committed; }
}

/**
 * The precached shell matched to this worker's hashed assets, falling back to the network only on a precache miss.
 * New deploys install a new worker in the background and activate via `worker-control.ts`, never overwriting this
 * worker's precached page in place.
 */
async function shell(request: Request, path = SHELL): Promise<Response> {
  return (await matchShell(path)) ?? fetch(request);
}

/**
 * Network-first launch directory and detail HTML so live previews and real 404s pass through, falling back to
 * the precached launch shell when the fetch fails, returns 5xx, or stalls past `LAUNCH_WAIT_MS`.
 */
async function launchPage(request: Request): Promise<Response> {
  const deadline = new AbortController();
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  const network = fetch(request, { signal });
  void network.catch(() => {});
  const cached = await matchShell(LAUNCH_SHELL);
  if (!cached) return network;
  const timer = setTimeout(() => deadline.abort(), LAUNCH_WAIT_MS);
  try {
    const response = await network;
    if (response.status >= 500) {
      void response.body?.cancel().catch(() => {});
      return cached;
    }
    if (!response.ok) return response;
    // Once respondWith commits the headers, a broken stream can no longer fall back.
    const text = await readText(response, signal, MAX_LAUNCH_BYTES);
    return text.includes('</html>') ? decodedResponse(text, response) : cached;
  } catch { return cached; }
  finally { clearTimeout(timer); }
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (off || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === API_ORIGIN) {
    // The downloader reads past the stored copies with `no-store`.
    if (request.cache !== 'no-store' && held.handles(url)) event.respondWith(held.respond(request, url));
    return;
  }
  // Basemap, terrain and font hosts, and the app's own launch and airspace files: stored copies while a pack is held.
  if (url.origin !== self.location.origin || /^\/(sites|airspace)\//.test(url.pathname)) {
    if (request.mode !== 'navigate' && request.cache !== 'no-store' && held.holdsAsset(request.url)) event.respondWith(held.asset(request));
    return;
  }
  if (request.mode === 'navigate') {
    const launch = /^\/launches(?:\/(?:[\da-z-]+|(?:@|%40)-?\d+(?:\.\d+)?(?:,|%2c)-?\d+(?:\.\d+)?))?\/?$/i.test(url.pathname);
    const v2 = isV2Nav(url.pathname) && (V2_CACHE || shellKeys.has(V2_SHELL));
    const v1 = (url.pathname === '/v1' || url.pathname === '/v1/') && !shellKeys.has(V2_SHELL);
    if (!launch && !v2 && !v1 && url.pathname !== '/' && url.pathname !== SHELL) {
      event.waitUntil(killSwitch());
      return;
    }
    let sync: Promise<void> | undefined;
    const page = launch ? launchPage(request)
      : v2 ? (V2_CACHE ? matchV2(V2_SHELL).then(hit => hit ?? (sync = syncV2(), fetch(request))) : shell(request, V2_SHELL))
      : shell(request);
    event.respondWith(page);
    event.waitUntil(page.then(killSwitch, killSwitch).then(() => sync).then(holdOnOpen));
  } else if (shellKeys.has(url.pathname)) {
    event.respondWith(shell(request, url.pathname));
  } else if (onOpen.has(url.pathname)) {
    event.respondWith(matchOnOpen(url.pathname).then(hit => hit ?? storeOnOpen(url.pathname)));
  } else if (V2_CACHE && (url.pathname.startsWith('/assets/') || url.pathname === V2_MANIFEST)) {
    event.respondWith(matchV2(url.pathname + url.search).then(hit => hit ?? fetch(request)));
  }
});
