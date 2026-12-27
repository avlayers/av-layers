import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assessHour, checkedHour, launchTileHours, pointCardValues, profileWindAtAgl, pointSelection, type PinnedBuild, type PointFrame } from '@av/client';
import { LAYER_IDS, layerSurface, type LayerId, type ManifestV5 } from '@av/contracts';
import { decodeLaunchTile, LAUNCH_LAYERS, launchFileKey, launchTileAt } from '@av/contracts/launch-file';
import { createPointSeriesLoader } from '../../../packages/client/src/client-point';
import { attachNativeProfiles, createV5Fixture, NOW } from './v5-fixture';
import { fetchApi, limiter, workerEnv } from './api-env';

const writer = '../../archive/src/launch-file.js';
type Launch = { latE5: number; lonE5: number };
type Store = { get(key: string, range?: { offset: number; length: number }): Promise<{ bytes: Uint8Array; etag: string } | null>; head(key: string): Promise<{ size: number; etag: string } | null> };
const { buildLaunchFile } = await import(writer) as { buildLaunchFile(store: Store, manifest: ManifestV5, launches: { sites: string; pge: Launch[]; osm: Launch[] }): Promise<{ bytes: Uint8Array; tiles: number; launches: number; largestTile: number }> };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const native = LAYER_IDS.filter(layer => layerSurface(layer) === 'native');
/** Rough enough that neighbouring cells, frames and the donor all differ; some cells hold a hazard, no lift, or nothing. */
function nativeValue(layer: LayerId, frame: number, x: number, y: number): number | null {
  const wave = Math.sin(x * 1.7 + y * 2.3 + frame * 0.9 + layer.length);
  switch (layer) {
    case 'star-rating': return (x + y + frame) % 11 / 2;
    case 'star-rating-reason': return 1 + (x + frame) % 6;
    case 'storm-level': return (x + frame) % 4;
    case 'wind-gust-10m': return (frame + y) % 5 === 0 ? null : 9 + 6 * wave;
    case 'precip-rate': return Math.max(0, wave);
    default: return 300 + 250 * wave;
  }
}
const options = { nativeLayers: native, nativeValue, frameHours: [1, 2, 3, 6, 9], mapFrameCount: 3, sampleGroupFrames: 2,
  nativeFlags: (layer: LayerId, frame: number, x: number, y: number) => nativeValue(layer, frame, x, y) === null ? 2
    : layer === 'star-rating' && (x + frame) % 3 === 0 ? 1 : layer === 'thermal-velocity' ? 32 | 4 : 0 };
const build = () => attachNativeProfiles(createV5Fixture(options), { levels: 3, groupSize: 2, profile: (frame, x, y) => (x + frame) % 7 === 0 ? { modelTerrainM: 100 + x * 10 + y, status: 'unavailable', levels: [] }
  : { modelTerrainM: 100 + x * 10 + y, surfacePressureHpa: 980, status: 'valid', levels: [0, 1, 2].map(i => ({ pressureHpa: 900 - i * 50, heightM: 700 + i * 400 + x,
    temperatureC: 15 - i * 4, dewPointC: 8 - i * 3, uWindMps: 2 + x + i + frame, vWindMps: y - 4 * i, omegaPaS: 0.1 })) } });
