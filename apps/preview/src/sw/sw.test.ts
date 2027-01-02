import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const ORIGIN = 'https://app.test';
const LIVE_SITE = '<html><body>site</body></html><!-- injected -->';
const OLD_CHUNK = '/assets/index-OLDHASH1.js';
const NEW_CHUNK = '/assets/index-NEWHASH2.js';
const OLD_SHELL = `<!doctype html><script type="module" src="${OLD_CHUNK}"></script>`;
const NEW_SHELL = `<!doctype html><script type="module" src="${NEW_CHUNK}"></script>`;

const OLD_KEY = '/index.html?__WB_REVISION__=rev-old';
const NEW_KEY = '/index.html?__WB_REVISION__=rev-new';
const LAUNCH_KEY = '/launches.html?__WB_REVISION__=directory';
const LAUNCH_PAGE = { url: '/launches.html', revision: 'directory' };
const KILL_DELAY_MS = 2_000;

type Listener = (event: unknown) => void;

interface SwHarness {
  listeners: Map<string, Listener[]>;
  vote: (windows: { id: string; visibilityState: string; url?: string }[]) => void;
  skipWaiting: ReturnType<typeof vi.fn>;
  fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
  claimSpy: ReturnType<typeof vi.fn>;
  disablePreloadSpy: ReturnType<typeof vi.fn>;
  unregisterSpy: ReturnType<typeof vi.fn>;
  deletedCaches: string[];
  cacheStore: Map<string, Map<string, Response>>;
  dispatchFetch(request: Request): { response: Promise<Response> | undefined; waitUntil: Promise<unknown>[] };
  dispatchInstall(): Promise<unknown>[];
  dispatchActivate(): Promise<unknown>[];
  /** Posts a message on the pack channel, as a page does after a pack changes. */
  broadcast(): void;
}

interface BootOptions {
  active?: EventTarget & { state: ServiceWorkerState };
  cacheNames?: string[];
  shell?: Map<string, Response>;
  pages?: { url: string; revision: string }[];
  assets?: string[];
  onOpen?: string[]; onOpenAhead?: string[]; v2Rev?: string;
  windows?: { id: string; visibilityState: string; url?: string }[];
  caches?: Record<string, Record<string, string>>;
}

async function bootWorker(fetchImpl: typeof fetch, options: BootOptions = {}): Promise<SwHarness> {
  vi.resetModules();
  const cacheNames = options.cacheNames ?? ['av-shell-v1', 'av-build-a', 'other-cache'];
  const listeners = new Map<string, Listener[]>();
  const fetchSpy = vi.fn<typeof fetch>(fetchImpl);
  const claimSpy = vi.fn(async () => {});
  const disablePreloadSpy = vi.fn(async () => {});
  const unregisterSpy = vi.fn(async () => true);
  const deletedCaches: string[] = [];
  const cacheStore = new Map<string, Map<string, Response>>();
  for (const name of cacheNames) cacheStore.set(name, new Map());
  cacheStore.set('av-shell-v1', options.shell ?? new Map([
    [OLD_KEY, new Response(OLD_SHELL)],
    [LAUNCH_KEY, new Response('saved-launch-shell')],
    [OLD_CHUNK, new Response('console.log("old-chunk");')]
  ]));
  for (const [name, entries] of Object.entries(options.caches ?? {})) {
    const map = cacheStore.get(name) ?? new Map<string, Response>();
    for (const [path, body] of Object.entries(entries)) map.set(path, new Response(body));
    cacheStore.set(name, map);
  }
  const keyOf = (req: RequestInfo | URL, ignoreSearch = false) => {
    const raw = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
    const u = new URL(raw, ORIGIN);
    return ignoreSearch ? u.pathname : u.pathname + u.search;
  };

  const mockCaches = {
    keys: async () => [...cacheStore.keys()],
    delete: async (name: string) => {
      deletedCaches.push(name);
      return cacheStore.delete(name);
    },
    match: async (req: RequestInfo | URL, matchOpts?: { cacheName?: string; ignoreSearch?: boolean }) => {
      const k = keyOf(req, matchOpts?.ignoreSearch);
      const findIn = (map: Map<string, Response> | undefined) => {
        if (!map) return undefined;
        if (!matchOpts?.ignoreSearch) return map.get(k)?.clone();
        for (const [entryKey, res] of map) if (keyOf(entryKey, true) === k) return res.clone();
        return undefined;
      };
      if (matchOpts?.cacheName) return findIn(cacheStore.get(matchOpts.cacheName));
      for (const map of cacheStore.values()) {
        const hit = findIn(map);
        if (hit) return hit;
      }
      return undefined;
    },
    open: async (name: string) => {
      const ensure = () => {
        let map = cacheStore.get(name);
        if (!map) { map = new Map(); cacheStore.set(name, map); }
        return map;
      };
      return {
        match: async (req: RequestInfo | URL, matchOpts?: { ignoreSearch?: boolean }) => {
          const map = cacheStore.get(name);
          if (!map) return undefined;
          const k = keyOf(req, matchOpts?.ignoreSearch);
          if (!matchOpts?.ignoreSearch) return map.get(k)?.clone();
          for (const [entryKey, res] of map) if (keyOf(entryKey, true) === k) return res.clone();
          return undefined;
        },
        keys: async () => [...(cacheStore.get(name)?.keys() ?? [])].map(k => new Request(`${ORIGIN}${k}`)),
        put: async (req: RequestInfo | URL, res: Response) => {
          // Cache.put commits only after a complete body and preserves the redirect flag.
          await res.clone().arrayBuffer();
          ensure().set(keyOf(req), res);
        },
        delete: async (req: RequestInfo | URL) => cacheStore.get(name)?.delete(keyOf(req)) ?? false
      };
    }
  };

  const channels: MockBroadcastChannel[] = [];
  class MockBroadcastChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor() { channels.push(this); }
    close() {}
  }

  const swSelf = {
    __SHELL_PAGES: options.pages ?? [{ url: '/index.html', revision: 'rev-old' }, LAUNCH_PAGE],
    __SHELL_ASSETS: (options.assets ?? [OLD_CHUNK]).map(path => path.replace(/^\/assets\//, '')).join(' '),
    __ON_OPEN: (options.onOpen ?? []).join(' '),
    __ON_OPEN_AHEAD: (options.onOpenAhead ?? options.onOpen ?? []).join(' '),
    __V2_REV: options.v2Rev ?? '',
    location: new URL(ORIGIN),
    clients: {
      claim: claimSpy,
      matchAll: vi.fn(async (): Promise<{ id: string; visibilityState: string; url?: string }[]> => options.windows ?? [])
    },
    registration: {
      active: options.active,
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
    cacheStore,
    dispatchFetch(request: Request) {
      let response: Promise<Response> | undefined;
      const waitUntil: Promise<unknown>[] = [];
      let dispatching = true;
      const event = {
        request,
        respondWith(promise: Promise<Response>) {
          if (!dispatching) throw new DOMException('The event is no longer active', 'InvalidStateError');
          response = promise;
        },
        waitUntil(promise: Promise<unknown>) {
          if (!dispatching) throw new DOMException('The event is no longer active', 'InvalidStateError');
          waitUntil.push(promise);
        }
      };
      for (const fn of listeners.get('fetch') ?? []) fn(event);
      dispatching = false;
      return { response, waitUntil };
    },
    dispatchInstall() {
      const waitUntil: Promise<unknown>[] = [];
      const event = { waitUntil(promise: Promise<unknown>) { waitUntil.push(promise); } };
      for (const fn of listeners.get('install') ?? []) fn(event);
      return waitUntil;
    },
    dispatchActivate() {
      const waitUntil: Promise<unknown>[] = [];
      const event = { waitUntil(promise: Promise<unknown>) { waitUntil.push(promise); } };
      for (const fn of listeners.get('activate') ?? []) fn(event);
      return waitUntil;
    },
    broadcast() {
      for (const channel of channels) channel.onmessage?.(new MessageEvent('message', { data: 'changed' }));
    }
  };
}

function navigateRequest(path = '/'): Request {
  const req = new Request(`${ORIGIN}${path}`);
  Object.defineProperty(req, 'mode', { value: 'navigate' });
  return req;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  vi.useRealTimers();
  await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; });
});

