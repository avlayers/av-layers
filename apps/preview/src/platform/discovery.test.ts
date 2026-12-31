// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { DEVICE_HEADER, deviceMiss, MISS_HEADER, PACK_CHANNEL } from '@av/packs/reply';
import { discoveryFetch, windDetailMissed } from './discovery';

afterEach(() => { vi.useRealTimers(); });

it('answers a chunk the device lacked again without asking, for 30 s or until the network is back', async () => {
  vi.useFakeTimers();
  const url = 'https://api.test/v1/models/gfs/runs/b/data/f/overview-2/7';
  let held = false;
  const asked = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/latest') ? new Response('{}') : held ? new Response('bytes') : deviceMiss());
  vi.stubGlobal('fetch', asked);
  expect((await discoveryFetch(url)).status).toBe(404);
  const again = await discoveryFetch(url);
  expect([again.status, again.headers.has(MISS_HEADER), asked.mock.calls.length]).toEqual([404, true, 1]);
  expect(windDetailMissed('b')).toBe(false);
  await discoveryFetch('https://api.test/v1/models/gfs/runs/b/data/f/wind/3-6');
  expect([windDetailMissed('b'), windDetailMissed('c')]).toEqual([true, false]);
  held = true;
  vi.advanceTimersByTime(30_001);
  expect(await (await discoveryFetch(url)).text()).toBe('bytes');
  // The `online` event and an API discovery answer each end it.
  held = false; await discoveryFetch(url); held = true;
  dispatchEvent(new Event('online'));
  expect((await discoveryFetch(url)).status).toBe(200);
  held = false; await discoveryFetch(url); held = true;
  await discoveryFetch('https://api.test/v1/models/gfs/latest');
  expect((await discoveryFetch(url)).status).toBe(200);
  // The API's own 404 is asked for each time.
  const api = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', api);
  await discoveryFetch(`${url}0`); await discoveryFetch(`${url}0`);
  expect(api).toHaveBeenCalledTimes(2);
});

it('handles Request inputs and rejects replays when init.signal or Request.signal is already aborted', async () => {
  const url = 'https://api.test/v1/models/gfs/runs/req/data/f/overview-2/1';
  const asked = vi.fn(async () => deviceMiss());
  vi.stubGlobal('fetch', asked);
  expect((await discoveryFetch(new Request(url))).status).toBe(404);
  expect((await discoveryFetch(new Request(url))).headers.has(MISS_HEADER)).toBe(true);
  expect(asked).toHaveBeenCalledTimes(1);

  const initAbort = new AbortController();
  initAbort.abort(new Error('init-aborted'));
  await expect(discoveryFetch(url, { signal: initAbort.signal })).rejects.toThrow('init-aborted');

  const reqAbort = new AbortController();
  reqAbort.abort(new Error('req-aborted'));
  await expect(discoveryFetch(new Request(url, { signal: reqAbort.signal }))).rejects.toThrow('req-aborted');
  expect(asked).toHaveBeenCalledTimes(1);
});

it('keeps missed chunks cached when discovery is answered by the device', async () => {
  const url = 'https://api.test/v1/models/gfs/runs/dev/data/f/overview-2/2';
  const asked = vi.fn(async (input: RequestInfo | URL) => {
    const target = input instanceof Request ? input.url : String(input);
    if (target.endsWith('/latest')) return new Response('{}', { headers: { [DEVICE_HEADER]: '1' } });
    if (target.endsWith('/catalog')) return deviceMiss();
    return deviceMiss();
  });
  vi.stubGlobal('fetch', asked);
  await discoveryFetch(url);
  expect(asked).toHaveBeenCalledTimes(1);

  await discoveryFetch('https://api.test/v1/models/gfs/latest');
  await discoveryFetch(url);
  expect(asked).toHaveBeenCalledTimes(2);

  await discoveryFetch('https://api.test/v1/catalog');
  await discoveryFetch(url);
  expect(asked).toHaveBeenCalledTimes(3);
});

it('clears missed chunks when a pack change arrives on BroadcastChannel', async () => {
  vi.resetModules();
  const channels = new Map<string, Set<{ onmessage: ((event: MessageEvent) => void) | null }>>();
  class FakeBroadcastChannel {
    readonly name: string;
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(name: string) {
      this.name = name;
      const peers = channels.get(name) ?? new Set();
      peers.add(this);
      channels.set(name, peers);
    }
    postMessage(data: unknown) {
      for (const peer of channels.get(this.name) ?? []) if (peer !== this) peer.onmessage?.({ data } as MessageEvent);
    }
    close() { channels.get(this.name)?.delete(this); }
  }
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  const mod = await import('./discovery');
  const url = 'https://api.test/v1/models/gfs/runs/pack/data/f/overview-2/3';
  let held = false;
  const asked = vi.fn(async () => held ? new Response('bytes') : deviceMiss());
  vi.stubGlobal('fetch', asked);

  expect((await mod.discoveryFetch(url)).status).toBe(404);
  expect((await mod.discoveryFetch(url)).status).toBe(404);
  expect(asked).toHaveBeenCalledTimes(1);

  held = true;
  const sender = new FakeBroadcastChannel(PACK_CHANNEL);
  sender.postMessage('changed');
  sender.close();

  expect(await (await mod.discoveryFetch(url)).text()).toBe('bytes');
  expect(asked).toHaveBeenCalledTimes(2);
});

it('evicts cached misses once the table reaches 1024 entries', async () => {
  vi.resetModules();
  const mod = await import('./discovery');
  const asked = vi.fn(async () => deviceMiss());
  vi.stubGlobal('fetch', asked);

  const base = 'https://api.test/v1/models/gfs/runs/cap/data/f/overview-2/';
  for (let i = 0; i < 1024; i++) await mod.discoveryFetch(`${base}${i}`);
  expect(asked).toHaveBeenCalledTimes(1024);

  // Adding the 1025th entry clears the previous 1024 and stores the new one.
  await mod.discoveryFetch(`${base}1024`);
  expect(asked).toHaveBeenCalledTimes(1025);

  // The newly added entry is still cached; an evicted entry must be fetched again.
  await mod.discoveryFetch(`${base}1024`);
  expect(asked).toHaveBeenCalledTimes(1025);
  await mod.discoveryFetch(`${base}0`);
  expect(asked).toHaveBeenCalledTimes(1026);
});
