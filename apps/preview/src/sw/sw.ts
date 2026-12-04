/// <reference lib="webworker" />
// The app's service worker: the precached shell now; held forecast builds join it (docs/decisions/0006).
import { setCacheNameDetails } from 'workbox-core';
import { getCacheKeyForURL, matchPrecache, precache } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<string | { url: string; revision: string | null }> };

const SHELL = '/index.html', SHELL_WAIT_MS = 2_500;

setCacheNameDetails({ prefix: 'av', precache: 'shell', suffix: 'v1' });
precache(self.__WB_MANIFEST);

self.addEventListener('activate', event => {
  // A worker activates with no open page except on first install, where claiming lets that page download packs.
  event.waitUntil(Promise.all([self.clients.claim(), self.registration.navigationPreload?.enable()]));
});

/** The page from the network, so a deploy shows on the next load; the precached shell after `SHELL_WAIT_MS`, on failure or offline. */
async function shell(event: FetchEvent): Promise<Response> {
  const cached = async () => (await matchPrecache(SHELL)) ?? Response.error();
  if (!self.navigator.onLine) return cached();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const network = (async () => (await event.preloadResponse as Response | undefined) ?? fetch(event.request))();
  try {
    const response = await Promise.race([network, new Promise<null>(resolve => { timer = setTimeout(resolve, SHELL_WAIT_MS, null); })]);
    if (response?.ok) return response;
  } catch { /* offline or unreachable: the precached shell answers */ }
  finally { clearTimeout(timer); }
  network.catch(() => {});
  return cached();
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (url.pathname === '/' || url.pathname === SHELL) event.respondWith(shell(event));
    return;
  }
  if (getCacheKeyForURL(url.pathname)) event.respondWith(matchPrecache(url.pathname).then(hit => hit ?? fetch(request)));
});
