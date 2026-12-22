import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://app.test';
const LIVE_SITE = '<html><body>site</body></html><!-- injected -->';
const OLD_CHUNK = '/assets/index-OLDHASH1.js';
const NEW_CHUNK = '/assets/index-NEWHASH2.js';
const OLD_SHELL = `<!doctype html><script type="module" src="${OLD_CHUNK}"></script>`;
const NEW_SHELL = `<!doctype html><script type="module" src="${NEW_CHUNK}"></script>`;

type Listener = (event: unknown) => void;

const precacheStore = new Map<string, string>();
const precacheSpy = vi.fn();
const setCacheNameDetailsSpy = vi.fn();

vi.mock('workbox-core', () => ({
  setCacheNameDetails: setCacheNameDetailsSpy
}));

vi.mock('workbox-precaching', () => ({
  precache: precacheSpy,
  getCacheKeyForURL: (url: string) => precacheStore.has(url) ? `${url}?__WB_REVISION__=1` : undefined,
  matchPrecache: async (url: string) => {
    const body = precacheStore.get(url);
    return body === undefined ? undefined : new Response(body, { headers: { 'content-type': url.endsWith('.js') ? 'text/javascript' : 'text/html' } });
  }
}));

interface SwHarness {
  listeners: Map<string, Listener[]>;
  vote: (windows: { id: string; visibilityState: string }[]) => void;
  skipWaiting: ReturnType<typeof vi.fn>;
  fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
  claimSpy: ReturnType<typeof vi.fn>;
  disablePreloadSpy: ReturnType<typeof vi.fn>;
  unregisterSpy: ReturnType<typeof vi.fn>;
  deletedCaches: string[];
  dispatchFetch(request: Request): { response: Promise<Response> | undefined; waitUntil: Promise<unknown>[] };
  dispatchActivate(): Promise<unknown>[];
}

async function bootWorker(fetchImpl: typeof fetch, cacheNames: string[] = ['av-shell-v1', 'av-build-a', 'other-cache']): Promise<SwHarness> {
  vi.resetModules();
  const listeners = new Map<string, Listener[]>();
  const fetchSpy = vi.fn<typeof fetch>(fetchImpl);
  const claimSpy = vi.fn(async () => {});
  const disablePreloadSpy = vi.fn(async () => {});
  const unregisterSpy = vi.fn(async () => true);
  const deletedCaches: string[] = [];

  const mockCaches = {
    keys: async () => [...cacheNames],
    delete: async (name: string) => { deletedCaches.push(name); return true; },
    open: async () => ({ match: async () => undefined, keys: async () => [], put: async () => {}, delete: async () => true })
  };

  class MockBroadcastChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    close() {}
  }

  const swSelf = {
    __WB_MANIFEST: [{ url: '/index.html', revision: 'rev-old' }],
    __WB_ASSETS: OLD_CHUNK.replace(/^\/assets\//, ''),
    location: new URL(ORIGIN),
    clients: {
      claim: claimSpy,
      matchAll: vi.fn(async (): Promise<{ id: string; visibilityState: string }[]> => [])
    },
    registration: {
      navigationPreload: { disable: disablePreloadSpy },
      unregister: unregisterSpy
    },
    skipWaiting: vi.fn(async () => {}),
    addEventListener: (type: string, fn: Listener) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    }
  };

  vi.stubGlobal('self', swSelf);
  vi.stubGlobal('caches', mockCaches);
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);

  await import('./sw');

  return {
    listeners,
    vote: windows => swSelf.clients.matchAll.mockResolvedValue(windows),
    skipWaiting: swSelf.skipWaiting,
    fetchSpy,
    claimSpy,
    disablePreloadSpy,
    unregisterSpy,
    deletedCaches,
    dispatchFetch(request: Request) {
      let response: Promise<Response> | undefined;
      const waitUntil: Promise<unknown>[] = [];
      const event = {
        request,
        respondWith(promise: Promise<Response>) { response = promise; },
        waitUntil(promise: Promise<unknown>) { waitUntil.push(promise); }
      };
      for (const fn of listeners.get('fetch') ?? []) fn(event);
      return { response, waitUntil };
    },
    dispatchActivate() {
      const waitUntil: Promise<unknown>[] = [];
      const event = { waitUntil(promise: Promise<unknown>) { waitUntil.push(promise); } };
      for (const fn of listeners.get('activate') ?? []) fn(event);
      return waitUntil;
    }
  };
}

