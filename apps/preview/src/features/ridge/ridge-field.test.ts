import { waitFor } from '~tests/wait-for.js';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { computed, signal } from '@preact/signals';
import { createForecastRequestScheduler, createPreparationBudget, WindDataCache, type PinnedBuild } from '@av/client';
import { STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { STABLE_NONE, STABLE_SHIFT, STABLE_STRONG, STABLE_UNKNOWN } from '@av/contracts/wind-data';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { tileLat } from '../map/mercator';
import { installRidgeField } from './ridge-field';
import { RIDGE_BUILD, RIDGE_DETAIL_BUILD } from './ridge-release';
import { HATCH, hatchIndex, RidgeState, STABLE_LOST } from './ridge-rules';
import { readRidgeManifest, responseTiles } from './ridge-tile';
import type { RidgeBytes, RidgeJob, RidgeReply } from './ridge.worker';

vi.mock('./ridge-release', async original => ({
  ...await original<typeof import('./ridge-release')>(), RIDGE_DETAIL_BUILD: 'ridge-v3-fa356a37-20261220T000000Z'
}));

const N10 = 1024, half = N10 * N10 / 8;
/** A manifest with every tile built and the ones in `stored` stored. */
async function manifest(stored: readonly [number, number][], detail = false): Promise<ArrayBuffer> {
  const side = detail ? 2048 : N10, half = side * side / 8;
  const planes = new Uint8Array(2 * half).fill(255, 0, half);
  for (const [x, y] of stored) planes[half + ((y * side + x) >> 3)]! |= 1 << (x & 7);
  const body = new Uint8Array(await new Response(new Blob([planes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  const out = new Uint8Array(32 + body.length);
  out.set([65, 86, 82, 77, 1]);
  out.set(new TextEncoder().encode(detail ? 'ridge-v3' : 'ridge-v2'), 5);
  out.set([0xfa, 0x35, 0x6a, 0x37, detail ? 11 : 10, 0, side >> 8], 13);
  out.set(body, 32);
  return out.buffer;
}

type Options = Parameters<typeof installRidgeField>[0];
type Sent = RidgeJob | RidgeBytes | null;
type Upload = { image: ImageData; coordinates: [number, number][] };
const forecast = fixtureBuild(), [a, b, c, d] = forecast.manifest.frames.slice(4).map(f => f.id);
const lon = (column: number) => column / N10 * 360 - 180;
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.parse(forecast.manifest.createdAt) });
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function harness({ strides = [], zoom = 10, style = true, cloud = STABLE_NONE << STABLE_SHIFT, layer = true, thread, fetchTerrain }: {
  layer?: boolean; strides?: (number | null)[];
  fetchTerrain?: typeof fetch; zoom?: number; style?: boolean; cloud?: number | 'lost' | 'empty' | 'absent'; thread?(data: Sent): void;
} = {}) {
  const build = signal<PinnedBuild | null>(forecast), frame = signal<string | null>(b), active = signal(layer), hatches = signal(false);
  const preferred = signal<readonly string[]>([]);
  const point = signal<{ lat: number; lon: number } | null>(null), onPoint = vi.fn<Options['onPoint']>();
  const matching = signal(true);
  // Centre half of the builder's golden terrain tile, at 18Z in daylight.
  const camera = { column: 100, zoom, half: 0.25, aspect: 1 }, listeners = new Map<string, () => void>();
  const uploads: Upload[] = [], source = { updateImage: (image: Upload) => uploads.push(image) };
  let mounted = false;
  const addLayer = vi.fn(), fire = (event: string) => listeners.get(event)?.();
  const map = {
    getZoom: () => camera.zoom, setPaintProperty: vi.fn(),
    getBounds: () => ({ getWest: () => lon(camera.column + 0.5 - camera.half), getEast: () => lon(camera.column + 0.5 + camera.half),
      getSouth: () => tileLat(368.5 + camera.half / camera.aspect, N10), getNorth: () => tileLat(368.5 - camera.half / camera.aspect, N10) }),
    on: (event: string, handler: () => void) => listeners.set(event, handler),
    off: (event: string, handler: () => void) => { if (listeners.get(event) === handler) listeners.delete(event); },
    getLayer: (id: string) => id === 'av-ridge' && mounted,
    getSource: () => mounted ? source : undefined,
    addSource() { if (!style) throw new Error('Style loading'); mounted = true; },
    removeSource() { mounted = false; }, addLayer, removeLayer() {}
  };
  const jobs: RidgeJob[] = [], sent: RidgeBytes[] = [], cancel = vi.fn();
  const worker = {
    postMessage(data: Sent) {
      if (!data) cancel(); else if ('path' in data) sent.push(data); else jobs.push(data);
      thread?.(data);
    },
    onmessage(_event: { data: RidgeReply }) {}, onerror() {}, terminate: vi.fn()
  };
  const receive = (data: RidgeReply) => worker.onmessage({ data });
  const finish = (job = jobs.at(-1)!, partial = false, terrainReady = true, fields: Partial<RidgeReply> = {}) => {
    const image = { width: job.width, height: job.height, data: new Uint8ClampedArray(job.width * job.height) };
    image.data[0] = job.id;
    image.data[1] = hatchIndex(RidgeState.Lee);
    receive({ id: job.id, image, partial, terrainReady, ...fields });
    return job.id;
  };
  const budget = createPreparationBudget(128 << 20, { foregroundReserveBytes: 24 << 20 });
  const fetchImpl = vi.fn<typeof fetch>(fetchTerrain), scheduler = createForecastRequestScheduler({ budget, fetchImpl });
  const request = vi.fn(scheduler.request), onFailed = vi.fn(), onReady = vi.fn<Options['onReady']>(), onDisplay = vi.fn<Options['onDisplay']>();
  const release = vi.fn(), dispose = vi.fn(), heights = vi.fn(async () => {});
  const load = vi.fn<ReturnType<Options['wind']>['load']>(async () => 'ready');
  const wind = vi.fn<Options['wind']>(() => ({
    overviewStride: strides.shift() ?? null, load, loadHeights: heights, dispose, sample: (_lat, _lon, height) => ({ status: 'valid', u: height === 'surface' ? 5 : 8, v: 0 })
  }));
  const field = vi.fn<Options['field']['load']>(async ({ build, frame, layer }) => {
    const stability = layer === 'surface-lcl-msl';
    if (stability && cloud === 'lost') throw new Error('offline');
    if (stability && cloud === 'absent') return 'unavailable';
    const width = stability && cloud === 'empty' ? 0 : 90, height = 46, count = width * height;
    return { buildId: build.manifest.buildId, frame, layer, scale: 10, offset: 0, stride: 16, originX: 0, originY: 0, width, height,
      bytes: 3 * count, values: new Uint16Array(count).fill(100), flags: new Uint8Array(count).fill(stability ? Number(cloud) : STATUS_VALID), release };
  });
  const ramp = new Uint8Array(1024).fill(255);
  for (let i = 0; i < 12; i++) ramp[4 * i] = i;
  const stop = installRidgeField({
    map: map as unknown as MapLibreMap, build, frame, active, hatches, preferred, wind, field: { load: field }, onReady, onFailed, onDisplay, point, onPoint,
    pointFrame: computed(() => matching.value ? frame.value : null),
    services: { preparationBudget: budget, mapSource: { baseUrl: 'https://api.test', request, budget, cache: new WindDataCache(), fetchImpl: scheduler.fetch, coalesceSpans: true } },
    spawn: () => worker as unknown as Worker, ramp, rampTopMps: 5
  });
  onTestFinished(() => { stop(); scheduler.dispose(); });
  return { build, frame, active, hatches, preferred, wind, field, load, heights, release, dispose, onReady, onFailed, budget, fetchImpl, request, point, onPoint,
    camera, fire, listeners, uploads, addLayer, resampling: map.setPaintProperty, onDisplay, mounted: () => mounted, restyle() { style = true; mounted = false; fire('style.load'); },
    matching, worker, receive, finish, jobs, sent, cancel, stop };
}

async function golden({ stalled = false, layer = true, detail = false } = {}) {
  const index = await manifest(stalled ? [[100, 368], [99, 368]] : [[100, 368]]);
  const terrain = readFileSync(new URL('../../../../batch/src/ridge/golden.ridge', import.meta.url));
  const children = detail ? await manifest([[200, 736], [201, 736], [200, 737], [201, 737]], true) : null;
  const child = readFileSync(new URL('../../../../batch/src/ridge/detail.ridge', import.meta.url));
  const thread = { onmessage: (_event: { data: Sent }) => {}, postMessage: (reply: RidgeReply) => t.receive(reply) };
  vi.stubGlobal('self', thread);
  vi.resetModules();
  await import('./ridge.worker');
  const t = harness({
    layer, zoom: detail ? 11 : 10, thread: data => thread.onmessage({ data }),
    fetchTerrain: async (url, init) => {
      const path = String(url);
      if (path.endsWith('/99/368')) return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
      if (!path.includes(RIDGE_DETAIL_BUILD)) return new Response(path.endsWith('/manifest') ? index : terrain);
      if (path.endsWith('/manifest')) return new Response(children);
      // Exercise the real decoder at all four addresses around the pin.
      const bytes = Buffer.from(child), [x, y] = path.split('/').slice(-2).map(Number);
      bytes.writeUInt16LE(x, 18); bytes.writeUInt16LE(y, 20);
      return new Response(bytes);
    }
  });
  return t;
}

it('draws the builder’s terrain through the real worker and scheduler in one georeferenced image', async () => {
  const t = await golden();
  expect(t.request.mock.calls[0]![0].url).toMatch(/\/manifest$/);
  expect(t.jobs).toHaveLength(0);
  await waitFor(() => expect(t.uploads).toHaveLength(1));
  const root = `https://api.test/v1/terrain/ridge/${RIDGE_BUILD}`;
  expect(t.request.mock.calls.map(([r]) => r.url)).toEqual([`${root}/manifest`, `${root}/10/100/368`]);
  for (const [spec] of t.request.mock.calls) expect(spec).toMatchObject({ priority: 'foreground', kind: 'raster', maxResponseBytes: 1 << 20 });
  const { image, coordinates } = t.uploads[0]!;
  expect(image.data.some(byte => byte === 255)).toBe(true);
  expect([image.width, image.height]).toEqual([t.jobs[0]!.width, t.jobs[0]!.height]);
  expect(coordinates[0]![0]).toBeLessThan(lon(100.25));
  expect(coordinates[2]![1]).toBeLessThan(tileLat(368.75, N10));
  expect(t.budget.snapshot()['ridge-terrain']).toBeGreaterThan(0);
  t.active.value = false;
  expect(t.budget.used).toBe(0);
  expect(t.addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'av-ridge', paint: expect.objectContaining({ 'raster-fade-duration': 0 }) }), undefined);
});

// Centre of pixel 86,310 in z11/201/736 on the golden windward slope.
const pin = { lon: lon(100.5 + 86.5 / 1024), lat: tileLat(368 + 310.5 / 1024, N10) };

it('reads the raw net climb for just the settled pin and hour with the map layer off', async () => {
  const t = await golden({ layer: false });
  t.preferred.value = [b, c, a, d];
  t.point.value = pin;
  await tick(100);
  t.frame.value = c;
  await tick(100);
  expect(t.wind).not.toHaveBeenCalled();
  await tick(20);
  await waitFor(() => expect(t.onPoint).toHaveBeenLastCalledWith(expect.closeTo(0.309908, 5)));
  expect(t.load.mock.calls.map(([r]) => [r.frame, r.overview])).toEqual([[c, false]]);
  expect(t.wind.mock.calls.flat()).toEqual(['background']);
  expect(t.jobs).toMatchObject([{ width: 1, height: 1, sampleIndex: 0, tiles: [{ x: 201, y: 736, drawX: -86, drawY: -310 }] }]);
  expect(t.uploads).toHaveLength(0);
  expect(t.onReady).not.toHaveBeenCalled();
  t.matching.value = false;
  expect(t.onPoint).toHaveBeenLastCalledWith(null);
  t.frame.value = b;
  await tick(200);
  expect(t.jobs).toHaveLength(1);
  t.matching.value = true;
  await tick(120);
  await waitFor(() => expect(t.onPoint).toHaveBeenLastCalledWith(expect.closeTo(0.309908, 5)));
  expect(t.request).toHaveBeenCalledTimes(2); // One manifest and one terrain tile across both hours.
  t.point.value = { ...pin, lon: lon(100.1) };
  expect(t.onPoint).toHaveBeenLastCalledWith(null);
  t.point.value = null;
  expect(t.budget.used).toBe(0);
  expect(t.worker.terminate).toHaveBeenCalledOnce();
});

it.each([[9, true], [10.49, true], [10.5, false], [12.02, false]] as const)(
  'requests the same wind resolution for selected and warm hours at zoom %s', async (zoom, overview) => {
    const t = harness({ zoom });
    t.preferred.value = [b, c];
    await tick(); t.finish(); await tick();
    expect(t.load.mock.calls.map(([r]) => [r.frame, r.overview])).toEqual([[b, overview], [c, overview]]);
    for (const [request] of t.load.mock.calls) {
      if (overview) expect(request.detailGrids).toBeUndefined();
      else expect(request.detailGrids).toHaveLength(t.jobs[0]!.tiles.length);
    }
  });

it.each([[null, 2], [2, null], [4, 2], [2, 2], [null, null]] as const)(
  'checks a moved pin against the cached map wind stride %s when the pin loads %s', async (mapStride, pinStride) => {
    const t = harness({ zoom: 12, strides: [null, mapStride, pinStride] });
    t.preferred.value = [b, c];
    await tick(); t.finish(); await tick();
    const { id, width, height } = t.jobs[1]!;
    t.receive({ id, terrainReady: true, image: { width, height, data: new Uint8ClampedArray(width * height).fill(30) } });
    await tick();
    t.frame.value = c;
    t.point.value = pin;
    await tick(120);
    expect(t.load.mock.calls[2]![0].overview).toBe(mapStride !== null);
    if (t.jobs.length === 3) {
      t.receive({ id: t.jobs[2]!.id, image: { width: 1, height: 1, data: Uint8ClampedArray.of(30), sample: { index: 0, mps: 0.6 } } });
      await tick();
    }
    expect(t.onPoint).toHaveBeenLastCalledWith(mapStride === pinStride ? 0.6 : null);
  });

it('shares completed map samples, waits for a partial retry and drops stale pin replies', async () => {
  const t = harness();
  t.point.value = pin;
  await tick();
  const reply = (job: RidgeJob, partial = false) => {
    const { id, width, height, sampleIndex } = job;
    expect(sampleIndex).toBeDefined();
    const data = new Uint8ClampedArray(width * height).fill(30);
    t.receive({ id, partial, image: { width, height, data, sample: { index: sampleIndex!, mps: 0.6 } } });
  };
  reply(t.jobs[0]!, true);
  await tick(30_000);
  expect(t.onPoint).toHaveBeenLastCalledWith(null);
  expect(t.jobs).toHaveLength(2);
  reply(t.jobs[1]!);
  await tick(200);
  expect(t.onPoint).toHaveBeenLastCalledWith(0.6);
  expect(t.jobs).toHaveLength(2);
  t.point.value = { ...pin, lon: lon(100.45) };
  expect(t.onPoint).toHaveBeenLastCalledWith(null);
  await tick(120);
  expect(t.jobs[2]).toMatchObject({ width: 1, height: 1 });
  t.frame.value = c;
  reply(t.jobs[2]!);
  await tick();
  expect(t.onPoint).toHaveBeenLastCalledWith(null);
  reply(t.jobs[3]!);
  await tick();
  expect(t.onPoint).toHaveBeenLastCalledWith(0.6);
  t.build.value = null;
  expect(t.onPoint).toHaveBeenLastCalledWith(null);
});

it('keeps climb on known ground when the upwind terrain stalls', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  onTestFinished(() => timeout.mockRestore());
  const t = await golden({ stalled: true });
  await waitFor(() => expect(t.sent.some(reply => reply.path.endsWith('/100/368'))).toBe(true));
  await tick(5_000);
  await waitFor(() => expect(t.uploads).toHaveLength(1));
  expect(t.onFailed).toHaveBeenLastCalledWith(true);
  expect(t.uploads[0]!.image.data.some((byte, i) => i % 4 === 3 && byte === 255)).toBe(true);
  expect(t.sent.find(reply => reply.path.endsWith('/99/368'))?.bytes).toBeUndefined();
});

