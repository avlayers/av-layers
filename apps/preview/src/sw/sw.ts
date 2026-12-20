/// <reference lib="webworker" />
// The app's service worker: it serves the precached shell and the forecast builds packs hold (docs/decisions/0006-service-worker.md).
import { setCacheNameDetails } from 'workbox-core';
import { getCacheKeyForURL, matchPrecache, precache } from 'workbox-precaching';
import { SHELL_CACHE_PARTS } from '../features/packs/pack-flag';
import { clearPackStore, openPackStore, PACK_DATABASE, type PackStore } from '../features/packs/pack-store';
import { PACK_CHANNEL } from '../platform/discovery';
import { createHeldResponder } from './held';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<{ url: string; revision: string }>; __WB_ASSETS: string[] };

const SHELL = '/index.html', LAUNCH_SHELL = '/launches.html', KILL_DELAY_MS = 2_000, LAUNCH_WAIT_MS = 3_000;
setCacheNameDetails(SHELL_CACHE_PARTS);
precache([...self.__WB_MANIFEST, ...self.__WB_ASSETS.map(url => ({ url, revision: null }))]);

const API_ORIGIN = new URL(import.meta.env.AV_API_BASE ?? 'http://localhost:8787').origin;
let store: Promise<PackStore> | undefined;
const open = () => store ??= openPackStore(() => { store = undefined; }).catch(error => { store = undefined; throw error; });
const held = createHeldResponder({ store: open, caches, fetch: (input, init) => fetch(input, init) });
new BroadcastChannel(PACK_CHANNEL).onmessage = () => held.refresh();

self.addEventListener('activate', event => {
  // Claiming lets the page that installed the worker download packs without a reload.
  event.waitUntil(Promise.all([self.clients.claim(), self.registration.navigationPreload?.disable().catch(() => {})]));
});

// A pack holder's or the installed app's page asks a waiting worker to take over at startup or while hidden (worker-control.ts), then reloads into the new shell.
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
      const db = await open();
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

/**
 * The precached shell matched to this worker's hashed assets, falling back to the network only on a precache miss.
 * New deploys install a new worker in the background and activate via `worker-control.ts`, never overwriting this
 * worker's precached page in place.
 */
async function shell(request: Request): Promise<Response> {
  return (await matchPrecache(SHELL).catch(() => undefined)) ?? fetch(request);
}

/**
 * Network-first launch directory and detail HTML so live previews and real 404s pass through, falling back to
 * the precached launch shell when the fetch fails, returns 5xx, or stalls past `LAUNCH_WAIT_MS`.
 */
async function launchPage(request: Request): Promise<Response> {
  const network = fetch(request);
  void network.catch(() => {});
  const cached = await matchPrecache(LAUNCH_SHELL).catch(() => undefined);
  if (!cached) return network;
  return new Promise<Response>(resolve => {
    let done = false;
    const finish = (response: Response) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(response);
    };
    const timer = setTimeout(() => finish(cached), LAUNCH_WAIT_MS);
    network.then(response => {
      if (done || response.status >= 500) {
        void response.body?.cancel().catch(() => {});
        finish(cached);
      } else {
        finish(response);
      }
    }, () => finish(cached));
  });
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
    if (request.mode !== 'navigate' && held.holdsAsset(request.url)) event.respondWith(held.asset(request));
    return;
  }
  if (request.mode === 'navigate') {
    const wait = () => new Promise(resolve => setTimeout(resolve, KILL_DELAY_MS)).then(killSwitch);
    const launch = /^\/launches\/(?:[\da-z-]+|(?:@|%40)-?\d+(?:\.\d+)?(?:,|%2c)-?\d+(?:\.\d+)?)\/?$/i.test(url.pathname) || /^\/launches\/?$/.test(url.pathname);
    if (!launch && url.pathname !== '/' && url.pathname !== SHELL) {
      event.waitUntil(wait());
      return;
    }
    const page = launch ? launchPage(request) : shell(request);
    event.respondWith(page);
    // After the page has committed: unregistering while its navigation is in flight leaves the registration in place.
    event.waitUntil(page.then(wait, wait));
  } else if (getCacheKeyForURL(url.pathname)) {
    event.respondWith(matchPrecache(url.pathname).catch(() => undefined).then(hit => hit ?? fetch(request)));
  }
});