function navigateRequest(path = '/'): Request {
  const req = new Request(`${ORIGIN}${path}`);
  Object.defineProperty(req, 'mode', { value: 'navigate' });
  return req;
}

describe('service worker shell() precache-first', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    precacheStore.clear();
    precacheStore.set('/index.html', OLD_SHELL);
    precacheStore.set(OLD_CHUNK, 'console.log("old-chunk");');
    precacheSpy.mockClear();
    setCacheNameDetailsSpy.mockClear();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; });
  });

  const launchWorker = (fetchPage: (request: Request) => Promise<Response>) =>
    bootWorker(input => input === '/sw-off.json' ? Promise.resolve(Response.json({ off: false })) : fetchPage(input as Request));

  it.each(['visible', 'hidden'])('answers an opening tab only on veto by a %s peer', async visibilityState => {
    const worker = await bootWorker(fetch);
    const source = { id: 'opening', visibilityState: 'visible' };
    worker.vote([source, { id: 'peer', visibilityState }]);
    const reply = { postMessage: vi.fn() };
    const waits: Promise<void>[] = [];
    const message = { source, data: 'skip-waiting', ports: [reply], waitUntil: (work: Promise<void>) => waits.push(work) };
    for (const fn of worker.listeners.get('message')!) fn(message);
    await Promise.all(waits);
    expect(reply.postMessage).toHaveBeenCalledTimes(visibilityState === 'visible' ? 1 : 0);
    expect(worker.skipWaiting).toHaveBeenCalledTimes(visibilityState === 'visible' ? 0 : 1);
  });

  it('preserves online launch HTML and real 404s, using only the launch shell on disconnect', async () => {
    let online = true;
    const worker = await launchWorker(async input => {
      if (!online) throw new TypeError('offline');
      return new Response(LIVE_SITE, { status: input.url.endsWith('/unknown') ? 404 : 200 });
    });
    expect(precacheSpy).toHaveBeenCalledWith([{ url: '/index.html', revision: 'rev-old' }, { url: OLD_CHUNK, revision: null }]);
    precacheStore.set('/launches.html', 'directory');
    const read = (path: string) => worker.dispatchFetch(navigateRequest(path)).response;
    expect(await (await read('/launches')!).text()).toBe(LIVE_SITE);
    expect(await (await read('/launches/')!).text()).toBe(LIVE_SITE);
    expect(await (await read('/launches/site')!).text()).toBe(LIVE_SITE);
    expect((await read('/launches/unknown')!).status).toBe(404);
    online = false;
    for (const path of ['/launches', '/launches/', '/launches/site?t=1', '/launches/%4040%2C-100']) expect(await (await read(path)!).text()).toBe('directory');
    for (const path of ['/launches/foo/bar', '/launches/@..,2', '/launches/file.js', '/404.html', '/assets/missing.js']) expect(read(path)).toBeUndefined();
    precacheStore.delete('/launches.html');
    await expect(read('/launches')).rejects.toThrow('offline');
    await expect(read('/launches/site')).rejects.toThrow('offline');
  });

  it('aborts a stalled launch fetch after 3 s and serves the precached shell', async () => {
    const abort = vi.fn();
    const worker = await bootWorker((input, init) => input === '/sw-off.json' ? Promise.resolve(Response.json({ off: false }))
      : new Promise((_, reject) => init!.signal!.addEventListener('abort', () => { abort(); reject(init!.signal!.reason); })));
    precacheStore.set('/launches.html', 'saved-launch-shell');
    const page = worker.dispatchFetch(navigateRequest('/launches/annecy')).response!;
    await vi.advanceTimersByTimeAsync(2_999);
    expect(abort).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(abort).toHaveBeenCalledOnce();
    expect(await (await page).text()).toBe('saved-launch-shell');
  });

  it.each(['stall', 'drop', 'truncation', 'oversize'])('keeps the launch deadline through a body %s', async fault => {
    const cancel = vi.fn();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const worker = await launchWorker(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
        controller.enqueue(new TextEncoder().encode('<!--'));
      },
      cancel
    })));
    precacheStore.set('/launches.html', 'saved-launch-shell');
    const page = worker.dispatchFetch(navigateRequest('/launches/annecy')).response!;
    const committed = vi.fn();
    void page.then(committed);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(committed).not.toHaveBeenCalled();
    if (fault === 'drop') stream.error(new TypeError('disconnected'));
    else if (fault === 'truncation') stream.close();
    else if (fault === 'oversize') stream.enqueue(new Uint8Array(64 * 1024));
    else await vi.advanceTimersByTimeAsync(1);
    expect(await (await page).text()).toBe('saved-launch-shell');
    if (fault === 'stall' || fault === 'oversize') expect(cancel).toHaveBeenCalledOnce();
  });

  it('serves the precached launch shell on 5xx, passes through 404 and fast 200, and clears the fallback timer', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    let outageBodyCancel: ReturnType<typeof vi.spyOn> | undefined;
    const responses: Record<string, () => Promise<Response>> = {
      '/launches/outage': async () => {
        const res = new Response('bad gateway', { status: 503 });
        outageBodyCancel = vi.spyOn(res.body!, 'cancel');
        return res;
      },
      '/launches/missing': async () => new Response('not found', { status: 404 }),
      '/launches/fast': () => new Promise(resolve => setTimeout(() => resolve(new Response(LIVE_SITE, {
        headers: { 'content-type': 'text/html', 'content-encoding': 'gzip', 'content-length': '47', 'content-security-policy': "default-src 'self'" }
      })), 1_000))
    };
    const worker = await launchWorker(input => {
      const path = new URL(input.url).pathname;
      return responses[path]!();
    });
    precacheStore.set('/launches.html', 'saved-launch-shell');

    const outage = await worker.dispatchFetch(navigateRequest('/launches/outage')).response!;
    expect(outage.status).toBe(200);
    expect(await outage.text()).toBe('saved-launch-shell');
    expect(outageBodyCancel).toHaveBeenCalledOnce();

    const missing = await worker.dispatchFetch(navigateRequest('/launches/missing')).response!;
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('not found');

    const fastNav = worker.dispatchFetch(navigateRequest('/launches/fast')).response!;
    await vi.advanceTimersByTimeAsync(1_000);
    const fast = await fastNav;
    expect(fast.status).toBe(200);
    expect(fast.headers.get('content-type')).toBe('text/html');
    expect(fast.headers.get('content-security-policy')).toBe("default-src 'self'");
    expect(fast.headers.has('content-encoding')).toBe(false);
    expect(fast.headers.has('content-length')).toBe(false);
    expect(await fast.text()).toBe(LIVE_SITE);
    expect(clearSpy).toHaveBeenCalledTimes(3);

    // Without /launches.html in the precache, a 503 passes through as-is.
    precacheStore.delete('/launches.html');
    const uncachedOutage = await worker.dispatchFetch(navigateRequest('/launches/outage')).response!;
    expect(uncachedOutage.status).toBe(503);
  });

  it('serves matched precache on navigation even when network returns a new deploy or fails mid-disconnect, and still runs killSwitch', async () => {
    // Simulate a new deploy on the network returning index.html with different chunk hashes.
    let offline = false;
    const harness = await bootWorker(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (offline) throw new TypeError('Failed to fetch');
      if (url === '/sw-off.json') return Response.json({ off: false });
      return new Response(NEW_SHELL, { headers: { 'content-type': 'text/html' } });
    });

    // 1. Online navigation during a new deploy: serves active SW's precached shell (never overwrites precache with NEW_SHELL).
    const onlineNav = harness.dispatchFetch(navigateRequest('/'));
    expect(onlineNav.response).toBeDefined();
    const onlineHtml = await (await onlineNav.response!).text();
    expect(onlineHtml).toBe(OLD_SHELL);
    expect(onlineHtml).not.toContain(NEW_CHUNK);
    expect(harness.fetchSpy).toHaveBeenCalledExactlyOnceWith('/sw-off.json', { cache: 'no-store' });
    const checkGrace = async (waitUntil: Promise<unknown>[]) => {
      const settled = vi.fn();
      const done = Promise.all(waitUntil).then(settled);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await done;
    };
    await checkGrace(onlineNav.waitUntil);

    // 2. Cold offline restart after disconnect: network fails, active SW still serves matched precache shell + chunk.
    offline = true;
    const offlineNav = harness.dispatchFetch(navigateRequest('/index.html'));
    const offlineHtml = await (await offlineNav.response!).text();
    expect(offlineHtml).toBe(OLD_SHELL);

    const chunkReq = harness.dispatchFetch(new Request(`${ORIGIN}${OLD_CHUNK}`));
    expect(await (await chunkReq.response!).text()).toBe('console.log("old-chunk");');
    // Precache was never overwritten by the earlier online deploy response.
    expect(precacheStore.get('/index.html')).toBe(OLD_SHELL);

    await checkGrace(offlineNav.waitUntil);
  });

  it('runs killSwitch on precache hit and unregisters + clears caches when /sw-off.json says off: true', async () => {
    const harness = await bootWorker(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url !== '/sw-off.json') return new Response(NEW_SHELL);
      await new Promise(resolve => setTimeout(resolve, 1_400));
      return Response.json({ off: true });
    });

    const nav = harness.dispatchFetch(navigateRequest('/'));
    expect(await (await nav.response!).text()).toBe(OLD_SHELL);

    await vi.advanceTimersByTimeAsync(1_999);
    expect(harness.unregisterSpy).not.toHaveBeenCalled();
    expect(harness.deletedCaches).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(nav.waitUntil);

    expect(harness.unregisterSpy).toHaveBeenCalledOnce();
    expect(harness.deletedCaches).toEqual(['av-shell-v1', 'av-build-a']);
    // Once switched off, subsequent navigations are no longer intercepted.
    expect(harness.dispatchFetch(navigateRequest('/')).response).toBeUndefined();
  });

  it('runs killSwitch on /launches directory navigations and unintercepted navigations', async () => {
    const harness = await bootWorker(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/sw-off.json') return Response.json({ off: true });
      return new Response(LIVE_SITE);
    });
    precacheStore.set('/launches.html', 'saved-launch-shell');

    const dirNav = harness.dispatchFetch(navigateRequest('/launches'));
    expect(await (await dirNav.response!).text()).toBe(LIVE_SITE);
    expect(dirNav.waitUntil).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(dirNav.waitUntil);

    expect(harness.unregisterSpy).toHaveBeenCalledOnce();
    expect(harness.deletedCaches).toEqual(['av-shell-v1', 'av-build-a']);

    const unintercepted = await bootWorker(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/sw-off.json') return Response.json({ off: true });
      return new Response('not found', { status: 404 });
    });
    const nav = unintercepted.dispatchFetch(navigateRequest('/404.html'));
    expect(nav.response).toBeUndefined();
    expect(nav.waitUntil).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(nav.waitUntil);

    expect(unintercepted.unregisterSpy).toHaveBeenCalledOnce();
    expect(unintercepted.deletedCaches).toEqual(['av-shell-v1', 'av-build-a']);
  });

  it('falls back to network only when precache misses', async () => {
    precacheStore.delete('/index.html');
    const harness = await bootWorker(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/sw-off.json') return Response.json({ off: false });
      return new Response(NEW_SHELL, { headers: { 'content-type': 'text/html' } });
    });

    const nav = harness.dispatchFetch(navigateRequest('/'));
    expect(await (await nav.response!).text()).toBe(NEW_SHELL);
    expect(harness.fetchSpy).toHaveBeenCalledTimes(2);
    // Network fallback does not overwrite precache.
    expect(precacheStore.has('/index.html')).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(nav.waitUntil);
    expect(harness.fetchSpy).toHaveBeenCalledWith('/sw-off.json', { cache: 'no-store' });
  });

  it('claims clients and disables navigation preload on activate', async () => {
    const harness = await bootWorker(async () => new Response('ok'));
    await Promise.all(harness.dispatchActivate());
    expect(harness.claimSpy).toHaveBeenCalledOnce();
    expect(harness.disablePreloadSpy).toHaveBeenCalledOnce();
  });
});