it('warms in Clock order, one image at a time, and swaps cached hours synchronously without weather or worker work', async () => {
  const t = harness();
  t.preferred.value = [b, c, a, d];
  await tick();
  expect(t.jobs).toHaveLength(1);
  const selected = t.finish();
  await tick();
  expect(t.onDisplay).toHaveBeenLastCalledWith(expect.objectContaining({ frame: b }));
  expect(t.jobs).toHaveLength(2);
  t.preferred.value = [...t.preferred.peek()];
  await tick();
  expect(t.cancel).not.toHaveBeenCalled();
  const next = t.finish();
  await tick();
  const previous = t.finish();
  await tick();
  expect(t.load.mock.calls.map(([r]) => r.frame)).toEqual([b, c, a, d]);
  expect(t.wind.mock.calls.flat()).toEqual(['foreground', 'background', 'background', 'background']);
  expect(t.field.mock.calls.map(([r]) => r.priority)).toEqual(['foreground', 'foreground', ...Array(6).fill('background')]);
  expect(t.uploads).toHaveLength(1);
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b, c, a]), expect.any(Number), b);
  t.frame.value = c;
  expect(t.uploads.at(-1)!.image.data[0]).toBe(next);
  expect(t.onDisplay).toHaveBeenLastCalledWith(expect.objectContaining({ frame: c }));
  expect(t.cancel).toHaveBeenCalledOnce();
  t.finish(); // The cancelled d reply cannot paint or enter the cache.
  t.frame.value = a;
  expect(t.uploads.at(-1)!.image.data[0]).toBe(previous);
  t.frame.value = b;
  expect(t.uploads.at(-1)!.image.data[0]).toBe(selected);
  t.frame.value = d;
  expect(t.mounted()).toBe(false);
  expect(t.onDisplay).toHaveBeenLastCalledWith(null);
  await tick();
  expect(t.jobs).toHaveLength(5);
  expect(t.wind).toHaveBeenLastCalledWith('foreground');
});

