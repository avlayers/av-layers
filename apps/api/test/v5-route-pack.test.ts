import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { multiPointSampleResponseSchema, type LayerId } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { decodeRoutePack, ROUTE_LAYERS, routePackBlocks, routePackSurface, splitRoutePacks, type RoutePack } from '@av/contracts/route-pack';
import { routePackReads, routePackValues, routeSampleValues, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { serveSamples } from '../src/sample';
import { serveRoutePack, serveRoutePacks } from '../src/route-pack';
import { NOW, createV5Fixture } from './v5-fixture';
import { MemoryCache } from './api-env';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const native = ROUTE_LAYERS.filter(layer => !layer.startsWith('usable-lift')) as LayerId[];
// Smooth fields over the grid; star-rating-reason stays a small integer code, storm-level is 0/2/3.
const nativeValue = (layer: LayerId, frame: number, x: number, y: number) => layer === 'star-rating-reason' ? (x + y) % 5 : layer === 'star-rating' ? (x % 5) + 0.5 : layer === 'storm-level' ? 0 : 100 * frame + 3 * x - 2 * y + native.indexOf(layer);
const fixture = () => createV5Fixture({ nativeLayers: native, nativeValue });
const ctx = { waitUntil() {}, responseCacheEnabled: false };

async function pack(f: ReturnType<typeof fixture>, block: string, day = 0, version = 2): Promise<Response> {
  const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/route-pack?block=${block}&day=${day}&version=${version}`);
  return serveRoutePack(new Request(url), f.bucket, ctx, f.manifest, url);
}

async function samples(f: ReturnType<typeof fixture>, points: readonly { lat: number; lon: number }[], frame: string) {
  const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/samples?points=${points.map(p => `${p.lat},${p.lon}`).join(';')}&frame=${frame}&layers=${ROUTE_LAYERS.join(',')}`);
  const response = await serveSamples(new Request(url), f.bucket, ctx, f.manifest, url);
  const pinned = { manifest: f.manifest, templates: {}, expiresAtMs: Date.parse(f.manifest.expiresAt) };
  return multiPointSampleResponseSchema.parse(await response.json()).points.map(({ sample }) => routeSampleValues(sample.frames[0]!, pinned));
}

