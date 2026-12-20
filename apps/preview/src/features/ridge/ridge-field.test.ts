import { describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { STABLE_LOST } from './ridge-rules';
import type { RidgeJob, RidgeReply } from './ridge.worker';

const protocol = vi.hoisted(() => ({ load: null as null | ((request: { url: string }, controller: AbortController) => Promise<{ data: unknown }>) }));
vi.mock('maplibre-gl', () => ({ addProtocol: (_: string, load: typeof protocol.load) => { protocol.load = load; } }));
const { installRidgeField, responseTiles } = await import('./ridge-field');

const N10 = 1024, half = N10 * N10 / 8;
/** A manifest with every tile built and the ones in `stored` stored. */
async function manifest(stored: readonly [number, number][]): Promise<ArrayBuffer> {
  const planes = new Uint8Array(2 * half).fill(255, 0, half);
  for (const [x, y] of stored) planes[half + ((y * N10 + x) >> 3)]! |= 1 << (x & 7);
  const body = new Uint8Array(await new Response(new Blob([planes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  const out = new Uint8Array(32 + body.length);
  out.set([65, 86, 82, 77, 1]); out.set(body, 32);
  return out.buffer;
}

function harness(stored: readonly [number, number][], { styleReady = true, workerError = false as boolean | (() => boolean), fieldError = false as boolean | (() => boolean), deferWorker = false } = {}) {
  const build = fixtureBuild(), frames = build.manifest.frames.map(f => f.id);
  const frame = signal<string | null>(frames[0]!), active = signal(true), jobs: RidgeJob[] = [];
  let resolveWind: (value: 'ready') => void = () => {};
  const windReady = new Promise<'ready'>(resolve => { resolveWind = resolve; });
  const worker = { postMessage(job: RidgeJob) { jobs.push(job); if (deferWorker) return; queueMicrotask(() => worker.onmessage?.({ data: ((typeof workerError === 'function' ? workerError() : workerError) ? { id: job.id, error: 'boom' } : { id: job.id, image: { close() {} } as unknown as ImageBitmap }) satisfies RidgeReply } as MessageEvent)); }, onmessage: null as null | ((event: MessageEvent) => void), terminate() {} };
  const map = {
    getBounds: () => ({ getWest: () => -10, getSouth: () => 40, getEast: () => 10, getNorth: () => 50 }), getZoom: () => 10, getCenter: () => ({ lng: 0, lat: 45 }),
    getSource: () => sources.length ? { setTiles(tiles: string[]) { sources.push(tiles[0]!); } } : undefined, addSource() { if (!styleReady) throw new Error('Style is not done loading'); sources.push('ridge'); },
    addLayer() {}, getLayer: () => undefined, removeLayer() {}, removeSource() {}, getStyle: () => ({ layers: [] }),
    on(event: string, listener: () => void) { if (event === 'style.load') styleLoad = listener; }, off() {}
  } as unknown as MapLibreMap;
  const failed: boolean[] = [], sources: string[] = [];
  let styleLoad = () => {}, loads = 0, windBroken = false;
  const stop = installRidgeField({
    map, apiBaseUrl: 'https://api.test', ridgeBuild: 'ridge-v2-test', build: signal(build), frame, active,
    wind: { load: () => windBroken ? Promise.reject(new Error('offline')) : windReady, loadHeights: async () => {}, sample: () => ({ u: 6, v: 0, status: 'valid' }) } as never,
    field: { load: async () => { loads++; if (typeof fieldError === 'function' ? fieldError() : fieldError) throw new Error('offline'); return 'unavailable'; } } as never,
    ramp: new Uint8Array(1024), rampTopMps: 5, onFailed: value => failed.push(value),
    fetch: (async () => new Response(await manifest(stored))) as typeof fetch, spawn: () => worker as unknown as Worker
  });
  const key = (id: string) => encodeURIComponent(`${build.manifest.buildId}~${id}`);
  const tile = (z: number, x: number, y: number, id = frame.peek()!) => protocol.load!({ url: `av-ridge://${key(id)}/${z}/${x}/${y}` }, new AbortController());
  return {
    frame, active, frames, jobs, tile, failed, stop, sources, loads: () => loads, failWind: () => { windBroken = true; }, healWind: () => { windBroken = false; }, ready: () => resolveWind('ready'),
    styleLoaded: () => { styleReady = true; styleLoad(); }
  };
}

describe('ridge field', () => {
  it('sends a z9 tile its 2 × 2 response tiles and the ring the wind blows from', async () => {
    // Mid-morning in Japan at the fixture's first hour (00Z), so the lattice is in daylight.
    const test = harness([[896, 404]]);
    const pending = test.tile(9, 448, 202);
    test.ready();
    await pending;
    const job = test.jobs[0]!;
    // A westerly (u > 0): the column west of the tile joins; rows stay.
    expect(job.tiles.map(t => `${t.x}/${t.y}`).sort()).toEqual(['895/404', '895/405', '896/404', '896/405', '897/404', '897/405'].sort());
    expect(job.tiles.find(t => t.x === 896 && t.y === 404)?.state).toBe('stored');
    expect(job.tiles.find(t => t.x === 897 && t.y === 405)?.state).toBe('flat');
    expect(job.base).toBe('https://api.test/v1/terrain/ridge/ridge-v2-test/10');
    test.stop();
  });

  it('paints a tile whose hour changed while it loaded with the hour now shown', async () => {
    const test = harness([]);
    const pending = test.tile(10, 512, 340);
    test.frame.value = test.frames[1]!;
    test.ready();
    expect((await pending).data).not.toBeInstanceOf(ArrayBuffer);
    expect(test.jobs).toHaveLength(1);
    test.stop();
  });

  it('does not mark failed or draw unknown when Ridge turns off while a worker job is in flight', async () => {
    const createImageBitmap = vi.fn(async () => ({ close() {} }));
    vi.stubGlobal('ImageData', class { constructor(readonly data: Uint8ClampedArray) {} });
    vi.stubGlobal('createImageBitmap', createImageBitmap);
    try {
      const test = harness([], { deferWorker: true });
      test.ready();
      const pending = test.tile(10, 512, 340);
      await vi.waitFor(() => expect(test.jobs).toHaveLength(1));
      test.active.value = false;
      const { data } = await pending;
      expect(data).toBeInstanceOf(ArrayBuffer);
      expect(test.failed).toEqual([]);
      expect(createImageBitmap).not.toHaveBeenCalled();
      test.stop();
    } finally { vi.unstubAllGlobals(); }
  });

  it('paints a failed tile unknown and says so until the hour changes', async () => {
    vi.stubGlobal('ImageData', class { constructor(readonly data: Uint8ClampedArray) {} });
    vi.stubGlobal('createImageBitmap', async (data: { data: Uint8ClampedArray }) => ({ pixels: data.data, close() {} }));
    try {
      const test = harness([], { workerError: true });
      test.ready();
      const { data } = await test.tile(10, 512, 340) as { data: { pixels: Uint8ClampedArray } };
      expect(data.pixels[3]).toBeGreaterThan(data.pixels[4 * 3 + 3]!);
      expect(test.failed).toEqual([true]);
      test.frame.value = test.frames[1]!;
      expect(test.failed).toEqual([true, false]);
      test.stop();
    } finally { vi.unstubAllGlobals(); }
  });

  it('says Ridge didn\'t load when the hour\'s gust or stability failed', async () => {
    const test = harness([], { fieldError: true });
    test.ready();
    expect((await test.tile(10, 512, 340)).data).not.toBeInstanceOf(ArrayBuffer);
    expect(test.jobs[0]!.wind.stable.every(value => value === STABLE_LOST)).toBe(true);
    expect(test.failed).toEqual([true]);
    test.stop();
  });

  it('asks for the tiles in view again 30 s after a failed load, and reloads the hour once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      let offline = true;
      const test = harness([], { fieldError: () => offline });
      test.ready();
      await Promise.all([test.tile(10, 512, 340), test.tile(10, 513, 340)]);
      expect(test.loads()).toBe(2);
      expect(test.sources).toHaveLength(1);
      offline = false;
      vi.advanceTimersByTime(29_999);
      expect(test.sources).toHaveLength(1);
      vi.advanceTimersByTime(1);
      // setTiles makes the map ask for every tile in view again.
      expect(test.sources).toHaveLength(2);
      expect(test.failed).toEqual([true]);
      await Promise.all([test.tile(10, 512, 340), test.tile(10, 513, 340)]);
      expect(test.loads()).toBe(4);
      expect(test.failed).toEqual([true, false]);
      test.stop();
    } finally { vi.useRealTimers(); }
  });

  it('keeps saying Ridge didn\'t load while a retry fails again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const test = harness([], { fieldError: true });
      test.ready();
      await test.tile(10, 512, 340);
      vi.advanceTimersByTime(30_000);
      await test.tile(10, 512, 340);
      expect(test.loads()).toBe(4);
      expect(test.failed).toEqual([true]);
      test.stop();
    } finally { vi.useRealTimers(); }
  });

  it('asks again 30 s after a tile failed, and holds the notice until a retry loads whole', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      vi.stubGlobal('ImageData', class { constructor(readonly data: Uint8ClampedArray) {} });
      vi.stubGlobal('createImageBitmap', async () => ({ close() {} }));
      let fail = true;
      const test = harness([], { fieldError: () => fail });
      test.ready();
      await test.tile(10, 512, 340);
      vi.advanceTimersByTime(30_000);
      // The retry's load fails outright (the worker is fine; here the wind source rejects).
      test.failWind();
      await test.tile(10, 512, 340);
      expect(test.failed).toEqual([true]);
      fail = false;
      vi.advanceTimersByTime(30_000);
      test.healWind();
      await test.tile(10, 512, 340);
      expect(test.failed).toEqual([true, false]);
      test.stop();
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('keeps the notice for a failed tile when an unrelated load comes back whole', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('ImageData', class { constructor(readonly data: Uint8ClampedArray) {} });
    vi.stubGlobal('createImageBitmap', async () => ({ close() {} }));
    try {
      let broken = true;
      const test = harness([], { workerError: () => broken });
      test.ready();
      await test.tile(10, 512, 340);
      vi.advanceTimersByTime(30_000);
      broken = false;
      // Japan is outside the loaded box: a whole load of its own.
      await test.tile(10, 896, 404);
      expect(test.failed).toEqual([true]);
      test.stop();
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('drops the retry when the hour changes first', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const test = harness([], { fieldError: true });
      test.ready();
      await test.tile(10, 512, 340);
      test.frame.value = test.frames[1]!;
      const shown = test.sources.length;
      vi.advanceTimersByTime(30_000);
      expect(test.sources).toHaveLength(shown);
      test.stop();
    } finally { vi.useRealTimers(); }
  });

  it('adds the source once the style loads when the map refuses it before', () => {
    const test = harness([], { styleReady: false });
    expect(test.sources).toHaveLength(0);
    test.styleLoaded();
    expect(test.sources).toEqual(['ridge']);
    test.stop();
  });

  it('keeps unwrapped columns across the antimeridian', () => {
    const index = { built: new Uint8Array(half).fill(255), stored: new Uint8Array(half) };
    const u = new Float32Array([6]), v = new Float32Array([0]);
    expect(responseTiles(index, 10, 0, 300, { u, v }).map(t => t.x)).toEqual([-1, 0]);
  });

  it('adds every side some lattice wind blows from, and none for light wind', () => {
    const index = { built: new Uint8Array(half).fill(255), stored: new Uint8Array(half) };
    const ids = (u: number[], v: number[]) => responseTiles(index, 11, 1000, 600, { u: new Float32Array(u), v: new Float32Array(v) }).map(t => `${t.x}/${t.y}`).sort();
    expect(ids([3], [0])).toEqual(['500/300']);
    // z11 tile 1000/600 is the north-west quarter of response tile 500/300 at 60° N, where 10 km is 258 px: winds from
    // west, east and north reach the tiles west, east (2 px past the seam) and north.
    expect(ids([6, -6], [0, -6])).toEqual(['499/299', '499/300', '500/299', '500/300', '501/299', '501/300'].sort());
  });
});