it('drops superseded weather, worker images and terrain reads during a fast scrub', async () => {
  const t = harness();
  t.frame.value = c;
  t.frame.value = d;
  await tick();
  expect(t.jobs).toHaveLength(1);
  expect(t.release).toHaveBeenCalledTimes(6);
  expect(t.dispose).toHaveBeenCalledTimes(3);
  const stale = t.jobs[0]!;
  let finishRead!: (value: Response) => void;
  t.fetchImpl.mockReturnValueOnce(new Promise(resolve => { finishRead = resolve; }));
  t.receive({ id: stale.id, read: '10/99/368' });
  const request = t.request.mock.calls.at(-1)![0];
  t.frame.value = b;
  expect(request.init!.signal!.aborted).toBe(true);
  finishRead(new Response());
  await tick();
  t.finish(stale, true);
  await tick();
  expect(t.uploads).toHaveLength(0);
  expect(t.sent).toHaveLength(0);
  expect(t.onFailed).not.toHaveBeenCalledWith(true);
  const latest = t.finish();
  await tick();
  expect(t.uploads[0]!.image.data[0]).toBe(latest);
});

it('reports missing terrain on HTTP or scheduler failure and releases the body', async () => {
  const t = harness();
  await tick();
  const id = t.jobs[0]!.id, cancel = vi.fn();
  t.fetchImpl.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 503 }));
  t.receive({ id, read: '10/100/368' });
  await tick();
  expect(cancel).toHaveBeenCalledOnce();
  t.request.mockImplementationOnce(() => { throw new Error('busy'); });
  t.receive({ id, read: '10/99/368' });
  await tick();
  expect(t.sent).toEqual([{ id, path: '10/100/368' }, { id, path: '10/99/368' }]);
});