describe('shell upgrades', () => {
  const update = { pages: [{ url: '/index.html', revision: 'rev-new' }, LAUNCH_PAGE], assets: [NEW_CHUNK] };

  it('reuses legacy keys, installs in order and retires old files only on activation, including rollback', async () => {
    const worker = await bootWorker(async input => {
      if (input === '/sw-off.json') return Response.json({ off: false });
      if (input === '/index.html') return new Response(NEW_SHELL);
      expect(shell.has(NEW_KEY)).toBe(true);
      return new Response('new-chunk');
    }, { ...update, caches: { 'av-build-a': { '/tile': 'held' } } });
    const shell = worker.cacheStore.get('av-shell-v1')!;
    await Promise.all(worker.dispatchInstall());
    expect(worker.fetchSpy.mock.calls).toEqual([
      ['/index.html', { cache: 'reload', mode: 'same-origin' }],
      [NEW_CHUNK, { cache: 'default', mode: 'same-origin' }]
    ]);
    expect(await shell.get(OLD_KEY)!.clone().text()).toBe(OLD_SHELL);
    expect(shell.has(OLD_CHUNK)).toBe(true);
    await Promise.all(worker.dispatchActivate());
    expect([...shell.keys()].sort()).toEqual([NEW_KEY, NEW_CHUNK, LAUNCH_KEY].sort());
    expect(await worker.cacheStore.get('av-build-a')!.get('/tile')!.text()).toBe('held');
    expect(await (await worker.dispatchFetch(navigateRequest('/')).response!).text()).toBe(NEW_SHELL);
    expect(await (await worker.dispatchFetch(new Request(ORIGIN + NEW_CHUNK)).response!).text()).toBe('new-chunk');
    expect(worker.dispatchFetch(new Request(ORIGIN + OLD_CHUNK)).response).toBeUndefined();

    const rollback = await bootWorker(async input => new Response(input === '/index.html' ? OLD_SHELL : 'old-chunk'), { shell });
    await Promise.all(rollback.dispatchInstall());
    expect(shell.has(NEW_KEY)).toBe(true);
    await Promise.all(rollback.dispatchActivate());
    expect([...shell.keys()].sort()).toEqual([OLD_KEY, OLD_CHUNK, LAUNCH_KEY].sort());
    expect(await (await rollback.dispatchFetch(navigateRequest('/')).response!).text()).toBe(OLD_SHELL);
  });

  it.each(['404', '206', 'broken body'])('keeps the active revision offline after a %s on a new chunk', async fault => {
    const pending = await bootWorker(async input => {
      if (input === '/index.html') return new Response(NEW_SHELL);
      if (fault === 'broken body') return new Response(new ReadableStream({ start(c) { c.error(new TypeError('lost signal')); } }));
      return new Response('failed', { status: Number(fault) });
    }, update);
    await expect(Promise.all(pending.dispatchInstall())).rejects.toThrow(fault === 'broken body' ? 'lost signal' : fault);
    const shell = pending.cacheStore.get('av-shell-v1')!;
    expect(shell.has(NEW_CHUNK)).toBe(false);
    const active = await bootWorker(async () => { throw new TypeError('offline'); }, { shell });
    expect(await (await active.dispatchFetch(navigateRequest('/')).response!).text()).toBe(OLD_SHELL);
    expect(await (await active.dispatchFetch(new Request(ORIGIN + OLD_CHUNK)).response!).text()).toBe('console.log("old-chunk");');
  });

  it.each([
    ['/index.html', '/'], ['/launches.html', '/launches'], ['/launches.html', '/launches/'],
    ['/v2/index.html', '/v2'], ['/v2/index.html', '/v2/']
  ])('stores %s served at %s as an unredirected navigation response', async (url, target) => {
    const worker = await bootWorker(async () => redirected(target), { pages: [{ url, revision: 'changed' }] });
    await Promise.all(worker.dispatchInstall());
    const hit = worker.cacheStore.get('av-shell-v1')!.get(`${url}?__WB_REVISION__=changed`)!;
    expect(hit.redirected).toBe(false);
    expect(hit.headers.get('content-type')).toBe('text/html');
    expect(await hit.text()).toBe(LIVE_SITE);
  });

  it.each([
    ['/index.html', 'https://other.test/'], ['/launches.html', '/'], ['/v2/index.html', '/'],
    [NEW_CHUNK, '/'], ['/assets/theme.css', '/']
  ])('rejects a 200 redirect from %s to %s', async (url, target) => {
    const resource = url.endsWith('.html') ? { pages: [{ url, revision: 'changed' }] } : { assets: [url] };
    const worker = await bootWorker(async () => redirected(target), resource);
    await expect(Promise.all(worker.dispatchInstall())).rejects.toBeDefined();
    expect(worker.cacheStore.get('av-shell-v1')!.has(resource.pages ? `${url}?__WB_REVISION__=changed` : url)).toBe(false);
  });
});

