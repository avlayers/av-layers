// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { deviceMiss, discoveryFetch, MISS_HEADER, windDetailMissed } from './discovery';

it('answers a chunk the device lacked again without asking, for 30 s or until the network is back', async () => {
  vi.useFakeTimers();
  const url = 'https://api.test/v1/models/gfs/runs/b/data/f/overview-2/7';
  let held = false;
  const asked = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/latest') ? new Response('{}') : held ? new Response('bytes') : deviceMiss());
  vi.stubGlobal('fetch', asked);
  try {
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
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});