it('shows the selected image without using the foreground reserve for cached pixels', async () => {
  const t = harness();
  const held = t.budget.reserve('other fields', t.budget.backgroundLimit)!;
  t.preferred.value = [b, c, d];
  await tick(); t.finish(); await tick();
  expect(t.uploads).toHaveLength(1);
  expect(t.jobs).toHaveLength(1);
  expect(t.budget.snapshot()['ridge-bitmap']).toBeUndefined();
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b]), 1, b);
  t.frame.value = c;
  expect(t.mounted()).toBe(false);
  await tick(); t.finish(); await tick();
  expect(t.uploads[1]!.image).toBe(t.uploads[0]!.image);
  held.release();
});

it.each([1, 2])('protects the selected and nearest hours when only %i fits', async count => {
  const t = harness();
  t.preferred.value = [b, c, a, d];
  await tick();
  const { width, height } = t.jobs[0]!;
  const held = t.budget.reserve('other fields', t.budget.backgroundLimit - width * height * count)!;
  for (let i = 0; i < count; i++) { t.finish(); await tick(); }
  expect(t.jobs).toHaveLength(count);
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b, c].slice(0, count)), count, b);
  t.frame.value = d;
  t.frame.value = b;
  expect(t.mounted()).toBe(true);
  expect(t.uploads.at(-1)!.image.data[0]).toBe(1);
  held.release();
});

it('preserves a selected night when the warmed day fits only without its weather', async () => {
  const t = harness({ zoom: 11 });
  t.preferred.value = [b, c];
  await tick();
  const { width, height } = t.jobs[0]!;
  const held = t.budget.reserve('other fields', t.budget.backgroundLimit - 2 * width * height)!;
  t.finish(); await tick();
  baseWithDetail(t); await tick();
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b]), 1, b);
  t.frame.value = c;
  t.frame.value = b;
  expect(t.uploads.at(-1)!.image.data[0]).toBe(1);
  expect(t.budget.snapshot()['ridge-bitmap']).toBe(width * height);
  held.release();
});

it('stops preparing on terrain eviction or a wind turn outside the decoded footprint', async () => {
  const t = harness();
  t.preferred.value = [b, c, a];
  await tick(); t.finish(undefined, false, false); await tick();
  expect(t.jobs).toHaveLength(1);
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b]), 1, b);
  t.frame.value = c;
  t.preferred.value = [c, a, d];
  await tick(); t.finish(); await tick();
  const { width, height, spare } = t.jobs[2]!;
  expect(spare).toBe(Math.floor((t.budget.backgroundLimit - t.budget.used - width * height) / 593_920));
  t.receive({ id: t.jobs[2]!.id, terrainReady: false }); await tick();
  expect(t.jobs).toHaveLength(3);
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b, c]), 1, c);
  expect(t.onFailed).not.toHaveBeenCalledWith(true);
});

it('evicts the hour that leaves the axis before retained hours on a reversal', async () => {
  const t = harness();
  t.preferred.value = [b, c, a];
  await tick();
  const { width, height } = t.jobs[0]!;
  const held = t.budget.reserve('other fields', t.budget.backgroundLimit - width * height * 3)!;
  for (let i = 0; i < 3; i++) { t.finish(); await tick(); }
  t.frame.value = c;
  t.preferred.value = [c, d, b];
  await tick(); t.finish(); await tick();
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b, c, d]), 3, c);
  expect(t.jobs).toHaveLength(4);
  held.release();
});