function redirected(target: string, body = LIVE_SITE) {
  const response = new Response(body, { headers: { 'content-type': 'text/html' } });
  Object.defineProperty(response, 'redirected', { value: true });
  Object.defineProperty(response, 'url', { value: new URL(target, ORIGIN).href });
  return response;
}

describe('files of the 3D view', () => {
  const VIEW = '/assets/3d-new.js';
  const viewNet = () => vi.fn(async (input: RequestInfo | URL) => {
    if (input === VIEW) return new Response('3d');
    throw new TypeError('offline');
  });

  it('stores them on first opening, then answers from the device and drops the old ones', async () => {
    const net = viewNet();
    const worker = await bootWorker(net, { onOpen: ['3d-new.js'] });
    worker.cacheStore.get('av-shell-v1')!.set('/assets/3d-old.js', new Response('old'));
    for (let i = 0; i < 2; i++) expect(await (await worker.dispatchFetch(new Request(ORIGIN + VIEW)).response!).text()).toBe('3d');
    expect(net.mock.calls.filter(([input]) => input === VIEW)).toHaveLength(1);
    await Promise.all(worker.dispatchActivate());
    const shell = worker.cacheStore.get('av-shell-v1')!;
    expect([shell.has(VIEW), shell.has('/assets/3d-old.js')]).toEqual([true, false]);
  });

  const addPack = async (id: string) => {
    const { openPackStore } = await import('@av/packs/store');
    const db = await openPackStore();
    await db.put('packs', { id } as never);
    db.close();
  };
  const fetched = (net: ReturnType<typeof viewNet>, path = VIEW) => net.mock.calls.filter(([input]) => input === path).length;
  const opened = async (worker: SwHarness) => {
    const nav = worker.dispatchFetch(navigateRequest('/'));
    await vi.advanceTimersByTimeAsync(KILL_DELAY_MS);
    await Promise.all(nav.waitUntil);
  };
  const takeOver = async (worker: SwHarness) => {
    worker.vote([{ id: 'page', visibilityState: 'hidden' }]);
    const waits: Promise<unknown>[] = [];
    const message = { source: { id: 'page' }, data: 'skip-waiting', ports: [], waitUntil: (work: Promise<unknown>) => waits.push(work) };
    for (const fn of worker.listeners.get('message')!) fn(message);
    await Promise.all(waits);
  };

  it('stay out of every install, with or without a pack (#2391)', async () => {
    for (const pack of [false, true]) {
      const net = viewNet();
      const worker = await bootWorker(net, { onOpen: ['3d-new.js'] });
      if (pack) await addPack('a');
      await Promise.all(worker.dispatchInstall());
      expect(fetched(net)).toBe(0);
      await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; });
    }
  });

  it('stores only the front app\'s ahead once a pack holder\'s page opens', async () => {
    const net = viewNet();
    const worker = await bootWorker(net, { onOpen: ['3d-new.js', '3d-other.js'], onOpenAhead: ['3d-new.js'] });
    await addPack('a');
    await Promise.all(worker.dispatchActivate());
    await opened(worker);
    const shell = worker.cacheStore.get('av-shell-v1')!;
    expect([shell.has(VIEW), shell.has('/assets/3d-other.js')]).toEqual([true, false]);
    expect(fetched(net, '/assets/3d-other.js')).toBe(0);
  });

  it('stores nothing for a page opened on a device without a pack', async () => {
    const net = viewNet();
    await opened(await bootWorker(net, { onOpen: ['3d-new.js'] }));
    expect(fetched(net)).toBe(0);
  });

  it('stores them before a hidden takeover, so they open offline after an update', async () => {
    let online = true;
    const net = vi.fn(async (input: RequestInfo | URL) => {
      if (online && input === VIEW) return new Response('3d');
      throw new TypeError('offline');
    });
    const worker = await bootWorker(net, { onOpen: ['3d-new.js'] });
    worker.cacheStore.get('av-shell-v1')!.set('/assets/3d-old.js', new Response('old'));
    await addPack('a');
    await Promise.all(worker.dispatchInstall());
    await takeOver(worker);
    expect(worker.skipWaiting).toHaveBeenCalledOnce();
    await Promise.all(worker.dispatchActivate());
    online = false;
    expect(await (await worker.dispatchFetch(new Request(ORIGIN + VIEW)).response!).text()).toBe('3d');
    expect(worker.cacheStore.get('av-shell-v1')!.has('/assets/3d-old.js')).toBe(false);
  });

  it('still takes over when the 3D files fail to download', async () => {
    const net = vi.fn(async () => { throw new TypeError('offline'); });
    const worker = await bootWorker(net, { onOpen: ['3d-new.js'] });
    await addPack('a');
    await takeOver(worker);
    expect(worker.skipWaiting).toHaveBeenCalledOnce();
  });

  it('stores them again only on a pack message that changes the pack count, or after a failed try', async () => {
    let online = true;
    const net = vi.fn(async (input: RequestInfo | URL) => {
      if (online && input === VIEW) return new Response('3d');
      throw new TypeError('offline');
    });
    const worker = await bootWorker(net, { onOpen: ['3d-new.js'] });
    const shell = worker.cacheStore.get('av-shell-v1')!;
    const counts = vi.spyOn(IDBObjectStore.prototype, 'count');
    onTestFinished(() => counts.mockRestore());
    /** Posts a message and waits past its count of packs, so whatever it started has run. */
    const post = async () => {
      const before = counts.mock.results.length;
      worker.broadcast();
      await vi.waitFor(() => expect(counts.mock.results.length).toBeGreaterThan(before));
      for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
    };
    await addPack('a');
    online = false;
    await post();
    expect([net.mock.calls.length, shell.has(VIEW)]).toEqual([1, false]);
    online = true;
    await post();
    expect([net.mock.calls.length, shell.has(VIEW)]).toEqual([2, true]);
    shell.delete(VIEW);
    await post();
    expect([net.mock.calls.length, shell.has(VIEW)]).toEqual([2, false]);
    await addPack('b');
    await post();
    expect([net.mock.calls.length, shell.has(VIEW)]).toEqual([3, true]);
  });
});

