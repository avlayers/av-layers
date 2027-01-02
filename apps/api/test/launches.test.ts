import { createHash } from 'node:crypto';
import { gunzipSync as gunzip, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assessHour, checkedHour, launchTileHours, pointCardValues, profileWindAtAgl, pointSelection, readLaunchHours, type PinnedBuild, type PointFrame } from '@av/client';
import { LAYER_IDS, layerSurface, nearestSampleCell, prepareGridGeometry, renderedFrames, type LayerId, type ManifestV5 } from '@av/contracts';
import { historyKeys } from '@av/contracts/history';
import { encodeXcFile, XC_POLARS, xcFileKey } from '@av/contracts/xc-file';
import { decodeLaunchTile, encodeLaunchFile, LAUNCH_FILE_WIND_AGL_M, LAUNCH_LAYERS, launchFileKey, launchHourKey, launchTileAt } from '@av/contracts/launch-file';
import { launchHoursPath } from '@av/contracts/paths';
import { createPointSeriesLoader } from '../../../packages/client/src/client-point';
import { attachNativeProfiles, createV5Fixture, NOW } from './v5-fixture';
import { historyUntil, keptManifest } from '../src/history';
import { manifestBytes, manifestEntries } from '../src/publication';
import { ISOLATE_CACHE_BUDGETS } from '../src/resources';
import { fetchApi, gate, limiter, r2Object, waitContext, workerEnv } from './api-env';

