/// <reference lib="webworker" />
// The app's service worker: it serves the precached shell and the forecast builds packs hold (docs/decisions/0006-service-worker.md).
import { setCacheNameDetails } from 'workbox-core';
import { getCacheKeyForURL, matchPrecache, precache } from 'workbox-precaching';
import { SHELL_CACHE_PARTS } from '../features/packs/pack-flag';
import { clearPackStore, openPackStore, PACK_DATABASE, type PackStore } from '../features/packs/pack-store';
import { PACK_CHANNEL } from '../platform/discovery';
import { createHeldResponder } from './held';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string | null }> };

const SHELL = '/index.html', SHELL_WAIT_MS = 2_500, KILL_DELAY_MS = 2_000;
setCacheNameDetails(SHELL_CACHE_PARTS);
precache(self.__WB_MANIFEST);

const API_ORIGIN = new URL(import.meta.env.AV_API_BASE ?? 'http://localhost:8787').origin;
let store: Promise<PackStore> | undefined;
const held = createHeldResponder({ store: () => store ??= openPackStore(() => { store = undefined; }).catch(error => { store = undefined; throw error; }), caches, fetch: (input, init) => fetch(input, init) });
new BroadcastChannel(PACK_CHANNEL).onmessage = () => held.refresh();

self.addEventListener('activate', event => {
  // Claiming lets the page that installed the worker download packs without a reload.
  event.waitUntil(Promise.all([self.clients.claim(), self.registration.navigationPreload?.enable()]));
});

// The page asks a waiting worker to take over while it is hidden (worker-control.ts), then reloads into the new shell.
// Only once no other window is in front: the old shell's lazy files go with the old worker.
self.addEventListener('message', event => {
  if (event.data !== 'skip-waiting') return;
  const sender = (event.source as Client | null)?.id;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(windows => windows.every(client => client.id === sender || client.visibilityState === 'hidden') ? self.skipWaiting() : undefined));
});

/** Set once `/sw-off.json` switched the worker off: it answers nothing from then on. */
let off = false;

/**
 * Switches this worker off when `/sw-off.json` says `{"off": true}`: it stops answering requests,
 * deletes its caches and packs, and unregisters. Runs on every page load, whatever the page's own scripts do.
 */
async function killSwitch(): Promise<void> {
  try {
    const body = await (await fetch('/sw-off.json', { cache: 'no-store' })).json() as { off?: unknown };
    if (body.off !== true) return;
    off = true;
    // Emptied rather than only deleted: a page that holds the database open blocks its deletion. A database that will not open still leaves the caches and the registration to go.
    try {
      const db = await (store ??= openPackStore(() => { store = undefined; }));
      await clearPackStore(db);
      await held.refresh();
      db.close(); store = undefined;
      indexedDB.deleteDatabase(PACK_DATABASE);
    } catch { /* the caches still go */ }
    for (const name of await caches.keys()) if (name.startsWith('av-')) await caches.delete(name);
    // Not awaited: the browser runs it after the update check it holds back while this event is open.
    void self.registration.unregister();
  } catch { /* unreachable or not JSON: the worker stays */ }
}

/** The page from the network, so a deploy shows on the next load; the precached shell on a network failure, a 5xx or after `SHELL_WAIT_MS`. */
async function shell(event: FetchEvent): Promise<Response> {
  const network = (async () => (await event.preloadResponse as Response | undefined) ?? fetch(event.request))();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([network, new Promise<null>(resolve => { timer = setTimeout(resolve, SHELL_WAIT_MS, null); })]);
    // Redirects (opaque to the worker) and client errors are the server's answer.
    if (response && (response.type === 'opaqueredirect' || response.status < 500)) return response;
  } catch { /* offline or unreachable */ }
  finally { clearTimeout(timer); }
  return (await matchPrecache(SHELL).catch(() => undefined)) ?? network;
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
  if (url.origin !== self.location.origin || url.pathname.startsWith('/sites/') || url.pathname.startsWith('/airspace/')) {
    if (request.mode !== 'navigate' && held.holdsAsset(request.url)) event.respondWith(held.asset(request));
    return;
  }
  if (request.mode === 'navigate') {
    if (url.pathname !== '/' && url.pathname !== SHELL) return;
    const page = shell(event);
    event.respondWith(page);
    // After the page has committed: unregistering while its navigation is in flight leaves the registration in place.
    event.waitUntil(page.then(() => new Promise(resolve => setTimeout(resolve, KILL_DELAY_MS)), () => {}).then(killSwitch));
  } else if (getCacheKeyForURL(url.pathname)) {
    event.respondWith(matchPrecache(url.pathname).catch(() => undefined).then(hit => hit ?? fetch(request)));
  }
});