describe('service worker shell() precache-first', () => {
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
    const read = (path: string) => worker.dispatchFetch(navigateRequest(path)).response;
    expect(await (await read('/launches')!).text()).toBe(LIVE_SITE);
    expect(await (await read('/launches/')!).text()).toBe(LIVE_SITE);
    expect(await (await read('/launches/site')!).text()).toBe(LIVE_SITE);
    expect((await read('/launches/unknown')!).status).toBe(404);
    online = false;
    for (const path of ['/launches', '/launches/', '/launches/site?t=1', '/launches/%4040%2C-100']) expect(await (await read(path)!).text()).toBe('saved-launch-shell');
    for (const path of ['/launches/foo/bar', '/launches/@..,2', '/launches/file.js', '/404.html', '/assets/missing.js']) expect(read(path)).toBeUndefined();
    worker.cacheStore.get('av-shell-v1')!.delete(LAUNCH_KEY);
    await expect(read('/launches')).rejects.toThrow('offline');
    await expect(read('/launches/site')).rejects.toThrow('offline');
  });

  it('aborts a stalled launch fetch after 3 s and serves the precached shell', async () => {
    const abort = vi.fn();
    const worker = await bootWorker((input, init) => input === '/sw-off.json' ? Promise.resolve(Response.json({ off: false }))
      : new Promise((_, reject) => init!.signal!.addEventListener('abort', () => { abort(); reject(init!.signal!.reason); })));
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
    worker.cacheStore.get('av-shell-v1')!.delete(LAUNCH_KEY);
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
    expect(await harness.cacheStore.get('av-shell-v1')!.get(OLD_KEY)!.text()).toBe(OLD_SHELL);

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
    const harness = await bootWorker(async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/sw-off.json') return Response.json({ off: false });
      return new Response(NEW_SHELL, { headers: { 'content-type': 'text/html' } });
    });
    harness.cacheStore.get('av-shell-v1')!.delete(OLD_KEY);

    const nav = harness.dispatchFetch(navigateRequest('/'));
    expect(await (await nav.response!).text()).toBe(NEW_SHELL);
    expect(harness.fetchSpy).toHaveBeenCalledTimes(2);
    // Network fallback does not overwrite precache.
    expect(harness.cacheStore.get('av-shell-v1')!.has(OLD_KEY)).toBe(false);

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

describe('service worker /v2/ offline lifecycle', () => {
  const V2_REV = 'a1b2c3d4';
  const V2_SHELL = '<!doctype html><script type="module" src="/assets/w-entry.js"></script>';
  const V2_MANIFEST = '{"id":"/v2/","start_url":"/v2/"}';
  const V2_ENTRY = 'export const entry = 1;';
  const V2_LAZY = 'export const lazy = "xc";';
  const V2_URLS = ['/v2/index.html', '/v2/manifest.webmanifest', '/assets/w-entry.js', '/assets/w-lazy.js'];

  async function shellReady(worker: SwHarness, save = false) {
    const jobs: Promise<unknown>[] = [], postMessage = vi.fn();
    for (const listener of worker.listeners.get('message')!) {
      listener({ data: save ? 'v2-save' : 'v2-shell', ports: [{ postMessage }], waitUntil: (job: Promise<unknown>) => jobs.push(job) });
    }
    await Promise.all(jobs);
    expect(postMessage).toHaveBeenCalledOnce();
    return postMessage.mock.calls[0]![0];
  }

  function v2Server(opts: {
    offline?: () => boolean;
    failUrl?: string;
    manifestRev?: string;
    manifestUrls?: string[];
    manifestStatus?: number;
    redirectShellTo?: string;
    swOff?: () => boolean;
    onFetch?: (path: string, init?: RequestInit) => Promise<Response | undefined> | Response | undefined;
  } = {}) {
    const files: Record<string, string> = {
      '/v2': V2_SHELL,
      '/v2/': V2_SHELL,
      '/v2/index.html': V2_SHELL,
      '/v2/manifest.webmanifest': V2_MANIFEST,
      '/assets/w-entry.js': V2_ENTRY,
      '/assets/w-lazy.js': V2_LAZY
    };
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const u = new URL(raw, ORIGIN);
      const path = u.pathname;
      if (path === '/sw-off.json') return Response.json({ off: Boolean(opts.swOff?.()) });
      const custom = await opts.onFetch?.(path, init);
      if (custom) return custom;
      if (opts.offline?.()) throw new TypeError('offline');
      if (opts.failUrl && path === opts.failUrl) return new Response('error', { status: 503 });
      if (path === '/v2/precache.json') {
        if (opts.manifestStatus && opts.manifestStatus !== 200) return new Response('err', { status: opts.manifestStatus });
        return Response.json({ revision: opts.manifestRev ?? V2_REV, urls: opts.manifestUrls ?? V2_URLS });
      }
      const body = files[path];
      if (body === undefined) return new Response('not found', { status: 404 });
      if (opts.redirectShellTo && path === '/v2/index.html') return redirected(opts.redirectShellTo, body);
      return new Response(body, { headers: { 'content-type': path.endsWith('.js') ? 'text/javascript' : 'text/html' } });
    };
  }

  it('FRONT=v1 with V2: does not download V2 on V1-only install, populates atomically on /v2/ navigation, skips V1-precached assets, and serves lazy chunks offline', async () => {
    let offline = false;
    const BOOT_KEY = '/boot-error.js?__WB_REVISION__=boot1';
    const harness = await bootWorker(v2Server({
      offline: () => offline,
      redirectShellTo: `${ORIGIN}/v2/`,
      manifestUrls: [...V2_URLS, '/boot-error.js', OLD_CHUNK]
    }), {
      pages: [{ url: '/index.html', revision: 'rev-old' }, LAUNCH_PAGE, { url: '/boot-error.js', revision: 'boot1' }],
      shell: new Map([
        [OLD_KEY, new Response(OLD_SHELL)],
        [LAUNCH_KEY, new Response('saved-launch-shell')],
        [BOOT_KEY, new Response('/* boot */')],
        [OLD_CHUNK, new Response('console.log("old-chunk");')]
      ]),
      v2Rev: V2_REV,
      windows: [{ id: 'v1-tab', visibilityState: 'visible', url: `${ORIGIN}/` }]
    });
    // V1-only install must not fetch /v2/precache.json or create av-v2-*.
    await Promise.all(harness.dispatchInstall());
    expect(harness.fetchSpy).not.toHaveBeenCalled();
    expect(harness.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);

    // First /v2/ navigation online: returns network response and atomically populates av-v2-<rev>.
    const firstNav = harness.dispatchFetch(navigateRequest('/v2/?lat=47&lon=11'));
    expect(await (await firstNav.response!).text()).toBe(V2_SHELL);
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(firstNav.waitUntil);

    const v2Cache = harness.cacheStore.get(`av-v2-${V2_REV}`);
    expect(v2Cache).toBeDefined();
    // Shared V1-precached OLD_CHUNK must not be duplicated into av-v2-<rev>.
    expect([...v2Cache!.keys()].sort()).toEqual([...V2_URLS, '/v2/precache.json'].sort());
    expect(harness.fetchSpy.mock.calls.map(([req]) => typeof req === 'string' ? req : '')).not.toContain(OLD_CHUNK);
    // Redirected /v2/index.html -> /v2/ (Cloudflare Clean URLs) must be cleaned before caching.
    expect(v2Cache!.get('/v2/index.html')!.redirected).toBe(false);

    // Go offline: /v2, /v2/, manifest, eager and lazy chunks all serve from av-v2-<rev>.
    offline = true;
    for (const path of ['/v2', '/v2/', '/v2/index.html', '/v2/?lat=47']) {
      const nav = harness.dispatchFetch(navigateRequest(path));
      expect(await (await nav.response!).text()).toBe(V2_SHELL);
    }
    expect(await (await harness.dispatchFetch(new Request(`${ORIGIN}/v2/manifest.webmanifest`)).response!).text()).toBe(V2_MANIFEST);
    expect(await (await harness.dispatchFetch(new Request(`${ORIGIN}/boot-error.js`)).response!).text()).toBe('/* boot */');
    expect(await (await harness.dispatchFetch(new Request(`${ORIGIN}/assets/w-entry.js`)).response!).text()).toBe(V2_ENTRY);
    expect(await (await harness.dispatchFetch(new Request(`${ORIGIN}/assets/w-lazy.js`)).response!).text()).toBe(V2_LAZY);
    // Asset request with unexpected query string must not silently match unqueried cache entry.
    await expect(harness.dispatchFetch(new Request(`${ORIGIN}/assets/w-entry.js?v=other`)).response).rejects.toThrow('offline');
  });

  it('waits for a rollback to finish pruning before filling either shell cache', async () => {
    const active = Object.assign(new EventTarget(), { state: 'activating' as ServiceWorkerState });
    const worker = await bootWorker(v2Server({ onFetch: path => path === NEW_CHUNK ? new Response('new') : undefined }), {
      active,
      assets: [NEW_CHUNK],
      v2Rev: V2_REV,
      cacheNames: ['av-v2-old']
    });
    const installing = Promise.all(worker.dispatchInstall());
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.fetchSpy).not.toHaveBeenCalled();
    expect(worker.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);
    active.state = 'activated';
    active.dispatchEvent(new Event('statechange'));
    await installing;
    expect(worker.cacheStore.get('av-shell-v1')!.has(NEW_CHUNK)).toBe(true);
    expect(worker.cacheStore.get(`av-v2-${V2_REV}`)!.has('/v2/index.html')).toBe(true);
    expect(worker.deletedCaches).toEqual([]);
  });

  it('abandons an overlapping install if the previous worker becomes redundant', async () => {
    const active = Object.assign(new EventTarget(), { state: 'activating' as ServiceWorkerState });
    const worker = await bootWorker(v2Server(), { active, v2Rev: V2_REV, cacheNames: ['av-v2-old'] });
    const installing = Promise.all(worker.dispatchInstall());
    active.state = 'redundant';
    active.dispatchEvent(new Event('statechange'));
    await expect(installing).rejects.toThrow('Previous activation abandoned');
    expect(worker.fetchSpy).not.toHaveBeenCalled();
    expect(worker.deletedCaches).toEqual([]);
    expect(worker.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);
  });

  it('FRONT=v1 with V2: hydrates av-v2-<rev> during install when a /v2/ window is open and cleans superseded av-v2-* on activate', async () => {
    let offline = false;
    const harness = await bootWorker(v2Server({ offline: () => offline }), {
      v2Rev: V2_REV,
      cacheNames: ['av-shell-v1', 'av-v2-oldrev00', 'av-build-a', 'other-cache'],
      windows: [{ id: 'v2-app', visibilityState: 'visible', url: `${ORIGIN}/v2/` }]
    });
    await Promise.all(harness.dispatchInstall());
    expect(harness.cacheStore.has(`av-v2-${V2_REV}`)).toBe(true);
    await Promise.all(harness.dispatchActivate());
    expect(harness.deletedCaches).toEqual(['av-v2-oldrev00']);
    expect(harness.cacheStore.has(`av-v2-${V2_REV}`)).toBe(true);
    expect(harness.cacheStore.has('av-shell-v1')).toBe(true);
    expect(harness.cacheStore.has('other-cache')).toBe(true);

    offline = true;
    expect(await (await harness.dispatchFetch(navigateRequest('/v2/')).response!).text()).toBe(V2_SHELL);
    expect(await (await harness.dispatchFetch(new Request(`${ORIGIN}/assets/w-lazy.js`)).response!).text()).toBe(V2_LAZY);
  });

  it('FRONT=v1 with V2: hydrates av-v2-<new> during install when only a prior av-v2-<old> cache exists (no open /v2/ window)', async () => {
    const harness = await bootWorker(v2Server(), {
      v2Rev: V2_REV,
      cacheNames: ['av-shell-v1', 'av-v2-oldrev00'],
      windows: [{ id: 'v1-tab', visibilityState: 'visible', url: `${ORIGIN}/` }]
    });
    await Promise.all(harness.dispatchInstall());
    expect(harness.cacheStore.has(`av-v2-${V2_REV}`)).toBe(true);
    expect([...harness.cacheStore.get(`av-v2-${V2_REV}`)!.keys()].sort()).toEqual([...V2_URLS, '/v2/precache.json'].sort());
  });

  it('FRONT=v1 with V2: install rejects atomically on chunk failure or revision mismatch, preserving av-v2-<old>', async () => {
    const failed = await bootWorker(v2Server({ failUrl: '/assets/w-lazy.js' }), {
      v2Rev: V2_REV,
      caches: { 'av-v2-oldrev00': { '/v2/index.html': 'old-v2' } },
      windows: [{ id: 'v2-app', visibilityState: 'visible', url: `${ORIGIN}/v2/` }]
    });
    await expect(Promise.all(failed.dispatchInstall())).rejects.toBeDefined();
    expect(failed.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);
    expect(failed.cacheStore.has('av-v2-oldrev00')).toBe(true);

    const skewed = await bootWorker(v2Server({ manifestRev: 'different' }), {
      v2Rev: V2_REV,
      caches: { 'av-v2-oldrev00': { '/v2/index.html': 'old-v2' } },
      windows: [{ id: 'v2-app', visibilityState: 'visible', url: `${ORIGIN}/v2/` }]
    });
    await expect(Promise.all(skewed.dispatchInstall())).rejects.toBeDefined();
    expect(skewed.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);
    expect(skewed.cacheStore.has('av-v2-oldrev00')).toBe(true);
  });

  it('FRONT=v1 with V2: rolls back av-v2-<rev> atomically on fetch sync failure or revision mismatch without throwing', async () => {
    const failed = await bootWorker(v2Server({ failUrl: '/assets/w-lazy.js' }), { v2Rev: V2_REV });
    const nav = failed.dispatchFetch(navigateRequest('/v2/'));
    await nav.response;
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(nav.waitUntil);
    expect(failed.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);

    const skewed = await bootWorker(v2Server({ manifestRev: 'different' }), { v2Rev: V2_REV });
    const nav2 = skewed.dispatchFetch(navigateRequest('/v2/'));
    await nav2.response;
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(nav2.waitUntil);
    expect(skewed.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);
  });

  it.each(['/v2/precache.json', '/assets/w-lazy.js'])('keeps v1 available but reports v2 missing until Retry repairs a failed %s', async fail => {
    let blocked = true, offline = false;
    const worker = await bootWorker(v2Server({
      offline: () => offline,
      onFetch: path => blocked && path === fail ? new Response(null, { status: 503 }) : undefined
    }), { v2Rev: V2_REV });
    const nav = worker.dispatchFetch(navigateRequest('/v2/'));
    expect(await (await nav.response!).text()).toBe(V2_SHELL);
    await vi.advanceTimersByTimeAsync(KILL_DELAY_MS);
    await Promise.all(nav.waitUntil);
    expect(await shellReady(worker)).toBe(false);
    expect(await (await worker.dispatchFetch(navigateRequest('/')).response!).text()).toBe(OLD_SHELL);
    expect(await shellReady(worker, true)).toBe(false);
    blocked = false;
    expect(await shellReady(worker, true)).toBe(true);
    offline = true;
    expect(await shellReady(worker)).toBe(true);
    expect(await (await worker.dispatchFetch(navigateRequest('/v2/')).response!).text()).toBe(V2_SHELL);
    expect(await (await worker.dispatchFetch(new Request(ORIGIN + '/assets/w-lazy.js')).response!).text()).toBe(V2_LAZY);
  });

  it.each(['/v2/precache.json', '/v2/manifest.webmanifest'])('repairs a damaged %s only from the installed v2 revision', async path => {
    const list = '/v2/precache.json', manifest = '/v2/manifest.webmanifest';
    let skew = false, offline = false;
    const worker = await bootWorker(v2Server({
      offline: () => offline,
      onFetch: url => skew && url === list ? Response.json({ revision: 'newer', urls: V2_URLS }) : undefined
    }), { v2Rev: V2_REV, windows: [{ id: 'web', visibilityState: 'visible', url: ORIGIN + '/v2/' }] });
    await Promise.all(worker.dispatchInstall());
    const cache = worker.cacheStore.get('av-v2-' + V2_REV)!;
    if (path === list) cache.set(path, new Response('{bad'));
    else expect(cache.delete(path)).toBe(true);
    worker.fetchSpy.mockClear();
    expect(await shellReady(worker)).toBe(false);
    expect(worker.fetchSpy).not.toHaveBeenCalled();
    skew = true;
    expect(await shellReady(worker, true)).toBe(false);
    expect(worker.fetchSpy.mock.calls.map(([url]) => url)).toEqual([list]);
    expect(cache.has('/v2/index.html')).toBe(true);
    skew = false;
    worker.fetchSpy.mockClear();
    expect(await shellReady(worker, true)).toBe(true);
    expect(worker.fetchSpy.mock.calls.map(([url]) => url)).toEqual(path === list ? [list] : [list, manifest]);
    offline = true;
    expect(await shellReady(worker)).toBe(true);
    expect(await (await worker.dispatchFetch(new Request(ORIGIN + manifest)).response!).text()).toBe(V2_MANIFEST);
  });

  it.each(['/boot-error.js', '/launches.html'])('repairs an evicted %s only when the bytes match its installed revision', async path => {
    const installed = 'installed', revision = createHash('sha256').update(installed).digest('hex').slice(0, 16);
    const key = path + '?__WB_REVISION__=' + revision, page = { url: path, revision };
    let body = installed;
    const worker = await bootWorker(v2Server({
      manifestUrls: [...V2_URLS, path],
      onFetch: url => url === path ? new Response(body) : undefined
    }), path === '/boot-error.js' ? {
      v2Rev: V2_REV, pages: [page], windows: [{ id: 'web', visibilityState: 'visible', url: ORIGIN + '/v2/' }]
    } : { pages: [{ url: '/v2/index.html', revision: V2_REV }, page] });
    await Promise.all(worker.dispatchInstall());
    const shell = worker.cacheStore.get('av-shell-v1')!;
    expect(shell.delete(key)).toBe(true);
    worker.fetchSpy.mockClear();
    expect(await shellReady(worker)).toBe(false);
    expect(worker.fetchSpy).not.toHaveBeenCalled();
    body = 'another release';
    expect(await shellReady(worker, true)).toBe(false);
    expect(shell.has(key)).toBe(false);
    body = installed;
    expect(await shellReady(worker, true)).toBe(true);
    expect(await shell.get(key)!.clone().text()).toBe(installed);
    expect(shell.has(path)).toBe(false);
    expect(await shellReady(worker)).toBe(true);
    expect(worker.fetchSpy.mock.calls.map(([url]) => url)).toEqual([path, path]);
  });

  it.each([false, true])('detects an evicted lazy file and repairs it alone on demand (v2 front: %s)', async front => {
    const chunk = '/assets/w-lazy.js';
    const worker = await bootWorker(v2Server(), front ? {
      pages: [{ url: '/v2/index.html', revision: V2_REV }], assets: [chunk]
    } : { v2Rev: V2_REV, windows: [{ id: 'web', visibilityState: 'visible', url: ORIGIN + '/v2/' }] });
    await Promise.all(worker.dispatchInstall());
    expect(await shellReady(worker)).toBe(true);
    worker.fetchSpy.mockClear();
    expect(worker.cacheStore.get(front ? 'av-shell-v1' : 'av-v2-' + V2_REV)!.delete(chunk)).toBe(true);
    expect(await shellReady(worker)).toBe(false);
    expect(worker.fetchSpy).not.toHaveBeenCalled();
    expect(await shellReady(worker, true)).toBe(true);
    expect(worker.fetchSpy).toHaveBeenCalledExactlyOnceWith(chunk);
    expect(await shellReady(worker)).toBe(true);
    expect(await (await worker.dispatchFetch(new Request(ORIGIN + chunk)).response!).text()).toBe(V2_LAZY);
  });

  it('FRONT=v1 with V2: coalesces concurrent /v2/ navigations into a single precache sync', async () => {
    let releaseManifest!: () => void;
    const manifestGate = new Promise<void>(resolve => { releaseManifest = resolve; });
    const fetched: string[] = [];
    const harness = await bootWorker(v2Server({
      onFetch: async path => {
        fetched.push(path);
        if (path === '/v2/precache.json') await manifestGate;
        return undefined;
      }
    }), { v2Rev: V2_REV });

    const nav1 = harness.dispatchFetch(navigateRequest('/v2/'));
    const nav2 = harness.dispatchFetch(navigateRequest('/v2/'));
    await Promise.all([nav1.response, nav2.response]);
    releaseManifest();
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all([...nav1.waitUntil, ...nav2.waitUntil]);

    expect(fetched.filter(p => p === '/v2/precache.json')).toHaveLength(1);
    expect(fetched.filter(p => p === '/assets/w-lazy.js')).toHaveLength(1);
    expect(harness.cacheStore.has(`av-v2-${V2_REV}`)).toBe(true);
  });

  it('FRONT=v1 with V2: /sw-off.json firing mid-sync aborts in-flight fetches and leaves zero av-v2-* caches', async () => {
    let aborted = false;
    let lazyStarted!: () => void;
    const lazyReady = new Promise<void>(resolve => { lazyStarted = resolve; });
    const harness = await bootWorker(v2Server({
      swOff: () => true,
      onFetch: (path, init) => {
        if (path !== '/assets/w-lazy.js') return undefined;
        lazyStarted();
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('aborted', 'AbortError')); });
        });
      }
    }), { v2Rev: V2_REV });

    const nav = harness.dispatchFetch(navigateRequest('/v2/'));
    await nav.response;
    await lazyReady;
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(nav.waitUntil);

    expect(aborted).toBe(true);
    expect(harness.unregisterSpy).toHaveBeenCalledOnce();
    expect([...harness.cacheStore.keys()].filter(k => k.startsWith('av-'))).toEqual([]);
  });

  it('FRONT=v1 with V2: rejects malformed or cross-origin manifest URLs without fetching and rejects /v2/index.html redirected to /', async () => {
    const evilUrl = 'https://evil.test/assets/x.js';
    const fetchedBad: string[] = [];
    const badManifest = await bootWorker(v2Server({
      manifestUrls: [...V2_URLS, evilUrl],
      onFetch: path => { fetchedBad.push(path); return undefined; }
    }), { v2Rev: V2_REV, windows: [{ id: 'v2-app', visibilityState: 'visible', url: `${ORIGIN}/v2/` }] });
    await expect(Promise.all(badManifest.dispatchInstall())).rejects.toBeDefined();
    expect(badManifest.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);
    expect(fetchedBad).toEqual(['/v2/precache.json']);

    const redirectedToRoot = await bootWorker(v2Server({
      redirectShellTo: `${ORIGIN}/`
    }), { v2Rev: V2_REV, windows: [{ id: 'v2-app', visibilityState: 'visible', url: `${ORIGIN}/v2/` }] });
    await expect(Promise.all(redirectedToRoot.dispatchInstall())).rejects.toBeDefined();
    expect(redirectedToRoot.cacheStore.has(`av-v2-${V2_REV}`)).toBe(false);
  });

  it('FRONT=v1 with V2 build failed: purges all av-v2-* caches on activate and lets /v2/ hit the 302 redirect', async () => {
    const harness = await bootWorker(v2Server(), {
      v2Rev: '',
      cacheNames: ['av-shell-v1', 'av-v2-stale123', 'av-v2-older456', 'av-build-a', 'other-cache']
    });
    await Promise.all(harness.dispatchActivate());
    expect(await shellReady(harness)).toBe(false);
    expect(harness.deletedCaches.sort()).toEqual(['av-v2-older456', 'av-v2-stale123']);
    expect(harness.cacheStore.has('av-shell-v1')).toBe(true);

    for (const path of ['/v2', '/v2/']) {
      const nav = harness.dispatchFetch(navigateRequest(path));
      expect(nav.response).toBeUndefined();
      expect(nav.waitUntil).toHaveLength(1);
    }
  });

  it('FRONT=v2: purges leftover av-v2-* caches on activate and serves /v2/ home-screen app offline from precache', async () => {
    let offline = false;
    const harness = await bootWorker(v2Server({ offline: () => offline }), {
      pages: ['/v2/index.html', '/v2/manifest.webmanifest'].map(url => ({ url, revision: V2_REV })),
      assets: ['/assets/w-entry.js'],
      cacheNames: ['av-shell-v1', 'av-v2-fromv100', 'other-cache']
    });
    await Promise.all(harness.dispatchInstall());
    await Promise.all(harness.dispatchActivate());
    offline = true;
    expect(await shellReady(harness)).toBe(true);
    expect(harness.deletedCaches).toEqual(['av-v2-fromv100']);

    for (const path of ['/v2', '/v2/', '/v2/index.html']) {
      expect(await (await harness.dispatchFetch(navigateRequest(path)).response!).text()).toBe(V2_SHELL);
    }
    expect(await (await harness.dispatchFetch(new Request(`${ORIGIN}/v2/manifest.webmanifest`)).response!).text()).toBe(V2_MANIFEST);
    expect(await (await harness.dispatchFetch(new Request(`${ORIGIN}/assets/w-entry.js`)).response!).text()).toBe(V2_ENTRY);
  });

  it('rollback FRONT=v2 -> v1: hydrates /v2/ for an open installed app and clears all av-v2-* on /sw-off.json', async () => {
    let offline = false;
    let swOff = false;
    const harness = await bootWorker(v2Server({ offline: () => offline, manifestRev: 'roll0001', swOff: () => swOff }), {
      v2Rev: 'roll0001',
      cacheNames: ['av-shell-v1', 'av-build-a', 'other-cache'],
      windows: [{ id: 'v2-home', visibilityState: 'visible', url: `${ORIGIN}/v2/` }]
    });
    await Promise.all(harness.dispatchInstall());
    await Promise.all(harness.dispatchActivate());
    expect(harness.cacheStore.has('av-v2-roll0001')).toBe(true);
    // V1 stays on / and V2 stays offline on /v2/.
    offline = true;
    expect(await (await harness.dispatchFetch(navigateRequest('/')).response!).text()).toBe(OLD_SHELL);
    expect(await (await harness.dispatchFetch(navigateRequest('/v2/')).response!).text()).toBe(V2_SHELL);

    // /sw-off.json kills worker and deletes av-v2-* alongside all av-* caches.
    offline = false;
    swOff = true;
    const nav = harness.dispatchFetch(navigateRequest('/v2/'));
    expect(await (await nav.response!).text()).toBe(V2_SHELL);
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all(nav.waitUntil);
    expect(harness.unregisterSpy).toHaveBeenCalledOnce();
    expect(harness.deletedCaches.sort()).toEqual(['av-build-a', 'av-shell-v1', 'av-v2-roll0001']);
    expect(harness.cacheStore.has('other-cache')).toBe(true);
    expect(harness.dispatchFetch(navigateRequest('/v2/')).response).toBeUndefined();
  });

  it('opens /v1/?… from the stored shell with v1 in front and leaves it to the network once /v2/index.html is stored', async () => {
    const v1Front = await bootWorker(async () => { throw new TypeError('offline'); }, { v2Rev: V2_REV });
    for (const path of ['/v1', '/v1/', '/v1/?model=gfs&run=20261230T102652Z-1']) {
      const nav = v1Front.dispatchFetch(navigateRequest(path));
      expect(await (await nav.response!).text()).toBe(OLD_SHELL);
    }

    const v2Front = await bootWorker(async input => input === '/sw-off.json' ? Response.json({ off: false }) : new Response('live-v1'), {
      pages: [{ url: '/index.html', revision: V2_REV }, LAUNCH_PAGE, { url: '/v2/index.html', revision: V2_REV }]
    });
    for (const path of ['/v1', '/v1/', '/v1/?model=gfs&run=20261230T102652Z-1']) {
      const nav = v2Front.dispatchFetch(navigateRequest(path));
      expect(nav.response).toBeUndefined();
      expect(nav.waitUntil).toHaveLength(1);
    }
  });
});

