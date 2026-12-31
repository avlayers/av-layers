/** Budget-eviction recovery (`withXcRoom`) and `laterXc` missing-part tracking tests. */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createForecastRequestScheduler, createPreparationBudget, WindDataCache } from '@av/client';
import { xy } from '@av/pilot';
import { utcDay } from '../../../test/xc.ts';
import { blank } from '../../reading.ts';
import { hasMissingParts } from '../../retry.ts';
import { createLiveFeed } from '../index.ts';
import { RequestCache } from '../requests.ts';
import { withXcRoom, type XcServer } from './tiles.ts';

const NOW = Date.UTC(2026, 7, 13, 12);

afterAll(() => {
  vi.resetModules();
});

function makeServer(budgetBytes: number, fetchImpl: typeof fetch) {
  const budget = createPreparationBudget(budgetBytes);
  const cache = new WindDataCache(budgetBytes, undefined, budget);
  const scheduler = createForecastRequestScheduler({ fetchImpl, budget, maxActive: 4 });
  const requests = new RequestCache();
  const server: XcServer = {
    baseUrl: 'https://example.test',
    request: spec => scheduler.request(spec),
    budget,
    now: () => NOW,
    requestTimeoutMs: 5_000,
    evictCache: () => {
      cache.evictUnreferenced();
    }
  };
  return { server, budget, cache, scheduler, requests };
}

describe('withXcRoom', () => {
  it('evicts unreferenced WindDataCache entries before scheduler admission when budget is exhausted', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array(2048), { status: 200 }));
    const { server, cache, scheduler, requests } = makeServer(128 * 1024, fetchImpl as unknown as typeof fetch);
    try {
      expect(cache.seedReady('https://example.test/wind/1', new Uint8Array(120 * 1024), Date.now() + 60_000)).toBe(
        true
      );
      /* Only 8 KiB free (< 16 KiB scheduler minimum): without pre-admission eviction, request() would stall */
      const { signal } = new AbortController();
      const buf = await withXcRoom(server, requests, 'foreground', signal, async () => {
        const handle = server.request({
          url: 'https://example.test/xc/0/0/0.bin',
          kind: 'raster',
          priority: 'foreground',
          maxResponseBytes: 4096
        });
        const response = await handle.response;
        return response.arrayBuffer();
      });
      expect(buf.byteLength).toBe(2048);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      scheduler.dispose();
      cache.clear();
      requests.dispose();
    }
  });

  it('reclaims idle WindDataCache entries mid-stream without retrying the fetch', async () => {
    const payload = new Uint8Array(100 * 1024);
    const fetchImpl = vi.fn(
      async () =>
        new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) }
        })
    );
    const { server, cache, scheduler, requests } = makeServer(200 * 1024, fetchImpl as unknown as typeof fetch);
    try {
      /* 80 KiB free (>= 64 KiB pre-reserve, < 100 KiB response): lease.resize() reclaims idle tiles inline */
      expect(cache.seedReady('https://example.test/wind/2', new Uint8Array(120 * 1024), Date.now() + 60_000)).toBe(
        true
      );
      const { signal } = new AbortController();
      const buf = await withXcRoom(server, requests, 'foreground', signal, async () => {
        const handle = server.request({
          url: 'https://example.test/xc/5/17/11.bin',
          kind: 'raster',
          priority: 'foreground',
          maxResponseBytes: 128 * 1024
        });
        const response = await handle.response;
        return response.arrayBuffer();
      });
      expect(buf.byteLength).toBe(payload.byteLength);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      scheduler.dispose();
      cache.clear();
      requests.dispose();
    }
  });

  it('recovers from mid-stream ForecastCapacityError by clearing hidden RequestCache entries and retrying once', async () => {
    const payload = new Uint8Array(100 * 1024);
    const fetchImpl = vi.fn(
      async () =>
        new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.byteLength) }
        })
    );
    const { server, budget, cache, scheduler, requests } = makeServer(200 * 1024, fetchImpl as unknown as typeof fetch);
    try {
      /* Hidden RequestCache entry holds a 120 KiB lease; only clearHidden() releases it on retry */
      const lease = budget.reserve('wind-answer', 120 * 1024)!;
      requests.read('wind', 'hidden', async () => lease, { release: l => l.release() });
      await vi.waitFor(() => expect(requests.known('wind', 'hidden')?.state).toBe('ready'));
      requests.beginDraw();
      requests.endDraw();
      expect(budget.used).toBe(120 * 1024);
      const { signal } = new AbortController();
      const buf = await withXcRoom(server, requests, 'foreground', signal, async () => {
        const handle = server.request({
          url: 'https://example.test/xc/5/17/11.bin',
          kind: 'raster',
          priority: 'foreground',
          maxResponseBytes: 128 * 1024
        });
        const response = await handle.response;
        return response.arrayBuffer();
      });
      expect(buf.byteLength).toBe(payload.byteLength);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      scheduler.dispose();
      cache.clear();
      requests.dispose();
    }
  });
});

