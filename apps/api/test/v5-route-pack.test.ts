import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { multiPointSampleResponseSchema, type LayerId } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { decodeRoutePack, ROUTE_LAYERS, routePackSurface, type RoutePack } from '@av/contracts/route-pack';
import { routePackReads, routePackValues, routeSampleValues, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { serveSamples } from '../src/sample';
import { serveRoutePack } from '../src/route-pack';
import { NOW, createV5Fixture } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const native = ROUTE_LAYERS.filter(layer => !layer.startsWith('usable-lift')) as LayerId[];
// Smooth fields over the grid; star-rating-reason stays a small integer code.
const nativeValue = (layer: LayerId, frame: number, x: number, y: number) => layer === 'star-rating-reason' ? (x + y) % 5 : layer === 'star-rating' ? (x % 5) + 0.5 : 100 * frame + 3 * x - 2 * y + native.indexOf(layer);
const fixture = () => createV5Fixture({ nativeLayers: native, nativeValue });
const ctx = { waitUntil() {}, responseCacheEnabled: false };

async function pack(f: ReturnType<typeof fixture>, block: string, day = 0): Promise<Response> {
  const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/route-pack?block=${block}&day=${day}`);
  return serveRoutePack(new Request(url), f.bucket, ctx, f.manifest, url);
}

async function samples(f: ReturnType<typeof fixture>, points: readonly { lat: number; lon: number }[], frame: string) {
  const url = new URL(`https://api.test/v1/models/gfs/runs/${f.buildId}/samples?points=${points.map(p => `${p.lat},${p.lon}`).join(';')}&frame=${frame}&layers=${ROUTE_LAYERS.join(',')}`);
  const response = await serveSamples(new Request(url), f.bucket, ctx, f.manifest, url);
  return multiPointSampleResponseSchema.parse(await response.json()).points.map(({ sample }) => routeSampleValues(sample.frames[0]!));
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

  it('match /samples in a later day, past the fine surface\'s frames', async () => {
    const f = createV5Fixture({ nativeLayers: native, nativeValue, frameHours: Array.from({ length: 26 }, (_, i) => i + 1), mapFrameCount: 24 });
    const frame = f.manifest.frames[25]!.id, points = at(f, CELLS);
    const packed = await fromPacks(f, points, frame), served = await samples(f, points, frame);
    expect(served.every(value => value.liftMslM === null && !value.covered)).toBe(true);
    packed.forEach((value, i) => expectSame(value, served[i]!));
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
});