it('keeps the selected view when a background job fails, then retries it at foreground priority on selection', async () => {
  const t = harness();
  t.preferred.value = [b, c, a];
  await tick(); t.finish(); await tick();
  t.finish(undefined, true); await tick();
  expect(t.uploads).toHaveLength(1);
  expect(t.onFailed).not.toHaveBeenCalledWith(true);
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b]), expect.any(Number), b);
  t.frame.value = c;
  await tick();
  expect(t.wind).toHaveBeenLastCalledWith('foreground');
  expect(t.load.mock.calls.at(-1)![0].frame).toBe(c);
  expect(t.mounted()).toBe(false);
});

it('recolours hazards without a worker job and invalidates the same hour on a new build', async () => {
  const t = harness();
  await tick(); t.finish(); await tick();
  expect(t.budget.snapshot()['ridge-bitmap']).toBe(t.jobs[0]!.width * t.jobs[0]!.height);
  expect(t.uploads.at(-1)!.image.data[7]).toBe(0);
  t.hatches.value = true;
  expect(t.uploads.at(-1)!.image.data[7]).toBeGreaterThan(0);
  expect(t.jobs).toHaveLength(1);
  expect(t.load).toHaveBeenCalledOnce();
  const newer = fixtureBuild({ buildId: forecast.manifest.buildId.slice(0, -1) + '1' });
  t.frame.value = c;
  await tick();
  const old = t.jobs.at(-1)!;
  t.build.value = newer;
  await tick();
  t.finish(old); await tick();
  expect(t.mounted()).toBe(false);
  expect(t.uploads).toHaveLength(2);
  expect(t.load.mock.calls.at(-1)![0].build).toBe(newer);
  t.hatches.value = false;
  t.finish(); await tick();
  expect(t.uploads).toHaveLength(3);
  expect(t.uploads.at(-1)!.image.data[7]).toBe(0);
});

it('reuses a padded view, pans to a new crop and covers whole source tiles at overzoom', async () => {
  const t = harness({ zoom: 8.49 });
  expect(t.load).not.toHaveBeenCalled();
  t.camera.zoom = 8.5;
  t.fire('moveend'); await tick();
  expect(t.jobs[0]!.z).toBe(9);
  t.finish(); await tick();
  t.camera.column += 0.005;
  t.fire('moveend'); await tick();
  expect(t.jobs).toHaveLength(1);
  t.camera.column += 6;
  t.fire('moveend'); await tick();
  expect(t.mounted()).toBe(false);
  expect(t.jobs[1]!.tiles[0]!.x).toBe(53);
  t.camera.zoom = 15;
  t.fire('moveend'); await tick();
  expect(t.jobs.at(-1)!.z).toBe(11);
  expect(t.load.mock.calls.at(-1)![0].bounds).toEqual([lon(106), tileLat(369, N10), lon(107), tileLat(368, N10)]);
  t.camera.zoom = 8;
  t.fire('moveend'); await tick();
  expect(t.worker.terminate).toHaveBeenCalled();
  expect(t.budget.used).toBe(0);
});

it('keeps the georeferenced overlap through successive pans until the latest image arrives', async () => {
  const t = harness();
  await tick(); t.finish(); await tick();
  const first = t.uploads[0]!;
  for (const shift of [N10 + 0.125, 0.125]) {
    t.camera.column += shift;
    t.fire('moveend'); await tick();
    expect(t.mounted()).toBe(true);
    expect(t.onReady).toHaveBeenLastCalledWith(new Set(), 1, undefined);
    expect(t.onDisplay).toHaveBeenLastCalledWith(null);
    expect(t.budget.snapshot()['ridge-bitmap']).toBeUndefined();
  }
  t.finish(t.jobs[1]!); await tick();
  expect(t.uploads).toHaveLength(1);
  expect(first.image.data[0]).toBe(1);
  const latest = t.finish(); await tick();
  expect(t.addLayer).toHaveBeenCalledOnce();
  expect(t.uploads).toHaveLength(2);
  expect(t.uploads[1]!.image).toBe(first.image);
  expect(t.onDisplay.mock.lastCall![0]!.pixels[0]).toBe(latest);
  expect(t.uploads[1]!.image.data[0]).toBe(latest);
  expect(t.uploads[1]!.coordinates[0]![0]! - first.coordinates[0]![0]!).toBeCloseTo(0.25 * 360 / N10);
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b]), 1, b);
});

it.each(['hour', 'build', 'expired', 'hatches', 'hide', 'zoom', 'dispose'])('drops the retained pan image on %s', async change => {
  const t = harness();
  await tick(); t.finish(); await tick();
  t.camera.column += 0.125;
  t.fire('moveend'); await tick();
  expect(t.mounted()).toBe(true);
  if (change === 'hour') t.frame.value = c;
  if (change === 'build') t.build.value = { ...forecast };
  if (change === 'expired') t.build.value = null;
  if (change === 'hatches') t.hatches.value = true;
  if (change === 'hide') t.active.value = false;
  if (change === 'zoom') { t.camera.zoom++; t.fire('moveend'); }
  if (change === 'dispose') t.stop();
  expect(t.mounted()).toBe(false);
  if (change === 'hatches') {
    t.finish(); await tick();
    expect(t.uploads.at(-1)!.image.data[7]).toBeGreaterThan(0);
  }
});

it('replaces the overlap with unknown dots on failure and clears them on the next pan', async () => {
  const t = harness();
  await tick(); t.finish(); await tick();
  t.camera.column += 0.125;
  t.fire('moveend'); await tick();
  t.worker.onerror(); await tick();
  expect(t.onFailed).toHaveBeenLastCalledWith(true);
  expect(t.uploads.at(-1)!.image.data[3]).toBe(HATCH[RidgeState.Unknown]![3]);
  t.camera.column += 0.125;
  t.fire('moveend');
  expect(t.mounted()).toBe(false);
  expect(t.onFailed).toHaveBeenLastCalledWith(false);
});