const writer = '../../archive/src/launch-file.js';
type Launch = { latE5: number; lonE5: number };
type Store = { get(key: string, range?: { offset: number; length: number }): Promise<{ bytes: Uint8Array; etag: string } | null>; head(key: string): Promise<{ size: number; etag: string } | null> };
const { buildLaunchFile } = await import(writer) as { buildLaunchFile(store: Store, manifest: ManifestV5, launches: { sites: string; pge: Launch[]; osm: Launch[] }, signal?: AbortSignal, withHours?: boolean): Promise<{ hours?: () => Iterable<{ frame: string; bytes: Uint8Array }>; bytes: Uint8Array; tiles: number; launches: number; largestTile: number }> };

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
const lists: string[] = [];
/** The fixture's API over `objects`, one bucket a set. A range past an object's end is cut short, as R2 cuts it. */
function request(f: Fixture, path: string, objects = f.objects) {
  if (!buckets.has(objects)) buckets.set(objects, { get: async (key: string, options?: { range?: Range }) => {
    if (key.startsWith('launch-hours/') || key.startsWith('launches/') || key.startsWith('history/') && key.endsWith('.bin')) {
      reads.offsets.push(options!.range!.offset);
      const { error } = reads; delete reads.error;
      if (error) throw error;
    }
    const whole = objects.get(key), range = options?.range, part = whole && (range ? whole.slice(range.offset, range.offset + range.length) : whole);
    return part ? { size: whole!.length, ...range && { range }, customMetadata: { sha256: f.shardSha.get(key) }, body: new Blob([part as Uint8Array<ArrayBuffer>]).stream() } : null;
  }, head: async (key: string) => objects.has(key) ? { size: objects.get(key)!.length } : null,
  list: async ({ prefix, startAfter = '', limit, cursor }: { prefix: string; startAfter?: string; limit: number; cursor?: string }) => {
    const keys = [...objects.keys()].filter(key => key.startsWith(prefix) && key > (cursor ?? startAfter)).sort(), page = keys.slice(0, limit);
    lists.push(prefix);
    return { objects: page.map(key => ({ key })), truncated: keys.length > limit, ...keys.length > limit && { cursor: page.at(-1) } };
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
      const { frame, aloft } = stored[i]!, wind = profileWindAtAgl(point.profile, LAUNCH_FILE_WIND_AGL_M);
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

it('uses a donor beyond the pole for the launch and transect, while a profile needs its coordinates', async () => {
  const grid = { kind: 'regular-latlon' as const, width: 32, height: 18, lon0: -180, lat0: -81.25, dx: 11.25, dy: -1, wrapLongitude: true, earthRadiusM: 6371229 };
  const f = attachNativeProfiles(createV5Fixture({ ...options, grid, bounds: [-180, -90, 180, -81] }));
  // The nearest row is 9 at -90.25 degrees. Its index is usable, but its latitude is invalid.
  const launch = at(-89.99, -112.5), base = `/v1/models/${f.manifest.model}/runs/${f.buildId}`;
  const profile = await request(f, `${base}/profile?lat=-89.99&lon=-112.5`);
  expect(await profile.json()).toMatchObject({ cell: null });
  const transect = await request(f, `${base}/transect?points=-89.99,-112.5;-89.25,-112.5&columns=2`);
  expect(await transect.json()).toMatchObject({ columns: [{ status: 'valid', terrainM: 106 }, { status: 'valid', terrainM: 106 }] });
  const file = await buildLaunchFile(storeOf(f), f.manifest, { sites, pge: [launch], osm: [] });
  f.objects.set(launchFileKey(f.manifest.model, f.buildId), file.bytes);
  const tile = await decodeLaunchTile(new Uint8Array(await (await request(f, tilePath(f, launch))).arrayBuffer()));
  expect(tile.groundM[0]).toBe(106);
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

it('requires every frame for launches and only mapped frames for XC in the same bucket', async () => {
  const f = build(), { model, buildId } = f.manifest;
  const bytes = Uint8Array.of(1, 2), sha256 = sha(bytes);
  const tile = { ...launchTileAt(8.8, -115.3125), bytes, sha256 };
  const launch = tilePath(f, pge[0]!), xc = `/v1/models/${model}/runs/${buildId}/xc/0/0/0`;
  const write = (launchFrames: string[], xcFrames: string[]) => {
    f.objects.set(launchFileKey(model, buildId), encodeLaunchFile({ model, buildId, sites, frames: launchFrames }, [tile]));
    f.objects.set(xcFileKey(model, buildId), encodeXcFile({ model, buildId, polars: XC_POLARS, frames: xcFrames }, [{ z: 0, x: 0, y: 0, bytes, sha256 }]));
  };
  const all = f.manifest.frames.map(frame => frame.id), mapped = all.slice(0, 3);
  write(mapped, all);
  for (const path of [launch, xc]) {
    const response = await request(f, path);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ title: 'publication-invalid' });
  }
  write(all, mapped);
  for (const path of [launch, xc]) expect((await request(f, path)).status).toBe(200);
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

describe('the launch history', () => {
  const later = '20270105T060000Z-00000000-0000-4000-8000-000000000001';
  /** A published build kept as `scripts/launch-file.ts` keeps it, read a week after it expired. */
  async function keptRun() {
    const { f } = await published(), { model } = f.manifest, keys = historyKeys(model, f.buildId);
    f.objects.set(keys.file, f.objects.get(launchFileKey(model, f.buildId))!);
    f.objects.set(keys.manifest, gzipSync(f.objects.get(`builds/${model}/${f.buildId}/manifest.json`)!));
    const live = await (await request(f, tilePath(f, pge[0]!))).arrayBuffer();
    vi.setSystemTime(Date.parse(f.manifest.expiresAt) + 7 * 86_400_000);
    const base = `/v1/history/${model}/runs`, tile = tilePath(f, pge[0]!).replace(/^.*\/launches\//, `${base}/${f.buildId}/launches/`);
    const answer = async (path: string, objects = f.objects) => { const response = await request(f, path, objects); return { status: response.status, body: response.ok ? response : await response.json() as { title: string } }; };
    return { f, keys, live, base, tile, answer };
  }

  function historyReader(held?: ReturnType<typeof gate>, f = createV5Fixture()) {
    const { model, buildId } = f.manifest, keys = historyKeys(model, buildId);
    f.objects.set(keys.manifest, gzipSync(JSON.stringify(f.manifest)));
    const head = vi.fn(async (key: string) => f.objects.has(key) ? { size: f.objects.get(key)!.length } : null);
    const get = vi.fn(async (key: string) => {
      if (held) { held.open(); await held.released; }
      return r2Object(f.objects.get(key));
    });
    const bucket = workerEnv({ head, get }).BUCKET;
    const read = (id = buildId, signal = new AbortController().signal) =>
      keptManifest(bucket, model, id, historyUntil(), waitContext().ctx, signal);
    return { f, keys, head, get, bucket, read };
  }

  it('shares a cold historical manifest while each caller can disconnect', async () => {
    const held = gate(), abort = new AbortController();
    const { f, keys, get, head, read } = historyReader(held);
    const owner = expect(read(f.buildId, abort.signal)).rejects.toThrow('disconnected');
    await held.opened;
    const burst = Array.from({ length: 8 }, () => read());
    abort.abort(new Error('disconnected'));
    held.release();
    await owner;
    const results = await Promise.all(burst);
    expect(results.every(result => result.buildId === f.buildId)).toBe(true);
    expect(await read()).toBe(results[0]);
    expect(head.mock.calls).toEqual([[keys.withdrawn]]);
    expect(get.mock.calls.map(([key]) => key)).toEqual([keys.manifest]);
  });

  it('checks withdrawal anew while a previous hour’s read is still pending', async () => {
    const held = gate(), { f, keys, get, head, read } = historyReader(held);
    const old = read();
    await held.opened;
    f.objects.set(keys.withdrawn, new Uint8Array());
    vi.setSystemTime(historyUntil());
    const next = read();
    held.release();
    await expect(next).rejects.toMatchObject({ code: 'not-kept' });
    await expect(old).resolves.toMatchObject({ buildId: f.buildId });
    await expect(read()).rejects.toMatchObject({ code: 'not-kept' });
    expect(head).toHaveBeenCalledTimes(3);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('retries a failed manifest and keeps other buckets independent', async () => {
    const reader = historyReader(), other = historyReader();
    reader.get.mockResolvedValueOnce(r2Object(Uint8Array.of(1)));
    await expect(reader.read()).rejects.toMatchObject({ code: 'publication-invalid' });
    other.f.objects.set(other.keys.withdrawn, new Uint8Array());
    const retry = reader.read();
    await expect(other.read()).rejects.toMatchObject({ code: 'not-kept' });
    await expect(retry).resolves.toMatchObject({ buildId: reader.f.buildId });
    expect(reader.get).toHaveBeenCalledTimes(2);
    expect(other.get).not.toHaveBeenCalled();
  });

  it('fits 64 historical builds and a live read into one parsed manifest budget by evicting older runs', async () => {
    const { bucket, read, f } = historyReader(undefined, createV5Fixture({ frameHours: Array.from({ length: 120 }, (_, i) => i + 1), sampleGroupFrames: 4 }));
    const { model, buildId } = f.manifest;
    const entries = manifestEntries(bucket), json = JSON.stringify(f.manifest);
    const live = () => fetchApi(f.app, `/v1/models/${model}/runs/${buildId}`, workerEnv(bucket));
    expect((await live()).status).toBe(200);
    const charge = entries.bytes, capacity = Math.floor(ISOLATE_CACHE_BUDGETS.manifest / charge);
    expect(charge).toBe(manifestBytes(Buffer.byteLength(json)));
    expect(capacity).toBeLessThan(64);
    for (let i = 0; i < 64; i++) {
      const id = buildId.slice(0, -4) + String(i).padStart(4, '0');
      f.objects.set(historyKeys(model, id).manifest, gzipSync(json.replaceAll(buildId, id)));
      await read(id);
    }
    expect(entries.size).toBe(capacity);
    expect(entries.bytes).toBe(capacity * charge);
    expect(entries.get(`${model}/${buildId}`)).toBeUndefined();
    expect((await live()).status).toBe(200);
    expect(entries.get(`${model}/${buildId}`)).toBeDefined();
    expect(entries.size).toBe(capacity);
    expect(entries.bytes).toBe(capacity * charge);
  });

  it('serves a kept run after its build expired, as it was published', async () => {
    const { f, live, base, tile, answer } = await keptRun();
    expect((await request(f, tilePath(f, pge[0]!))).status).toBe(404);
    const list = await (await request(f, base)).json() as { runs: { buildId: string; created: string }[]; complete: boolean };
    expect(list).toMatchObject({ complete: true, runs: [{ buildId: f.buildId, created: '2026-11-01T00:00:00.000Z' }] });
    // Runs are kept without end: any month since the history began lists its runs, and `first` says how far back they go.
    vi.setSystemTime(Date.parse('2027-03-10T00:00:00Z'));
    const month = async (value: string) => (await request(f, `${base}?month=${value}`)).json() as Promise<{ runs: unknown[]; first?: string; complete: boolean; title?: string }>;
    f.objects.set(historyKeys(f.manifest.model, later).manifest, f.objects.get(historyKeys(f.manifest.model, f.buildId).manifest)!).set(historyKeys(f.manifest.model, later).file, new Uint8Array(1));
    expect(await month('2027-01')).toMatchObject({ from: '2027-01-01', first: '2026-11-01T00:00:00.000Z', complete: true, runs: [{ buildId: later }] });
    lists.length = 0;
    expect(await month('2027-02')).toMatchObject({ first: '2026-11-01T00:00:00.000Z', complete: true, runs: [] });
    expect(lists).toHaveLength(2);
    // Only months the history can hold, so the answers a stranger can make the cache miss on stay few.
    for (const value of ['2026-11', '2027-05', '2027-13', '2027-1', '2027-01-01']) expect((await month(value)).title).toBe('invalid-parameter');
    expect((await (await request(f, `${base}?from=2027-01-01`)).json() as { title: string }).title).toBe('invalid-query');
    f.objects.delete(historyKeys(f.manifest.model, later).manifest);
    f.objects.delete(historyKeys(f.manifest.model, later).file);
    const run = await answer(`${base}/${f.buildId}`);
    expect(run.status).toBe(200);
    expect(await (run.body as Response).json()).toEqual(JSON.parse(new TextDecoder().decode(f.objects.get(`builds/${f.manifest.model}/${f.buildId}/manifest.json`)!)));
    const kept = await answer(tile);
    expect(kept.status).toBe(200);
    expect(new Uint8Array(await (kept.body as Response).arrayBuffer())).toEqual(new Uint8Array(live));
    expect((await (await request(f, tile.replace(/\d+\/\d+$/, '0/0'))).json() as { title: string }).title).toBe('no-launches');
  });

  it('reads a kept run once for all its tiles, and limits its requests', async () => {
    const { f, tile, base, answer } = await keptRun(), other = tilePath(f, pge[2]!).replace(/^.*\/launches\//, `${base}/${f.buildId}/launches/`);
    expect(other).not.toBe(tile);
    reads.offsets = [];
    expect((await answer(tile)).status).toBe(200);
    const second = await request(f, other);
    expect(second.status).toBe(200);
    expect(reads.offsets.filter(offset => offset === 0)).toHaveLength(1);
    expect(second.headers.get('x-av-r2-reads')).toBe('1');
    for (const path of [base, `${base}/${f.buildId}`, tile]) {
      const refused = await fetchApi(f.app, path, workerEnv({}, { NUMERIC_RATE_LIMITER: limiter(false) }));
      expect([refused.status, (await refused.json() as { title: string }).title]).toEqual([429, 'rate-limit-exceeded']);
    }
  });

  it('says the first served run, not a withdrawn or unfinished one before it', async () => {
    const { f, keys, base } = await keptRun(), second = historyKeys(f.manifest.model, later);
    vi.setSystemTime(Date.parse('2027-03-10T00:00:00Z'));
    const objects = new Map(f.objects).set(keys.withdrawn, new Uint8Array(0)).set(second.manifest, f.objects.get(keys.manifest)!).set(second.file, new Uint8Array(1));
    expect(await (await request(f, `${base}?month=2027-01`, objects)).json()).toMatchObject({ first: '2027-01-05T06:00:00.000Z', runs: [{ buildId: later }] });
    // A month before the first served run needs no second list.
    lists.length = 0;
    expect(await (await request(f, `${base}?month=2026-12`, objects)).json()).toMatchObject({ first: '2027-01-05T06:00:00.000Z', runs: [], complete: true });
    expect(lists).toHaveLength(1);
  });

  it('finds the first served run past a page of withdrawn ones, and keeps one answer for every spelling of a request', async () => {
    const { f, keys, base } = await keptRun(), { model } = f.manifest, objects = new Map(f.objects), manifest = f.objects.get(keys.manifest)!;
    vi.setSystemTime(Date.parse('2027-03-10T00:00:00Z'));
    // 340 runs withdrawn at the start of the history: 1,020 keys, more than a list page.
    objects.delete(keys.manifest);
    objects.delete(keys.file);
    for (let i = 0; i < 340; i++) {
      const id = `202612${String(1 + Math.floor(i / 24)).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}0000Z-00000000-0000-4000-8000-000000000000`, own = historyKeys(model, id);
      objects.set(own.file, new Uint8Array(1)).set(own.manifest, manifest).set(own.withdrawn, new Uint8Array(0));
    }
    objects.set(historyKeys(model, later).manifest, manifest).set(historyKeys(model, later).file, new Uint8Array(1));
    lists.length = 0;
    expect(await (await request(f, `${base}?month=2027-01`, objects)).json()).toMatchObject({ first: '2027-01-05T06:00:00.000Z', complete: true, runs: [{ buildId: later }] });
    const once = lists.length;
    expect(once).toBe(3);
    // The cache is keyed on the month alone: no other spelling is a miss that lists again.
    const asked = new Set<string>();
    vi.stubGlobal('caches', { default: { match: async (cached: Request) => { asked.add(new URL(cached.url).pathname + new URL(cached.url).search); return undefined; }, put: async (_request: Request, response: Response) => { await response.arrayBuffer(); } } });
    for (const query of ['month=2027-01', 'month=2027-01&', '&month=2027-01', 'month=2027%2D01', '%6Donth=2027-01']) expect((await request(f, `${base}?${query}`, objects)).status).toBe(200);
    vi.unstubAllGlobals();
    expect([...asked].filter(path => path.startsWith(base))).toHaveLength(1);
  });

  it('leaves out a withdrawn run and one without its manifest, and answers not-kept for it', async () => {
    const { f, keys, base, tile, answer } = await keptRun();
    const withdrawn = new Map(f.objects).set(keys.withdrawn, new Uint8Array(0)), bare = new Map(f.objects);
    bare.delete(keys.manifest);
    for (const objects of [withdrawn, bare]) {
      expect((await (await request(f, base, objects)).json() as { runs: unknown[] }).runs).toEqual([]);
      for (const path of [`${base}/${f.buildId}`, tile]) expect(await answer(path, objects)).toEqual({ status: 404, body: expect.objectContaining({ title: 'not-kept' }) });
    }
  });

  it('rechecks withdrawal on the next UTC hour with the same bucket and warm index', async () => {
    const { f, keys, tile, answer } = await keptRun();
    vi.setSystemTime(Date.parse('2026-11-09T14:59:30Z'));
    expect((await answer(tile)).status).toBe(200);
    f.objects.set(keys.withdrawn, new Uint8Array(0));
    vi.setSystemTime(Date.parse('2026-11-09T14:59:59Z'));
    expect((await answer(tile)).status).toBe(200);
    vi.setSystemTime(Date.parse('2026-11-09T15:00:00Z'));
    expect(await answer(tile)).toEqual({ status: 404, body: expect.objectContaining({ title: 'not-kept' }) });
  });

  it('answers not-kept for a deleted launch file, before or after its index was read', async () => {
    const { keys, f, tile, answer } = await keptRun(), gone = new Map(f.objects);
    gone.delete(keys.file);
    expect(await answer(tile, gone)).toEqual({ status: 404, body: expect.objectContaining({ title: 'not-kept' }) });
    expect((await answer(tile)).status).toBe(200);
    f.objects.delete(keys.file);
    // The index is held: the tile read comes back empty.
    expect(await answer(tile)).toEqual({ status: 404, body: expect.objectContaining({ title: 'not-kept' }) });
  });

  it('refuses a stored manifest that is too large, damaged or of another run, and an id publication never writes', async () => {
    const { f, keys, base, answer } = await keptRun(), path = `${base}/${f.buildId}`, stored = JSON.parse(new TextDecoder().decode(gunzip(f.objects.get(keys.manifest)!)));
    const status = async (bytes: Uint8Array) => { const { status, body } = await answer(path, new Map(f.objects).set(keys.manifest, bytes)); return [status, (body as { title?: string }).title]; };
    expect(await status(gzipSync(new Uint8Array(600 * 1024)))).toEqual([503, 'publication-invalid']);
    expect(await status(Uint8Array.of(1, 2, 3))).toEqual([503, 'publication-invalid']);
    expect(await status(gzipSync(JSON.stringify({ ...stored, buildId: stored.buildId.replace(/1$/, '2') })))).toEqual([503, 'publication-invalid']);
    expect((await answer(`${base}/not-a-build`)).status).toBe(400);
    expect((await answer(`/v1/history/nope/runs`)).status).toBe(404);
  });

  it('lists the last 30 UTC days when no window is asked', async () => {
    const { f, base } = await keptRun();
    lists.length = 0;
    vi.setSystemTime(Date.parse('2026-11-01T00:00:00Z') + 30 * 86_400_000);
    expect((await (await request(f, base)).json() as { runs: unknown[]; from: string })).toMatchObject({ from: '2026-11-02', runs: [] });
    // One list, as before months: the client that asks no month reads no `first`.
    expect(lists).toEqual([`history/v1/${f.manifest.model}/`]);
  });

  it('lists only complete non-withdrawn pairs (Fixture 1), ignores malformed keys and dates, and keeps direct not-kept reads', async () => {
    const { f, base, answer } = await keptRun(), { model } = f.manifest;
    const id = (hour: string, n: number) => `20261108T${hour}0000Z-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
    const a = id('01', 1), b = id('02', 2), c = id('03', 3), d = id('04', 4);
    const oldComplete = '20261001T000000Z-00000000-0000-0000-0000-000000000005';
    const badDate = '20260230T000000Z-00000000-0000-0000-0000-000000000006';
    const objects = new Map<string, Uint8Array>();
    const rawManifest = new TextDecoder().decode(gunzip(f.objects.get(historyKeys(model, f.buildId).manifest)!));
    const manifestFor = (buildId: string) => gzipSync(rawManifest.replaceAll(f.buildId, buildId));
    const fileBytes = f.objects.get(historyKeys(model, f.buildId).file)!;
    // Fixture 1: A complete, B .bin only, C complete + .withdrawn, D .json.gz only.
    objects.set(historyKeys(model, a).file, fileBytes);
    objects.set(historyKeys(model, a).manifest, manifestFor(a));
    objects.set(historyKeys(model, b).file, fileBytes);
    objects.set(historyKeys(model, c).file, fileBytes);
    objects.set(historyKeys(model, c).manifest, manifestFor(c));
    objects.set(historyKeys(model, c).withdrawn, new Uint8Array(0));
    objects.set(historyKeys(model, d).manifest, manifestFor(d));
    // Older than 30 days (excluded by 30-day window) and malformed keys/dates (ignored).
    objects.set(historyKeys(model, oldComplete).file, fileBytes);
    objects.set(historyKeys(model, oldComplete).manifest, manifestFor(oldComplete));
    objects.set(`history/v1/${model}/${badDate}.bin`, fileBytes);
    objects.set(`history/v1/${model}/${badDate}.json.gz`, manifestFor(badDate));
    objects.set(`history/v1/${model}/stray.txt`, new Uint8Array(1));
    objects.set(`history/v1/${model}/${a}.bin.tmp`, new Uint8Array(1));

    const ops: string[] = [];
    const spyingBucket = {
      get: async (key: string) => { ops.push(`get:${key}`); return null; },
      head: async (key: string) => { ops.push(`head:${key}`); return null; },
      list: async ({ prefix, startAfter = '', limit, cursor }: { prefix: string; startAfter?: string; limit: number; cursor?: string }) => {
        ops.push(`list:${prefix}`);
        const keys = [...objects.keys()].filter(key => key.startsWith(prefix) && key > (cursor ?? startAfter)).sort(), page = keys.slice(0, limit);
        return { objects: page.map(key => ({ key })), truncated: keys.length > limit, ...keys.length > limit && { cursor: page.at(-1) } };
      }
    };
    const listed = await fetchApi(f.app, base, workerEnv(spyingBucket, { NUMERIC_RATE_LIMITER: limiter() }));
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ model, from: '2026-10-11', complete: true, runs: [{ buildId: a, created: '2026-11-08T01:00:00.000Z' }] });
    expect(ops).toEqual([`list:history/v1/${model}/`]);

    // Direct reads still return not-kept for withdrawn C, .bin-only B, and manifest-only D's launch tile.
    const { x, y } = launchTileAt(pge[0]!.latE5 / 1e5, pge[0]!.lonE5 / 1e5);
    expect(await answer(`${base}/${c}`, objects)).toEqual({ status: 404, body: expect.objectContaining({ title: 'not-kept' }) });
    expect(await answer(`${base}/${c}/launches/8/${x}/${y}`, objects)).toEqual({ status: 404, body: expect.objectContaining({ title: 'not-kept' }) });
    expect(await answer(`${base}/${b}`, objects)).toEqual({ status: 404, body: expect.objectContaining({ title: 'not-kept' }) });
    expect(await answer(`${base}/${d}/launches/8/${x}/${y}`, objects)).toEqual({ status: 404, body: expect.objectContaining({ title: 'not-kept' }) });
  });

  it('handles page boundaries: omits trailing run on truncated page 5 (Fixture 2), excludes split withdrawal, includes untruncated final page, and surfaces list errors', async () => {
    const { f, base } = await keptRun(), { model } = f.manifest;
    const id = (hour: string, n: number) => `20261108T${hour}0000Z-00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
    const a = id('01', 1), b = id('02', 2), c = id('03', 3);
    const pagedBucket = (pages: readonly (readonly string[])[], failAt?: number) => {
      const calls: string[] = [];
      return {
        calls,
        bucket: {
          get: async () => { calls.push('get'); return null; },
          head: async () => { calls.push('head'); return null; },
          list: async ({ cursor }: { cursor?: string }) => {
            const index = cursor ? Number(cursor) : 0;
            calls.push(`list:${index}`);
            if (failAt === index) throw new Error('R2 list down');
            const page = pages[index] ?? [];
            const truncated = index + 1 < pages.length;
            return { objects: page.map(key => ({ key })), truncated, ...truncated && { cursor: String(index + 1) } };
          }
        }
      };
    };

    // Fixture 2 alone: file on page 4, manifest last on page 5, withdrawal on page 6 -> runs: [], complete: false.
    const fixture2Only = pagedBucket([
      [historyKeys(model, a).file],
      [historyKeys(model, a).withdrawn],
      [],
      [historyKeys(model, b).file],
      [historyKeys(model, b).manifest],
      [historyKeys(model, b).withdrawn]
    ]);
    const resEmpty = await fetchApi(f.app, base, workerEnv(fixture2Only.bucket, { NUMERIC_RATE_LIMITER: limiter() }));
    expect(resEmpty.status).toBe(200);
    expect(await resEmpty.json()).toEqual({ model, from: '2026-10-11', runs: [], complete: false });
    expect(fixture2Only.calls).toEqual(['list:0', 'list:1', 'list:2', 'list:3', 'list:4']);

    // Fixture 2 with an earlier complete pair A and split withdrawal on B (pair on page 1, withdrawn on page 2), trailing C split across pages 4-5 with withdrawal on page 6.
    const fixture2WithPrior = pagedBucket([
      [historyKeys(model, a).file, historyKeys(model, a).manifest, historyKeys(model, b).file, historyKeys(model, b).manifest],
      [historyKeys(model, b).withdrawn],
      [],
      [historyKeys(model, c).file],
      [historyKeys(model, c).manifest],
      [historyKeys(model, c).withdrawn]
    ]);
    const resPrior = await fetchApi(f.app, base, workerEnv(fixture2WithPrior.bucket, { NUMERIC_RATE_LIMITER: limiter() }));
    expect(resPrior.status).toBe(200);
    expect(await resPrior.json()).toEqual({ model, from: '2026-10-11', runs: [{ buildId: a, created: '2026-11-08T01:00:00.000Z' }], complete: false });
    expect(fixture2WithPrior.calls).toEqual(['list:0', 'list:1', 'list:2', 'list:3', 'list:4']);

    // Final untruncated page 5 with file on page 4 and manifest on page 5 -> included with complete: true!
    const untruncated = pagedBucket([
      [historyKeys(model, a).file, historyKeys(model, a).manifest],
      [historyKeys(model, a).withdrawn],
      [],
      [historyKeys(model, b).file],
      [historyKeys(model, b).manifest]
    ]);
    const resComplete = await fetchApi(f.app, base, workerEnv(untruncated.bucket, { NUMERIC_RATE_LIMITER: limiter() }));
    expect(resComplete.status).toBe(200);
    expect(await resComplete.json()).toEqual({ model, from: '2026-10-11', runs: [{ buildId: b, created: '2026-11-08T02:00:00.000Z' }], complete: true });

    // Failed list returns 503 publication-unavailable.
    const failed = pagedBucket([[historyKeys(model, a).file]], 0);
    const resFailed = await fetchApi(f.app, base, workerEnv(failed.bucket, { NUMERIC_RATE_LIMITER: limiter() }));
    expect(resFailed.status).toBe(503);
    expect(await resFailed.json()).toMatchObject({ title: 'publication-unavailable' });
  });
});

function hourPath(f: Fixture, frame: string, { latE5, lonE5 }: Launch) {
  const { x, y } = launchTileAt(latE5 / 1e5, lonE5 / 1e5);
  return launchHoursPath(`/v1/models/${f.manifest.model}/runs/${f.buildId}`, sites, frame, x, y);
}
async function publishHours(f: Fixture, places = { sites, pge, osm }) {
  const { bytes, hours } = await buildLaunchFile(storeOf(f), f.manifest, places, undefined, true);
  const files = [...hours!()];
  for (const { frame, bytes } of files) f.objects.set(launchHourKey(f.manifest.model, f.buildId, places.sites, frame), bytes);
  return { bytes, files };
}

it('matches full-precision map marks for every frame, including cell-centre diagnostics before the launch overlay', async () => {
  const f = build(), { manifest } = f, { bytes, files } = await publishHours(f);
  expect(bytes).toEqual((await buildLaunchFile(storeOf(f), manifest, { sites, pge, osm })).bytes);
  expect(files.map(item => item.frame)).toEqual(renderedFrames(manifest).map(item => item.id));
  const pinned = { manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) } as PinnedBuild;
  const { sample, profile } = pointSelection(pinned, true);
  const grid = manifest.surfaces.find(s => s.kind === 'native')!.grid, geometry = prepareGridGeometry(grid);
  const base = `/v1/models/${manifest.model}/runs/${f.buildId}`;
  let seen = 0, subFloat = 0, duplicate = 0;
  for (const { frame } of files) for (const path of new Set([...pge, ...osm].map(place => hourPath(f, frame, place)))) {
    const response = await request(f, path);
    if (response.status === 404) continue;
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('immutable');
    const answer = await response.json() as { pge: number };
    const rows = readLaunchHours(answer, pinned, frame, sites);
    for (const [index, { lat, lon, point }] of rows.entries()) {
      expect(index < answer.pge ? pge : osm).toContainEqual(at(lat, lon));
      const cell = nearestSampleCell(grid, lat, lon, geometry)!;
      const centre = geometry.gridToGeographic(cell.column, cell.row)!;
      const get = async (route: string, location: { lat: number; lon: number }, layers: readonly LayerId[]) => {
        const response = await request(f, `${base}/${route}lat=${location.lat}&lon=${location.lon}&frame=${frame}&layers=${layers.join(',')}`);
        expect(response.status).toBe(200);
        return (await response.json() as { frames: PointFrame[] }).frames[0]!;
      };
      const here = await get('sample?', { lat, lon }, sample.layers);
      const donor = await get('profile?terrain=model&', centre, profile!.layers);
      expect(point).toEqual({ ...donor, layers: { ...donor.layers, ...here.layers } });
      if (Object.values(here.layers).some(s => s.value !== null && Math.fround(s.value) !== s.value)) subFloat++;
      if (rows.findIndex(row => row.lat === lat && row.lon === lon) < index) duplicate++;
      seen++;
    }
  }
  expect(seen).toBeGreaterThan(20);
  expect(duplicate).toBe(files.length);
  expect(subFloat).toBeGreaterThan(0);
});

it('rejects another frame and damaged rows and leaves missing, dense and non-map hours to ordinary point reads', async () => {
  const f = build(), path = hourPath(f, 'h001', pge[0]!);
  const code = async (path: string) => { const res = await request(f, path); return [res.status, (await res.json() as { title: string }).title]; };
  expect(await code(path)).toEqual([404, 'launches-not-ready']);
  expect(await code(path.replace('/h001/', '/h006/'))).toEqual([404, 'unknown-frame']);
  expect(await code(path.replace(/\/\d+$/, '/256'))).toEqual([400, 'invalid-tile']);
  const { files } = await publishHours(f, { sites, pge: [pge[0]!], osm: [] });
  const key = launchHourKey(f.manifest.model, f.buildId, sites, 'h001');
  vi.setSystemTime(NOW + 60_000);
  f.objects.set(launchHourKey(f.manifest.model, f.buildId, 'other', 'h001'), files[0]!.bytes);
  expect(await code(path.replace('/a1/', '/other/'))).toEqual([503, 'publication-invalid']);
  f.objects.set(key, files[1]!.bytes);
  expect(await code(path)).toEqual([503, 'publication-invalid']);
  f.objects.set(key, Uint8Array.from(files[0]!.bytes, (byte, i) => i === files[0]!.bytes.length - 1 ? byte ^ 1 : byte));
  expect(await code(path)).toEqual([503, 'publication-invalid']);
  await publishHours(f, { sites, pge: Array<Launch>(65).fill(pge[0]!), osm: [] });
  expect(await code(path)).toEqual([404, 'no-launches']);
});