describe('laterXc missing-part recovery', () => {
  it('keeps hasMissingParts() true across retry() until chunk reload succeeds, and clears on dispose()', async () => {
    const [cx, cy] = xy(47, 12);
    const box = [cx - 5000, cy - 5000, cx + 5000, cy + 5000] as const;
    const opts = { shape: 'open', window: 'hour', polar: 'pg-sport' } as const;
    let attempts = 0;
    const loadXc = vi.fn(async () => {
      attempts++;
      if (attempts === 1) throw new Error('chunk 404');
      return import('./index.ts');
    });
    const fetchImpl = vi.fn(async () => new Response('[]', { status: 200 }));
    const live = createLiveFeed({
      api: 'https://example.test',
      fetch: fetchImpl as unknown as typeof fetch,
      loadXc
    });
    try {
      live.xc(opts, NOW, box, { model: null }, utcDay(NOW));
      await vi.waitFor(() => {
        expect(live.xc(opts, NOW, box, { model: null }, utcDay(NOW))).toEqual(blank('failed'));
      });
      expect(hasMissingParts()).toBe(true);
      /* Calling retry() before XC is mounted again must NOT clear hasMissingParts() */
      live.retry();
      expect(hasMissingParts()).toBe(true);
      /* Mounting XC again retries loadXc and clears hasMissingParts() once resolved */
      live.xc(opts, NOW, box, { model: null }, utcDay(NOW));
      await vi.waitFor(() => {
        expect(hasMissingParts()).toBe(false);
      });
      expect(loadXc).toHaveBeenCalledTimes(2);
      await live.zoned;
    } finally {
      live.dispose();
    }

    const failForever = vi.fn(async () => {
      throw new Error('chunk gone');
    });
    const live2 = createLiveFeed({
      api: 'https://example.test',
      fetch: fetchImpl as unknown as typeof fetch,
      loadXc: failForever
    });
    try {
      live2.xc(opts, NOW, box, { model: null }, utcDay(NOW));
      await vi.waitFor(() => {
        expect(hasMissingParts()).toBe(true);
      });
      await live2.zoned;
    } finally {
      live2.dispose();
    }
    expect(hasMissingParts()).toBe(false);
  });

  it('dispose() aborts in-flight renewals, settles zoned cleanly, and leaves zero timers or post-dispose callbacks', async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const fetchImpl = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal);
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error), { once: true });
        });
      });
      const live = createLiveFeed({
        api: 'https://example.test',
        fetch: fetchImpl as unknown as typeof fetch
      });
      const listener = vi.fn();
      live.subscribe(listener);
      /* Trigger an in-flight catalog/renewal request */
      live.retry();
      await Promise.resolve();
      await Promise.resolve();
      expect(signals.length).toBeGreaterThan(0);

      listener.mockClear();
      live.dispose();
      await expect(live.zoned).resolves.toBeUndefined();
      expect(signals.every(signal => signal.aborted)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);

      /* Post-dispose renew/retry must not schedule timers or fire callbacks */
      live.renew();
      live.retry();
      await vi.advanceTimersByTimeAsync(60_000);
      expect([listener.mock.calls.length, vi.getTimerCount(), hasMissingParts()]).toEqual([0, 0, false]);
    } finally {
      vi.useRealTimers();
    }
  });
});