type Fixture = ReturnType<typeof build>;
type Range = { offset: number; length: number };
const buckets = new WeakMap<Map<string, Uint8Array>, unknown>();
/** The ranges read of each launch file, and an error the next one gives. */
const reads: { offsets: number[]; error?: Error } = { offsets: [] };
/** The fixture's API over `objects`, one bucket a set. A range past an object's end is cut short, as R2 cuts it. */
function request(f: Fixture, path: string, objects = f.objects) {
  if (!buckets.has(objects)) buckets.set(objects, { get: async (key: string, options?: { range?: Range }) => {
    if (key.startsWith('launches/')) {
      reads.offsets.push(options!.range!.offset);
      const { error } = reads; delete reads.error;
      if (error) throw error;
    }
    const whole = objects.get(key), range = options?.range, part = whole && (range ? whole.slice(range.offset, range.offset + range.length) : whole);
    return part ? { size: whole!.length, ...range && { range }, customMetadata: { sha256: f.shardSha.get(key) }, body: new Blob([part as Uint8Array<ArrayBuffer>]).stream() } : null;
  } });
  return fetchApi(f.app, path, workerEnv(buckets.get(objects), { NUMERIC_RATE_LIMITER: limiter() }));
}
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const storeOf = (f: Fixture): Store => ({
  get: async (key, range) => { const bytes = f.objects.get(key); return bytes ? { bytes: range ? bytes.subarray(range.offset, range.offset + range.length) : bytes, etag: sha(bytes) } : null; },
  head: async key => { const bytes = f.objects.get(key); return bytes ? { size: bytes.length, etag: sha(bytes) } : null; }
});
/** Inside a cell, on a node, sharing a donor, past the fine surface, between two cells, on the wrapped seam, and (last of `pge`) outside the model. */
const at = (lat: number, lon: number): Launch => ({ latE5: Math.round(lat * 1e5), lonE5: Math.round(lon * 1e5) });
const pge = [at(8.8, -115.3125), at(8.81, -115.3), at(9, -180), at(8.25, 40.4), at(7.6, 40.9), at(7.2, 33.3), at(6.5, 12), at(8.5, 174.375), at(8.5, 179), at(-1.5, 3)], osm = [at(8.8, -115.3125), at(8.3, 41)], sites = 'a1';
async function published() {
  const f = build(), file = await buildLaunchFile(storeOf(f), f.manifest, { sites, pge, osm });
  f.objects.set(launchFileKey(f.manifest.model, f.buildId), file.bytes);
  return { f, file };
}
const tilePath = (f: Fixture, { latE5, lonE5 }: Launch) => { const { x, y } = launchTileAt(latE5 / 1e5, lonE5 / 1e5); return `/v1/models/${f.manifest.model}/runs/${f.buildId}/launches/8/${x}/${y}`; };
const rounded = (value: unknown): unknown => typeof value === 'number' ? Math.fround(value) : value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rounded(item)])) : value;