it('distinguishes a zoomed-out map from a view too large to paint at z9', async () => {
  const t = harness({ zoom: 8 });
  t.point.value = pin;
  t.camera.aspect = 16 / 9;
  t.camera.half = 12;
  t.camera.zoom = 9;
  t.fire('moveend');
  expect(t.onFailed).toHaveBeenLastCalledWith(true);
  t.camera.zoom = 8;
  t.fire('moveend');
  expect(t.onFailed).toHaveBeenLastCalledWith(false);
  t.camera.half = 7.5; // 3,840 source pixels before padding
  t.camera.zoom = 9;
  t.fire('moveend'); await tick();
  expect(t.jobs[0]!.width).toBeLessThanOrEqual(4096);
});

it('shrinks an overzoomed crop and reuses it across the next hour', async () => {
  const t = harness({ zoom: 11 });
  await tick(); t.finish(); await tick();
  t.camera.zoom = 13;
  t.camera.half /= 4;
  t.fire('moveend'); await tick();
  expect(t.jobs[1]!.width).toBeLessThan(t.jobs[0]!.width / 3);
  t.finish(); await tick();
  t.frame.value = c; await tick();
  expect(t.jobs[2]!.width).toBe(t.jobs[1]!.width);
});

it('remounts the selected pixels after a delayed or replaced style, without a second job', async () => {
  const t = harness({ style: false });
  await tick(); const image = t.finish(); await tick();
  expect(t.uploads).toHaveLength(0);
  expect(t.onDisplay).toHaveBeenLastCalledWith(null);
  t.restyle(); t.restyle();
  expect(t.onDisplay.mock.lastCall![0]!.pixels[0]).toBe(image);
  expect(t.uploads).toHaveLength(2);
  expect(t.uploads.every(upload => upload.image.data[0] === image)).toBe(true);
  expect(t.jobs).toHaveLength(1);
});

it.each([
  [STATUS_VALID, STABLE_UNKNOWN], [STABLE_STRONG << STABLE_SHIFT, STABLE_STRONG],
  [STATUS_UNAVAILABLE, STABLE_LOST], ['empty', STABLE_LOST], ['lost', STABLE_LOST], ['absent', STABLE_UNKNOWN]
] as const)('samples stable-air flags %s alongside 50 m wind and gust', async (cloud, expected) => {
  const t = harness({ cloud });
  await tick();
  const { wind } = t.jobs[0]!.tiles[0]!;
  expect(wind.stable.every(value => value === expected)).toBe(true);
  expect(wind.u[0]).toBeCloseTo(5 + 3 * Math.log10(5));
  expect(wind.gust[0]).toBe(10);
  expect(wind.night[0]).toBe(0);
  expect(t.heights).toHaveBeenCalledWith([100], expect.any(AbortSignal));
  t.finish(); await tick();
  expect(t.onFailed).toHaveBeenLastCalledWith(cloud === 'lost');
});

it('retries a failed worker and partial terrain at 30 s, holding the failure until a full image arrives', async () => {
  const t = harness();
  await tick(); t.worker.onerror(); await tick();
  expect(t.worker.terminate).toHaveBeenCalledOnce();
  const rgba = t.uploads[0]!.image.data;
  expect(rgba[3]).toBeGreaterThan(rgba[15]!);
  expect(t.onFailed).toHaveBeenLastCalledWith(true);
  await tick(29_999);
  expect(t.jobs).toHaveLength(1);
  await tick(1);
  expect(t.jobs).toHaveLength(2);
  t.finish(undefined, true); await tick();
  expect(t.onReady).toHaveBeenLastCalledWith(new Set(), expect.any(Number), undefined);
  expect(t.onDisplay.mock.lastCall![0]!.pixels[1]).toBe(hatchIndex(RidgeState.Lee));
  await tick(30_000);
  expect(t.onFailed).toHaveBeenLastCalledWith(true);
  t.finish(); await tick();
  expect(t.onFailed).toHaveBeenLastCalledWith(false);
  expect(t.onReady).toHaveBeenLastCalledWith(new Set([b]), expect.any(Number), b);
  await tick(30_000);
  expect(t.jobs).toHaveLength(3);
});

it('drops a failed hour’s retry when the hour changes and gives unavailable wind no worker job', async () => {
  const t = harness();
  await tick(); t.finish(undefined, true); await tick();
  t.load.mockResolvedValueOnce('unavailable');
  t.frame.value = c;
  expect(t.onFailed).toHaveBeenLastCalledWith(false);
  await tick();
  expect(t.jobs).toHaveLength(1);
  expect(t.onFailed).toHaveBeenLastCalledWith(true);
  expect(t.release).toHaveBeenCalledTimes(4);
  expect(t.dispose).toHaveBeenCalledTimes(2);
  t.frame.value = d;
  await tick(30_000);
  expect(t.load).toHaveBeenCalledTimes(3);
});

it('ignores expired replies and tears down workers, listeners and cached images on hide and disposal', async () => {
  const t = harness();
  await tick();
  vi.setSystemTime(forecast.expiresAtMs);
  t.finish(); await tick();
  expect(t.mounted()).toBe(false);
  expect(t.budget.snapshot()['ridge-bitmap']).toBeUndefined();
  t.frame.value = c;
  await tick();
  expect(t.jobs).toHaveLength(1);
  vi.setSystemTime(Date.parse(forecast.manifest.createdAt));
  t.frame.value = b;
  await tick(); t.finish(); await tick();
  expect(t.budget.used).toBeGreaterThan(0);
  t.active.value = false;
  expect(t.budget.used).toBe(0);
  expect(t.mounted()).toBe(false);
  t.preferred.value = [b, a]; t.restyle(); await tick();
  expect(t.jobs).toHaveLength(2);
  t.active.value = true;
  await tick();
  t.stop();
  t.finish(); await tick();
  expect(t.uploads).toHaveLength(1);
  expect(t.listeners.size).toBe(0);
  expect(t.budget.used).toBe(0);
});