describe('route packs', () => {
  const build = (f: ReturnType<typeof fixture>): PinnedBuild => ({ manifest: f.manifest, templates: {}, expiresAtMs: Date.parse(f.manifest.expiresAt) });
  async function fromPacks(f: ReturnType<typeof fixture>, points: readonly { lat: number; lon: number }[], frame: string) {
    const pinned = build(f), { reads, packs } = routePackReads(pinned, points.map(point => ({ ...point, frame })));
    const loaded = new Map<string, RoutePack>();
    for (const { key, block, day } of packs) {
      const response = await pack(f, block.join(','), day);
      expect(response.status).toBe(200);
      loaded.set(key, decodeRoutePack(new Uint8Array(await response.arrayBuffer())));
    }
    return reads.map(read => routePackValues(pinned, read, loaded));
  }
  // Packs keep values to a hundredth, or a tenth past ±327.
  const expectSame = (value: RouteSampleValues | null, truth: RouteSampleValues) => {
    expect(value).not.toBeNull();
    for (const [key, expected] of Object.entries(truth)) {
      const actual = (value as unknown as Record<string, unknown>)[key];
      if (typeof expected === 'number') expect(Math.abs((actual as number) - expected), key).toBeLessThanOrEqual(key === 'windFromDeg' ? 0.5 : 0.051);
      else expect(actual, key).toEqual(expected);
    }
  };
  // Fine grid cell coordinates (the packs' grid) to points, around the fine band's no-lift and unavailable cells and across the seam.
  const at = (f: ReturnType<typeof fixture>, cells: readonly [number, number][]) => {
    const geometry = prepareGridGeometry(routePackSurface(f.manifest.surfaces)!.grid);
    return cells.map(([x, y]) => geometry.gridToGeographic(x, y)!);
  };
  const CELLS: [number, number][] = [[4, 17], [3.5, 17], [4.4, 16.5], [4.6, 17.3], [5.5, 17.5], [5.2, 16.8], [10.3, 17.7], [20, 18], [63.4, 17.2], [0.25, 18.5], [30.1, 16.2], [12, 3], [12.5, 30.5]];

  it('match /samples at cells and between them, at no-lift edges and across the seam', async () => {
    const f = fixture(), frame = f.manifest.frames[1]!.id, points = at(f, CELLS);
    const packed = await fromPacks(f, points, frame), served = await samples(f, points, frame);
    expect(served.some(value => value.noLift)).toBe(true);
    expect(served.some(value => value.liftMslM !== null)).toBe(true);
    packed.forEach((value, i) => expectSame(value, served[i]!));
  });

  it('match /samples in a day that spans two shard groups', async () => {
    const f = createV5Fixture({ nativeLayers: native, nativeValue, frameHours: Array.from({ length: 26 }, (_, i) => i + 1), sampleGroupFrames: 24 });
    const points = at(f, CELLS), pinned = build(f);
    // UTC days split the run at 03:00: the second holds frames 2 to 25, and the groups split at frame 24.
    const days = new Set<number>();
    for (const index of [5, 25]) {
      const frame = f.manifest.frames[index]!.id;
      for (const { day } of routePackReads(pinned, points.map(point => ({ ...point, frame }))).packs) days.add(day);
      const packed = await fromPacks(f, points, frame), served = await samples(f, points, frame);
      expect(served.some(value => value.liftMslM !== null)).toBe(true);
      packed.forEach((value, i) => expectSame(value, served[i]!));
      // The fixture's lift top at fine cell (20, 18) rises 10 m a frame from 310.25 m.
      expect(packed[7]!.liftMslM).toBeCloseTo(310.25 + index * 10, 0);
    }
    expect([...days]).toEqual([1]);
  });

  it('cover the map frames only: a day past the map is refused and an outlook frame reads nothing', async () => {
    const f = createV5Fixture({ nativeLayers: native, nativeValue, frameHours: Array.from({ length: 30 }, (_, i) => i + 1), mapFrameCount: 24 });
    const points = at(f, CELLS), last = f.manifest.frames[23]!.id;
    // UTC days split the run at 03:00: the map's second day holds frames 2 to 23, and frames 24 to 29 are outlook frames.
    const frames = new Uint8Array(await (await pack(f, '0,0', 1)).arrayBuffer());
    expect(decodeRoutePack(frames).frames).toEqual(f.manifest.frames.slice(2, 24).map(frame => frame.id));
    await expect(pack(f, '0,0', 2)).rejects.toMatchObject({ status: 400 });
    const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/route-packs?blocks=0,0;1,0&day=2&version=2`);
    await expect(serveRoutePacks(new Request(url), f.bucket, ctx, f.manifest, url)).rejects.toMatchObject({ status: 400 });
    const packed = await fromPacks(f, points, last), served = await samples(f, points, last);
    packed.forEach((value, i) => expectSame(value, served[i]!));
    expect(routePackReads(build(f), points.map(point => ({ ...point, frame: f.manifest.frames[25]!.id })))).toEqual({ reads: points.map(() => null), packs: [] });
  });

  it('keeps the native hazard donor across a fine-cell boundary and reads legacy packs conservatively', async () => {
    const f = createV5Fixture({ nativeLayers: native,
      nativeValue: (layer, frame, x, y) => layer === 'star-rating-reason' ? x >= 3 ? 14 : 3 : layer === 'star-rating' ? x >= 3 ? 0 : 4 : layer === 'precip-rate' ? 0 : nativeValue(layer, frame, x, y),
      nativeFlags: (layer, _frame, x) => layer === 'star-rating' && x >= 3 ? 1 : 0
    });
    const frame = f.manifest.frames[0]!.id, points = at(f, [[4.98, 18], [5, 18], [5.02, 18]]);
    const served = await samples(f, points, frame), packed = await fromPacks(f, points, frame);
    expect(served.map(value => value.hazard)).toEqual([null, null, 'storm']);
    packed.forEach((value, i) => expectSame(value, served[i]!));
    const pinned = build(f), { reads, packs } = routePackReads(pinned, points.map(point => ({ ...point, frame })));
    const old = new Map<string, RoutePack>();
    for (const { key, block, day } of packs) old.set(key, decodeRoutePack(new Uint8Array(await (await pack(f, block.join(','), day, 1)).arrayBuffer())));
    expect(reads.map(read => routePackValues(pinned, read, old)?.hazard)).toEqual(['hazard-data-missing', 'hazard-data-missing', 'hazard-data-missing']);
    const url = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-pack?block=0,1&day=0`;
    for (const [query, version] of [['', 1], ['&version=2', 2]] as const) {
      const response = await f.request(url + query);
      if (response.status !== 200) throw new Error(await response.text());
      expect(decodeRoutePack(new Uint8Array(await response.arrayBuffer())).version).toBe(version);
    }
  });

  it('reads nothing for a frame past the run or a point off the grid', () => {
    const f = fixture(), { reads, packs } = routePackReads(build(f), [{ lat: 9, lon: 0, frame: null }, { lat: 60, lon: 0, frame: f.manifest.frames[0]!.id }]);
    expect(reads).toEqual([null, null]);
    expect(packs).toEqual([]);
  });

  it('rejects blocks outside the grid and frames past the run', async () => {
    const f = fixture();
    await expect(pack(f, '9,0')).rejects.toMatchObject({ status: 400 });
    await expect(pack(f, '0,0', 5)).rejects.toMatchObject({ status: 400 });
    await expect(pack(f, '0')).rejects.toMatchObject({ status: 400 });
  });

  it('answers several blocks of a day at once, each as its own pack, and keeps to its limits', async () => {
    const f = fixture(), [across, down] = routePackBlocks(routePackSurface(f.manifest.surfaces)!.grid);
    const packs = async (blocks: string, day = '0') => {
      const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/route-packs?blocks=${blocks}&day=${day}&version=2`);
      return serveRoutePacks(new Request(url), f.bucket, ctx, f.manifest, url);
    };
    // Every block of the grid, in an order that is not the grid's.
    const all = Array.from({ length: across * down }, (_, i) => `${i % across},${Math.floor(i / across)}`).reverse();
    expect(all.length).toBeGreaterThan(2);
    const asked = all.slice(0, 8), response = await packs(asked.join(';'));
    expect(response.status).toBe(200);
    const parts = splitRoutePacks(new Uint8Array(await response.arrayBuffer()), asked.length);
    for (const [index, block] of asked.entries()) {
      const single = new Uint8Array(await (await pack(f, block)).arrayBuffer());
      expect(parts[index]).toEqual(single);
      expect(decodeRoutePack(parts[index]!).block.join(',')).toBe(block);
    }
    const again = new Uint8Array(await (await packs(asked.join(';'))).arrayBuffer());
    expect(() => splitRoutePacks(again.subarray(0, again.length - 1), asked.length)).toThrow('cut short');
    expect(() => splitRoutePacks(again, asked.length - 1)).toThrow('cut short');
    // A block twice, a block off the grid, a day past the run, none, and more than the limit.
    for (const bad of [`${asked[0]};${asked[0]}`, `${across},0`, '', '0,0;', Array.from({ length: 9 }, () => '0,0').join(';')]) await expect(packs(bad)).rejects.toMatchObject({ status: 400 });
    await expect(packs('0,0', '9')).rejects.toMatchObject({ status: 400 });
    // A full day's packs: two fit the byte budget, three do not.
    const long = createV5Fixture({ nativeLayers: native, nativeValue, frameHours: Array.from({ length: 26 }, (_, i) => i + 1), sampleGroupFrames: 24 });
    const day = async (blocks: string) => { const url = new URL(`https://api.test/v1/models/gfs/runs/${long.buildId}/route-packs?blocks=${blocks}&day=1&version=2`); return serveRoutePacks(new Request(url), long.bucket, ctx, long.manifest, url); };
    expect(splitRoutePacks(new Uint8Array(await (await day('0,0;1,0')).arrayBuffer()), 2).map(part => decodeRoutePack(part).frames.length)).toEqual([24, 24]);
    await expect(day('0,0;1,0;2,0')).rejects.toMatchObject({ status: 400 });
  });

  it('refuses a grouped answer built from a cached pack that ends short, and drops that entry', async () => {
    const f = fixture(), cache = new MemoryCache(), pending: Promise<unknown>[] = [];
    vi.stubGlobal('caches', { default: cache });
    try {
      const cachedCtx = { waitUntil(promise: Promise<unknown>) { pending.push(promise); } };
      const packs = () => {
        const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/route-packs?blocks=0,0;1,0&day=0&version=2`);
        return serveRoutePacks(new Request(url), f.bucket, cachedCtx, f.manifest, url);
      };
      const whole = new Uint8Array(await (await packs()).arrayBuffer());
      await Promise.all(pending.splice(0));
      const stored = [...cache.entries].filter(([url]) => url.includes('/route-pack?'));
      expect(stored).toHaveLength(2);
      for (const [, entry] of stored) expect(entry.headers.get('x-av-cached-exact')).toBe('1');
      const [key, entry] = stored[0]!;
      entry.bytes = entry.bytes.subarray(0, 1);
      await expect(packs()).rejects.toThrow('ended before its stored length');
      await Promise.all(pending.splice(0));
      expect(cache.entries.has(key)).toBe(false);
      expect(new Uint8Array(await (await packs()).arrayBuffer())).toEqual(whole);
    } finally { vi.unstubAllGlobals(); }
  });

  it('coalesces fine and native shard reads in one pass and scales wide star-reason codes safely', async () => {
    const f = createV5Fixture({ nativeLayers: native,
      nativeValue: (layer, frame, x, y) => layer === 'star-rating-reason' ? 512 + ((x + y) % 7) : nativeValue(layer, frame, x, y)
    });
    const spy = vi.spyOn(f.bucket, 'get');
    const response = await pack(f, '0,1', 0, 2);
    expect(response.status).toBe(200);
    const decoded = decodeRoutePack(new Uint8Array(await response.arrayBuffer()));
    expect(decoded.version).toBe(2);
    const reasonIdx = decoded.native!.layers.indexOf('star-rating-reason');
    expect(reasonIdx).toBeGreaterThanOrEqual(0);
    expect(decoded.native!.scales[reasonIdx]).toBe(10);
    // Each shard key should be read at most once across fine + native layers in a single-block day.
    const shardGets = spy.mock.calls.map(([key]) => String(key)).filter(key => key.includes('/samples/'));
    expect(new Set(shardGets).size).toBe(shardGets.length);
  });

  it('surfaces post-sunset storm-level = 3 in v2 route packs while keeping v1 layout unchanged', async () => {
    const f = createV5Fixture({
      nativeLayers: native,
      nativeValue: (layer, frame, x, y) => layer === 'star-rating' || layer === 'star-rating-reason' || layer === 'precip-rate' ? 0 : layer === 'storm-level' ? (x >= 3 ? 3 : 0) : nativeValue(layer, frame, x, y)
    });
    const frame = f.manifest.frames[0]!.id, points = at(f, [[4.98, 18], [5.02, 18]]);
    const served = await samples(f, points, frame), packed = await fromPacks(f, points, frame);
    expect(served.map(value => value.hazard)).toEqual([null, 'storm']);
    packed.forEach((value, i) => expectSame(value, served[i]!));
    const v1 = decodeRoutePack(new Uint8Array(await (await pack(f, '0,1', 0, 1)).arrayBuffer()));
    expect(v1.layers).not.toContain('storm-level');
  });
});