/** Holds every launch of the file to its point forecast, and counts the hours, those with wind aloft, and those outside a surface's lift or stars. */
async function compare(f: Fixture, lists: readonly (readonly ['pge' | 'osm', readonly Launch[]])[]) {
  const pinned = { manifest: f.manifest, templates: {}, expiresAtMs: Date.parse(f.manifest.expiresAt) } as PinnedBuild;
  let hours = 0, winds = 0, liftOutside = 0, starsOutside = 0;
  for (const [source, list] of lists) for (const launch of list) {
    const response = await request(f, tilePath(f, launch));
    expect(response.status).toBe(200);
    const tile = await decodeLaunchTile(new Uint8Array(await response.arrayBuffer()));
    expect(tile.sites).toBe(sites);
    const from = source === 'pge' ? 0 : tile.pge, to = source === 'pge' ? tile.pge : tile.pge + tile.osm;
    const index = Array.from({ length: to - from }, (_, i) => from + i).find(i => tile.latE5[i] === launch.latE5 && tile.lonE5[i] === launch.lonE5);
    expect(index).toBeDefined();
    const read = (route: string) => async (frames: readonly string[], layers: readonly LayerId[]) => {
      const answer = await request(f, `/v1/models/${f.manifest.model}/runs/${f.buildId}/${route}?lat=${launch.latE5 / 1e5}&lon=${launch.lonE5 / 1e5}&frame=${frames.join(',')}&layers=${layers.join(',')}`);
      expect(answer.status).toBe(200);
      return await answer.json() as { frames: PointFrame[] };
    };
    const { frames } = await createPointSeriesLoader(pinned, read('sample'), read('profile'), () => {}, undefined, true).load('forecast');
    const stored = launchTileHours(tile, index!, pinned);
    expect(stored).toHaveLength(frames.length);
    for (const [i, point] of frames.entries()) {
      const { frame, aloft } = stored[i]!, wind = profileWindAtAgl(point.profile, 750);
      const kept = Object.fromEntries(Object.entries(point.layers).filter(([layer]) => (LAUNCH_LAYERS as readonly string[]).includes(layer)));
      expect(Object.keys(kept).length).toBeGreaterThan(10);
      expect(frame).toEqual({ id: point.id, validTime: point.validTime, intervalStart: point.intervalStart, intervalEnd: point.intervalEnd, layers: rounded(kept) });
      expect(aloft).toEqual(rounded(wind));
      expect({ ...assessHour(frame, pinned), checked: checkedHour(assessHour(frame, pinned)) })
        .toEqual({ ...assessHour({ ...point, layers: rounded(point.layers) as PointFrame['layers'] }, pinned), checked: checkedHour(assessHour(point, pinned)) });
      const card = pointCardValues(frame, pinned, { aloft }), whole = pointCardValues(point, pinned);
      for (const key of ['windMps', 'gustMps', 'windFromDeg', 'liftMslM', 'climbMps', 'dryTopMslM'] as const) {
        if (whole[key] == null) expect(card[key], key).toBe(whole[key]); else expect(card[key], key).toBeCloseTo(whole[key]!, 3);
      }
      expect([card.noLift, card.cloudBase]).toEqual([whole.noLift, whole.cloudBase]);
      liftOutside += frame.layers['usable-lift-msl']?.status === 'outside-domain' ? 1 : 0;
      starsOutside += frame.layers['star-rating']?.status === 'outside-domain' ? 1 : 0;
      hours++; winds += aloft ? 1 : 0;
      expect(tile.groundM[index!]).toBe(point.profile?.modelTerrainM ?? NaN);
    }
  }
  return { hours, winds, liftOutside, starsOutside, pinned };
}

it('holds each launch as its point forecast reads, hour by hour', async () => {
  const { f, file } = await published(), { hours, winds, liftOutside, pinned } = await compare(f, [['pge', pge.slice(0, -1)], ['osm', osm]]);
  expect(file.launches).toBe(pge.length + osm.length - 1);
  expect(hours).toBe((pge.length + osm.length - 1) * f.manifest.frames.length);
  expect(winds).toBeGreaterThan(0);
  expect(liftOutside).toBeGreaterThan(0);
  // The point forecast has no lift past the map's last hour; neither has the file.
  expect(pointSelection(pinned, true).sample.frames!.size).toBe(3);
});

it('keeps a launch at the edge that only the fine surface covers', async () => {
  const f = attachNativeProfiles(createV5Fixture({ ...options, nativeActive: (_x, y) => y === 14 })), edge = at(8.8, -115.3125), inland = at(3, 3);
  const file = await buildLaunchFile(storeOf(f), f.manifest, { sites, pge: [edge, inland, at(-1.5, 3)], osm: [] });
  f.objects.set(launchFileKey(f.manifest.model, f.buildId), file.bytes);
  expect(file.launches).toBe(2);
  const { hours, liftOutside, starsOutside } = await compare(f, [['pge', [edge, inland]]]);
  // The edge has lift and no stars on the map's 3 hours, the inland launch stars and no lift; neither has lift past them.
  expect([hours, liftOutside, starsOutside]).toEqual([10, 3, 5]);
});

it('refuses a tile of another build, and reads the frames asked for', async () => {
  const { f } = await published(), { manifest } = f, tile = await decodeLaunchTile(new Uint8Array(await (await request(f, tilePath(f, pge[0]!))).arrayBuffer()));
  expect(launchTileHours(tile, 0, f, index => index === 1).map(hour => hour.frame.id)).toEqual([manifest.frames[1]!.id]);
  for (const changed of [{ buildId: 'other' }, { frames: manifest.frames.slice(1) }, { frames: [...manifest.frames].reverse() }]) {
    expect(() => launchTileHours(tile, 0, { manifest: { ...manifest, ...changed } })).toThrow('another build');
  }
  expect(() => launchTileHours(tile, tile.pge + tile.osm, f)).toThrow('No such launch');
});