it('selects the upwind ring for a z9 tile and respects the manifest', async () => {
  const index = await readRidgeManifest(new Uint8Array(await manifest([[896, 404]])));
  const tiles = responseTiles(index, 9, 448, 202, { u: new Float32Array([6]), v: new Float32Array([0]) });
  expect(tiles.map(t => `${t.x}/${t.y}`).sort()).toEqual(['895/404', '895/405', '896/404', '896/405', '897/404', '897/405'].sort());
  expect(tiles.find(t => t.x === 896 && t.y === 404)?.state).toBe('stored');
  expect(tiles.find(t => t.x === 897 && t.y === 405)?.state).toBe('flat');
});

it('keeps unwrapped columns across the antimeridian', () => {
  const index = { built: new Uint8Array(half).fill(255), stored: new Uint8Array(half) };
  const u = new Float32Array([6]), v = new Float32Array([0]);
  expect(responseTiles(index, 10, 0, 300, { u, v }).map(t => t.x)).toEqual([-1, 0]);
});

it('adds every side some lattice wind blows from, and none for light wind', () => {
  const index = { built: new Uint8Array(half).fill(255), stored: new Uint8Array(half) };
  const ids = (u: number[], v: number[]) => responseTiles(index, 11, 1000, 500, { u: new Float32Array(u), v: new Float32Array(v) }).map(t => `${t.x}/${t.y}`).sort();
  expect(ids([3], [0])).toEqual(['500/250']);
  // z11 tile 1000/500 is the north-west quarter of 500/250. At this latitude 8 km reaches past its east edge.
  expect(ids([6, -6], [0, -6])).toEqual(['499/249', '499/250', '500/249', '500/250', '501/249', '501/250'].sort());
});

function baseWithDetail(t: ReturnType<typeof harness>) {
  const job = t.jobs.at(-1)!;
  const { width, height } = job;
  t.finish(job, false, true, { refine: true, image: { width, height, data: new Uint8ClampedArray(width * height).fill(30) } });
  return job;
}

it('shows the selected map before detail, then warms hours and remembers the refined image and pin', async () => {
  const t = harness({ zoom: 11, strides: [2, 2, null, 2] });
  t.preferred.value = [b, c];
  await tick();
  const base = baseWithDetail(t);
  await tick();
  expect(t.jobs).toHaveLength(1);
  const { width, height } = base;
  expect(t.onReady).toHaveBeenCalledWith(new Set([b]), 1, b);
  expect(t.onDisplay.mock.lastCall![0]!.pixels[0]).toBe(30);
  t.fire('idle'); await tick();
  expect(t.jobs[1]!.detail).toBe(true);
  expect(t.jobs[1]!.tiles).toBe(base.tiles);
  expect(t.load).toHaveBeenCalledOnce();
  t.point.value = pin;
  expect(t.cancel).toHaveBeenCalledOnce();
  t.finish(t.jobs[1], false, true, { detail: true });
  await tick(120);
  expect(t.uploads).toHaveLength(1);
  const point = t.jobs[2]!;
  expect(point).toMatchObject({ width: 1, height: 1 });
  t.finish(point, false, true, { image: { width: 1, height: 1, data: Uint8ClampedArray.of(30), sample: { index: 0, mps: 0.3 } } });
  await tick();
  const detail = t.jobs[3]!;
  expect(detail).toMatchObject({ detail: true, sampleIndex: expect.any(Number) });
  expect(detail.tiles).toBe(base.tiles);
  expect(t.onPoint).toHaveBeenLastCalledWith(0.3);
  t.hatches.value = true;
  expect(t.jobs).toHaveLength(4);
  t.finish(detail, false, true, { detail: true, image: { width, height, data: new Uint8ClampedArray(width * height).fill(60), sample: { index: detail.sampleIndex!, mps: 0.9 } } });
  await tick();
  expect(t.onDisplay.mock.lastCall![0]!.pixels[0]).toBe(60);
  expect(t.onPoint).toHaveBeenLastCalledWith(0.9);
  expect(t.resampling).toHaveBeenLastCalledWith('av-ridge', 'raster-resampling', 'nearest');
  expect(t.budget.snapshot()['ridge-bitmap']).toBe(width * height);
  expect(t.load.mock.calls.map(([r]) => r.frame)).toEqual([b, b, c]);
  t.finish(); await tick();
  t.frame.value = c;
  expect(t.resampling).toHaveBeenLastCalledWith('av-ridge', 'raster-resampling', 'linear');
  t.frame.value = b;
  expect(t.onPoint).toHaveBeenLastCalledWith(0.9);
  expect(t.onDisplay.mock.lastCall![0]!.pixels[0]).toBe(60);
  t.point.value = { ...pin, lon: lon(100.45) };
  await tick(120);
  expect(t.jobs.at(-1)).toMatchObject({ width: 1, detail: true });
  expect(t.load.mock.lastCall![0].overview).toBe(true);
  t.receive({ id: t.jobs.at(-1)!.id }); await tick();
  expect(t.onPoint).toHaveBeenLastCalledWith(null);
});

it('reserves the detail index once and keeps the replacement image clear of new terrain', async () => {
  const t = harness({ zoom: 11, fetchTerrain: async () => new Response() });
  await tick(); const { width, height } = baseWithDetail(t); await tick();
  const size = width * height, index = 1 << 20;
  const held = t.budget.reserve('other fields', t.budget.backgroundLimit - t.budget.used - size - index + 1)!;
  t.fire('idle'); await tick();
  expect(t.jobs).toHaveLength(1);
  expect(t.request).toHaveBeenCalledOnce();
  // One more slot fits only if it borrows bytes from the incoming image.
  held.resize(held.bytes - 1 - 300_000);
  t.fire('movestart'); t.fire('idle'); await tick();
  expect(t.jobs[1]).toMatchObject({ detail: true, spare: 0 });
  expect(t.budget.snapshot()['ridge-terrain']).toBe(index);
  t.receive({ id: t.jobs[1]!.id, read: '11/200/736', detail: true });
  await tick();
  expect(t.sent.at(-1)?.keep).toBe(0);
  t.finish(t.jobs[1], false, true, { detail: true });
  await tick();
  expect(t.uploads).toHaveLength(2);
  t.stop(); held.release();
  expect(t.budget.used).toBe(0);
});