describe('held launches and airspace across shell updates (#1932)', () => {
  it('serves held launches and airspace offline for a newer shell version, prefers network online, and skips no-store requests', async () => {
    const { TILE_FORMAT } = await import('@av/contracts/airspace');
    const { openPackStore } = await import('@av/packs/store');
    const db = await openPackStore();
    await db.put('packs', {
      id: 'alps',
      name: 'Alps',
      bounds: [6, 45, 7, 46],
      detail: [],
      whole: true,
      map: true,
      siteVersion: 'aaaaaaaaaaaa',
      airspaceTag: 'airspace-2026-12-01-1',
      airspaceFormat: TILE_FORMAT,
      createdAt: 0,
      builds: []
    });
    db.close();

    let offline = false;
    const harness = await bootWorker(async input => {
      if (offline) throw new TypeError('Failed to fetch');
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return new Response(`live:${new URL(url, ORIGIN).pathname}`);
    }, {
      caches: {
        'av-assets-v1': {
          '/sites/aaaaaaaaaaaa/856.json': 'held-site-a',
          '/airspace/airspace-2026-12-01-1/7/66/45.pbf': 'held-air-a'
        }
      }
    });

    // Online: new shell gets its own files.
    const liveSite = await harness.dispatchFetch(new Request(`${ORIGIN}/sites/bbbbbbbbbbbb/856.json`)).response!;
    expect(await liveSite.text()).toBe('live:/sites/bbbbbbbbbbbb/856.json');
    const liveAir = await harness.dispatchFetch(new Request(`${ORIGIN}/airspace/airspace-2026-12-20-1/7/66/45.pbf`)).response!;
    expect(await liveAir.text()).toBe('live:/airspace/airspace-2026-12-20-1/7/66/45.pbf');

    // Offline: new shell reads held files from the previous version.
    offline = true;
    const offSite = await harness.dispatchFetch(new Request(`${ORIGIN}/sites/bbbbbbbbbbbb/856.json`)).response!;
    expect(await offSite.text()).toBe('held-site-a');
    const offAir = await harness.dispatchFetch(new Request(`${ORIGIN}/airspace/airspace-2026-12-20-1/7/66/45.pbf`)).response!;
    expect(await offAir.text()).toBe('held-air-a');

    // Downloader requests with cache: 'no-store' bypass the worker.
    const noStore = new Request(`${ORIGIN}/sites/bbbbbbbbbbbb/856.json`, { cache: 'no-store' });
    expect(harness.dispatchFetch(noStore).response).toBeUndefined();
  });
});