it('leaves out a layer the build lacks', async () => {
  const f = attachNativeProfiles(createV5Fixture({ ...options, nativeLayers: native.filter(layer => layer !== 'visibility' && layer !== 'storm-level') }));
  const file = await buildLaunchFile(storeOf(f), f.manifest, { sites, pge, osm });
  f.objects.set(launchFileKey(f.manifest.model, f.buildId), file.bytes);
  const tile = await decodeLaunchTile(new Uint8Array(await (await request(f, tilePath(f, pge[0]!))).arrayBuffer()));
  expect(tile.layers).toEqual(LAUNCH_LAYERS.filter(layer => layer !== 'visibility' && layer !== 'storm-level'));
});

it('tells a run without a file from a tile without launches', async () => {
  const f = build(), path = tilePath(f, pge[0]!), code = async (at: string) => { const response = await request(f, at); return [response.status, (await response.json() as { title: string }).title]; };
  expect(await code(path)).toEqual([404, 'launches-not-ready']);
  f.objects.set(launchFileKey(f.manifest.model, f.buildId), (await buildLaunchFile(storeOf(f), f.manifest, { sites, pge, osm })).bytes);
  // The absence is kept for a minute.
  expect(await code(path)).toEqual([404, 'launches-not-ready']);
  vi.setSystemTime(NOW + 61_000);
  expect((await request(f, path)).status).toBe(200);
  expect(await code(path.replace(/\d+\/\d+$/, '0/0'))).toEqual([404, 'no-launches']);
  for (const bad of ['7/1/1', '8/256/0', '8/01/0']) expect(await code(path.replace(/8\/\d+\/\d+$/, bad))).toEqual([400, 'invalid-tile']);
  // Withdrawn after its index was read.
  f.objects.delete(launchFileKey(f.manifest.model, f.buildId));
  expect(await code(path)).toEqual([404, 'launches-not-ready']);
});

it('reads the index again after a tile read that failed', async () => {
  const { f } = await published(), path = tilePath(f, pge[0]!);
  expect((await request(f, path)).status).toBe(200);
  reads.offsets = []; reads.error = new Error('R2 failed');
  expect((await request(f, tilePath(f, pge[2]!))).status).toBe(503);
  expect((await request(f, path)).status).toBe(200);
  expect(reads.offsets.filter(offset => offset === 0)).toHaveLength(1);
});

it('refuses a damaged file and one of another build', async () => {
  const { f, file } = await published(), key = launchFileKey(f.manifest.model, f.buildId), path = tilePath(f, pge[0]!);
  const status = async (bytes: Uint8Array) => {
    const response = await request(f, path, new Map(f.objects).set(key, bytes));
    return [response.status, response.ok ? null : (await response.json() as { title: string }).title];
  };
  expect(await status(file.bytes)).toEqual([200, null]);
  expect(await status(file.bytes.slice(0, 40))).toEqual([503, 'publication-invalid']);
  expect(await status(file.bytes.map((byte, i) => i < 300 ? byte : byte ^ 1))).toEqual([503, 'publication-invalid']);
  // Written anew under an index already read: one refusal, then the new file.
  const anew = await buildLaunchFile(storeOf(f), f.manifest, { sites, pge: [...pge, ...osm], osm: [] });
  expect((await request(f, path)).status).toBe(200);
  f.objects.set(key, anew.bytes);
  expect([(await request(f, path)).status, (await request(f, path)).status]).toEqual([503, 200]);
  const other = build();
  other.manifest.buildId = other.manifest.buildId.replace(/1$/, '2');
  expect(await status((await buildLaunchFile(storeOf(other), other.manifest, { sites, pge, osm })).bytes)).toEqual([503, 'publication-invalid']);
});