it('aborts detail when dragging and resumes the same crop on release without reloading weather', async () => {
  const t = harness({ zoom: 11, fetchTerrain: async () => new Response() });
  await tick(); const base = baseWithDetail(t); await tick(); t.fire('idle'); await tick();
  const first = t.jobs[1]!;
  t.fetchImpl.mockReturnValueOnce(new Promise(() => {}));
  t.receive({ id: first.id, read: 'manifest', detail: true });
  const read = t.request.mock.lastCall![0];
  expect(read).toMatchObject({ priority: 'background', url: `https://api.test/v1/terrain/ridge/${RIDGE_DETAIL_BUILD}/manifest`, maxResponseBytes: 1 << 20 });
  t.fire('movestart');
  expect(read.init!.signal!.aborted).toBe(true);
  t.finish(first, false, true, { detail: true });
  await tick(2_000);
  expect(t.jobs).toHaveLength(2);
  expect(t.uploads).toHaveLength(1);
  t.camera.column += 0.005;
  t.fire('moveend'); t.fire('idle'); await tick();
  expect(t.jobs[2]!.tiles).toBe(base.tiles);
  t.finish(t.jobs[2], false, true, { detail: true });
  await tick();
  expect(t.load).toHaveBeenCalledOnce();
  expect(t.uploads).toHaveLength(2);
  expect(t.budget.snapshot()['ridge-bitmap']).toBe(base.width * base.height);
});

it.each(['expire', 'pressure', 'missing', 'scrub', 'build', 'zoom', 'hide'] as const)('drops incomplete or stale detail on %s', async cause => {
  const t = harness({ zoom: 10.5 });
  await tick(); baseWithDetail(t); await tick(); t.fire('idle'); await tick();
  const detail = t.jobs[1]!;
  if (cause === 'expire') vi.setSystemTime(forecast.expiresAtMs);
  if (cause === 'scrub') t.frame.value = c;
  if (cause === 'build') t.build.value = { ...forecast };
  if (cause === 'pressure') t.budget.reserve('other fields', t.budget.backgroundLimit - t.budget.used);
  if (cause === 'zoom') { t.camera.zoom = 10.49; t.fire('moveend'); }
  if (cause === 'hide') t.active.value = false;
  if (cause === 'missing') t.receive({ id: detail.id });
  else t.finish(detail, false, true, { detail: true });
  await tick(30_000);
  expect(t.uploads).toHaveLength(1);
  expect(t.onFailed).not.toHaveBeenCalledWith(true);
  expect(t.jobs.filter(job => job.detail)).toHaveLength(1);
  if (cause === 'missing' || cause === 'pressure') expect(t.onDisplay.mock.lastCall![0]!.pixels[0]).toBe(30);
});

it('renders a complete four-child upgrade through the scheduler without a second weather fetch', async () => {
  const t = await golden({ detail: true });
  t.point.value = pin;
  await waitFor(() => expect(t.uploads).toHaveLength(1));
  const base = t.onDisplay.mock.lastCall![0]!;
  expect(t.onPoint).toHaveBeenLastCalledWith(expect.closeTo(0.309908, 5));
  expect(t.request).toHaveBeenCalledTimes(2);
  t.fire('idle');
  await waitFor(() => expect(t.uploads).toHaveLength(2));
  const fine = t.onDisplay.mock.lastCall![0]!;
  expect(fine.pixels.some((cell, i) => cell !== base.pixels[i])).toBe(true);
  expect(t.onPoint).toHaveBeenLastCalledWith(null);
  expect(t.load).toHaveBeenCalledOnce();
  expect(t.field).toHaveBeenCalledTimes(2);
  expect(t.request.mock.calls.slice(2).map(([r]) => r.url.split(RIDGE_DETAIL_BUILD)[1])).toEqual([
    '/manifest', '/11/200/736', '/11/201/736', '/11/200/737', '/11/201/737'
  ]);
  t.frame.value = c;
  await waitFor(() => expect(t.uploads).toHaveLength(3));
  expect(t.resampling).toHaveBeenLastCalledWith('av-ridge', 'raster-resampling', 'nearest');
  expect(t.request).toHaveBeenCalledTimes(7);
});

it.each([{ saveData: true }, { effectiveType: 'slow-2g' }, { effectiveType: '2g' }])('suspends detail and warm jobs on %o', async connection => {
  vi.stubGlobal('navigator', { connection });
  const t = harness({ zoom: 11 });
  await tick(); baseWithDetail(t); await tick();
  t.fire('idle'); await tick();
  expect(t.jobs).toHaveLength(1);
  vi.stubGlobal('navigator', { connection: { effectiveType: '4g' } });
  t.preferred.value = [b, c];
  await tick();
  expect(t.jobs[1]?.detail).toBe(true);
});

it('keeps the right weather after reversing through a warm hour and releases it on completion', async () => {
  const t = harness({ zoom: 11 });
  t.preferred.value = [b, c];
  await tick();
  t.finish(); await tick();
  const warm = baseWithDetail(t);
  await tick();
  const pixels = warm.width * warm.height;
  const bytes = warm.tiles.reduce((n, { wind }) => n + Object.values(wind).reduce((sum, p) => sum + p.byteLength, 0), 0);
  expect(t.budget.snapshot()['ridge-bitmap']).toBe(2 * pixels + bytes);
  t.frame.value = c;
  t.fire('idle'); await tick();
  const first = t.jobs.at(-1)!;
  expect(first.detail).toBe(true);
  expect(first.tiles).toBe(warm.tiles);
  t.frame.value = b;
  t.frame.value = c;
  t.fire('idle'); await tick();
  const second = t.jobs.at(-1)!;
  expect(second.id).not.toBe(first.id);
  expect(second.tiles).toBe(warm.tiles);
  t.finish(second, false, true, { detail: true }); await tick();
  expect(t.budget.snapshot()['ridge-bitmap']).toBe(2 * pixels);
  expect(t.load).toHaveBeenCalledTimes(2);
});
