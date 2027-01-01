import { waitFor } from '~tests/wait-for.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pointSeriesSelection } from '@av/client';
import { getProduct } from '@av/contracts/models';
import * as contracts from '@av/contracts';
import {
  CELL_BYTES, MAX_PROFILE_LEVELS, LAYER_IDS, layerSurface, profileResponseSchema, sampleResponseV5Schema,
  STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED, type LayerId
} from '@av/contracts';
import {
  FINE_CELL, FINE_CELL_OUTPUT,
  WIND_FINE_CELL_BYTES, WIND_FINE_TILE_SIZE, encodeTileMask, liftOverviewLayout, liftOverviewStrides, toBytePlanes, windLayout
} from '@av/contracts/wind-data';
import { dewpointFromGfsV16RhC } from '@av/thermodynamics';
import { nativeColumnCloudDiagnostics, nativeColumnHumidityAtHeight } from '@av/soaring';
import { prepareShardedSamplePackLayout } from '@av/records/sample-pack';
import { profileRecordBytes } from '@av/records/profile-pack';
import { coverageMemory } from '../src/coverage';
import { inFlightAllocationBytes, MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST } from '../src/resources';
import { readPointFineTerrainM } from '../src/wind-data';
import { createApp } from '../src/index';
import { apiRequest, bodyOf, fetchApi, gate, limiter, MemoryCache, pointerCopies, rangeCalls, sha256Hex, storeManifest, storeMapData, waitContext, workerEnv, wrapGet } from './api-env';
import { NOW, attachNativeProfiles, createGroupedV5Fixture, createV5Fixture, finePoint, nativePoint } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

function nativeValue(layer: LayerId, _frame: number, x: number): number | null {
  const values: Partial<Record<LayerId, number>> = {
    'precip-rate': 2, 'thermal-velocity': 2, 'thermal-top-msl': 700, 'pbl-height-agl': 700,
    'sensible-heat-flux': 150, 'latent-heat-flux': 50, 'surface-lcl-msl': 1350, 'cape-jkg': 30,
    'cloud-cover-total': 80, 'cloud-cover-low': 25, 'sfc-temp-c': 20, 'sfc-dewpoint-c': 10,
    'mslp-hpa': 1010, 'wind-10m-u': 3, 'wind-10m-v': 4, 'wind-gust-10m': 8,
    'bl-mean-wind-u': 2, 'bl-mean-wind-v': 1
  };
  return layer === 'sfc-temp-c' ? 20 + x * 0.01 : values[layer] ?? null;
}
const layers = LAYER_IDS.filter(layer => layerSurface(layer) === 'native');
const fixture = () => attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue }));
type Fixture = ReturnType<typeof fixture>;
const path = (f: Fixture, query = 'lat=8.8&lon=-115.3125') => `/v1/models/gfs/runs/${f.buildId}/profile?${query}`;
const ranges = (f: Fixture) => rangeCalls(f.get);
/** A one-column grid whose every row is one native cell. */
const column = { kind: 'regular-latlon' as const, width: 1, height: 18, lon0: -180, lat0: 17, dx: 360, dy: -1, wrapLongitude: true, earthRadiusM: 6371229 };
/** Declares the largest profile records on every shard so profile reads exceed the byte budget. */
function maxLevels(f: Fixture) {
  const profiles = f.manifest.surfaces.find(surface => surface.kind === 'native')!.profiles!;
  profiles.levelCount = MAX_PROFILE_LEVELS; profiles.recordBytes = profileRecordBytes(MAX_PROFILE_LEVELS);
  for (const group of profiles.groups) for (const shard of group.shards) shard.bytes = shard.storedCells * group.frameCount * profiles.recordBytes;
  storeManifest(f);
}
/** Holds every range read until `release()`, counting active and peak reads. */
function holdRanges(f: Fixture, match = (_key: string) => true) {
  const hold = { ...gate(), active: 0, peak: 0, calls: 0 }, original = f.get.getMockImplementation()!;
  f.get.mockImplementation(async (key, options) => {
    if (!options?.range || !match(key)) return original(key, options);
    hold.calls++; hold.active++; hold.peak = Math.max(hold.peak, hold.active); hold.open();
    try { await hold.released; return await original(key, options); } finally { hold.active--; }
  });
  return hold;
}
const profileReads = (f: Fixture) => ranges(f).filter(([key]) => key.includes('/profiles/'));

async function read(response: Response) {
  const bytes = await response.arrayBuffer(), text = new TextDecoder().decode(bytes);
  expect(response.status, text).toBe(200);
  expect(response.headers.get('etag')).toBe(`"${sha256Hex(new Uint8Array(bytes))}"`);
  return profileResponseSchema.parse(JSON.parse(text));
}
const assertReleased = (f: Fixture) => {
  expect(coverageMemory(f.bucket).leaseRefs).toBe(0);
  expect(coverageMemory(f.bucket).leasedBytes).toBe(0);
  expect(inFlightAllocationBytes()).toBe(0);
};

function splitLastNativePacks(f: Fixture) {
  const surface = f.manifest.surfaces.find(surface => surface.kind === 'native')!;
  const split = <T extends { key: string; sha256: string; firstBlock: number; blockCount: number; storedCells: number; bytes: number }>(shards: readonly T[], channels: number, recordBytes: number): T[] => {
    if (shards.length !== 1) throw new Error('Fixture expects one original shard');
    const original = shards[0]!, source = f.objects.get(original.key)!;
    const layout = prepareShardedSamplePackLayout(surface.grid, f.native.mask.coverage.blockIds, channels, undefined, recordBytes);
    return Array.from({ length: layout.blockCount }, (_, ordinal) => {
      const block = layout.block(ordinal), bytes = source.slice(block.byteOffset, block.byteOffset + block.byteLength);
      const key = original.key.replace(/(b|\/)0\.bin$/, (_match, prefix: string) => `${prefix}${ordinal}.bin`);
      const sha256 = sha256Hex(bytes);
      f.objects.set(key, bytes); f.shardSha.set(key, sha256);
      return { ...original, firstBlock: ordinal, blockCount: 1, storedCells: bytes.length / (channels * recordBytes), bytes: bytes.length, key, sha256,
        ...('blockShard' in original ? { blockShard: ordinal } : {}) };
    });
  };
  const samples = surface.samples;
  const lastSample = samples.shards[samples.shards.length - 1]!, start = samples.shards.findIndex(shard => shard.group === lastSample.group);
  samples.shards.splice(start, samples.shards.length - start, ...split(samples.shards.slice(start), lastSample.frameCount * surface.layers.length, CELL_BYTES));
  const profiles = surface.profiles!, last = profiles.groups[profiles.groups.length - 1]!;
  last.shards = split(last.shards, last.frameCount, profiles.recordBytes);
  storeManifest(f);
  return surface;
}

describe('native profile API', () => {
  it('reuses scalar and profile layout bindings with the response cache disabled', async () => {
    const f = fixture();
    const scalar = vi.spyOn(contracts, 'assertSampleLayoutBindingV5');
    const profile = vi.spyOn(contracts, 'assertProfileLayoutBindingV5');
    const request = () => fetchApi(f.app, path(f), workerEnv(f.bucket, { AV_RESPONSE_CACHE: 'off' }));
    const cold = await read(await request());
    const warm = await request();
    expect(warm.headers.get('x-av-response-cache')).toBe('bypass');
    expect(await read(warm)).toEqual(cold);
    expect(scalar).toHaveBeenCalledTimes(1);
    expect(profile).toHaveBeenCalledTimes(1);
    assertReleased(f);
  });

  it.each([false, true])('honors declared scalar/profile partitions with grouped samples=%s', async grouped => {
    const varyingTemperature = (layer: LayerId, frame: number, x: number) => layer === 'sfc-temp-c'
      ? nativeValue(layer, frame, x)! + frame : nativeValue(layer, frame, x);
    const options = { nativeLayers: layers, nativeValue: varyingTemperature };
    const f = attachNativeProfiles(grouped ? createGroupedV5Fixture({ ...options, groups: [[1], [2, 3]] })
      : createV5Fixture({ ...options, frameHours: [1, 2, 3] }), { groupSize: grouped ? 1 : 3 });
    splitLastNativePacks(f);
    const point = nativePoint(20, 8), result = await read(await f.request(path(f, `lat=${point.lat}&lon=${point.lon}&frame=h003,h001`)));
    expect(result.cell?.index).toBe(8 * 32 + 20);
    expect(result.frames.map(frame => frame.id)).toEqual(['h001', 'h003']);
    for (const [index, frame] of result.frames.entries()) {
      expect(frame.profile.modelTerrainM).toBe(120);
      expect(frame.profile.levels[0]!.temperatureC).toBe(15 + 2 * index);
      expect(frame.profile.levels[0]!.uWindMps).toBe(22);
      expect(frame.layers['sfc-temp-c']!.value).toBeCloseTo(20.2 + 2 * index);
    }
    expect(profileReads(f).some(([key]) => key.endsWith('-b1.bin'))).toBe(true);
    const scalar = sampleResponseV5Schema.parse(await (await f.sample(point.lat, point.lon, '&frame=h003&layers=sfc-temp-c')).json());
    expect(scalar.frames[0]!.layers['sfc-temp-c']!.value).toBe(result.frames[1]!.layers['sfc-temp-c']!.value);
    assertReleased(f);
  });

  it.each(['samples', 'profiles'] as const)('rejects malformed declared %s partitions before numeric reads', async kind => {
    const f = fixture(), surface = splitLastNativePacks(f);
    const shards = kind === 'samples' ? surface.samples.shards : surface.profiles!.groups[0]!.shards;
    shards[1]!.firstBlock = 0;
    storeManifest(f);
    const result = await f.request(path(f));
    expect(result.status).toBe(503); await result.body?.cancel();
    expect(ranges(f)).toHaveLength(0); assertReleased(f);
  });

  it.each(['temperature', 'pressure', 'height', 'ground'] as const)('preserves %s gaps and only suppresses dependent point diagnostics', async missing => {
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue }), { levels: 3,
      profile: (_frame, x) => ({ modelTerrainM: missing === 'ground' ? null : 100 + x, surfacePressureHpa: 1000,
        status: missing === 'ground' ? 'unavailable' : 'valid', levels: [
          { pressureHpa: 980, heightM: 200, temperatureC: 20, dewPointC: 10, uWindMps: 2, vWindMps: 3, omegaPaS: null },
          { pressureHpa: missing === 'pressure' ? null : 940, heightM: missing === 'height' ? null : 400,
            temperatureC: missing === 'temperature' ? null : 17, dewPointC: 8, uWindMps: 5, vWindMps: 6, omegaPaS: null },
          { pressureHpa: 850, heightM: 1000, temperatureC: 10, dewPointC: 5, uWindMps: 7, vWindMps: 8, omegaPaS: null }
        ] }) });
    const response = await f.request(path(f));
    expect(response.status).toBe(200);
    const body = profileResponseSchema.parse(await response.json());
    for (const frame of body.frames) {
      expect(frame.profile.levels).toHaveLength(3);
      expect(frame.profile.levels[1]!.uWindMps).toBe(5);
      expect(frame.profile.surfacePressureHpa).toBe(1000);
      expect(frame.derived.mixedLayerLclM).toBeNull();
      if (missing === 'temperature') expect(frame.profile.levels[1]!.temperatureC).toBeNull();
      if (missing === 'pressure') expect(frame.profile.levels[1]!.pressureHpa).toBeNull();
      if (missing === 'height') expect(frame.profile.levels[1]!.heightM).toBeNull();
      if (missing === 'ground') {
        expect(frame.profile.modelTerrainM).toBeNull(); expect(frame.profile.status).toBe('unavailable');
        expect(frame.derived.dryHcritM).toBeNull();
      }
      if (missing === 'height' || missing === 'ground') expect(frame.derived.blTopWindSpeedMps).toBeNull();
      else expect(frame.derived.blTopWindSpeedMps).toBeCloseTo(Math.hypot(6, 7));
    }
    assertReleased(f);
  });

  it('publishes profile and batch schemas in OpenAPI', async () => {
    const f = fixture(), response = await f.request('/openapi.json');
    expect(response.status).toBe(200);
    const spec = await response.json() as { paths: Record<string, { get: { parameters: { name: string }[]; responses: Record<string, unknown> } }> };
    const root = '/v1/models/{model}/runs/{buildId}';
    expect(spec.paths[`${root}/samples`]!.get.parameters.map(parameter => parameter.name)).toContain('points');
    expect(spec.paths[`${root}/profile`]!.get.parameters.map(parameter => parameter.name)).toEqual(expect.arrayContaining(['lat', 'lon', 'frame', 'layers']));
    expect(spec.paths[`${root}/profile`]!.get.responses['409']).toBeDefined();
  });

  it.each([
    { location: 'a cell center', point: nativePoint(6, 8), donorX: 6, donorWindU: 3 },
    { location: 'an off-node point', point: nativePoint(5.75, 8.2), donorX: 6, donorWindU: 3, pointWindU: 2 },
    { location: 'the midpoint between cell centers', point: nativePoint(5.5, 8), donorX: 5, donorWindU: -1, pointWindU: 1 },
    { location: 'the longitude seam midpoint', point: nativePoint(31.5, 8), donorX: 31, donorWindU: 103, pointWindU: 41 }
  ])('uses one native cell for scalar layers, levels, and derived diagnostics at $location', async ({ point, donorX, donorWindU, pointWindU }) => {
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers,
      nativeValue: (layer, frame, x) => layer === 'wind-10m-u' ? 3 + 4 * (x - 6) : nativeValue(layer, frame, x) }));
    const body = await read(await f.request(path(f, `lat=${point.lat}&lon=${point.lon}&frame=all`)));
    if (pointWindU !== undefined) {
      const sample = await f.sample(point.lat, point.lon, '&frame=all&layers=wind-10m-u');
      expect(sample.status).toBe(200);
      const pointSamples = sampleResponseV5Schema.parse(await sample.json());
      expect(pointSamples.frames.map(frame => frame.layers['wind-10m-u']?.value)).toEqual([pointWindU, pointWindU]);
      expect(pointSamples.frames.every(frame => frame.layers['wind-10m-u']?.interpolated)).toBe(true);
    }
    expect(body.lat).toBe(point.lat); expect(body.lon).toBe(point.lon);
    expect(body.cell).toEqual({ index: 8 * 32 + donorX, ...nativePoint(donorX, 8), surfaceId: 'native' });
    expect(body.frames).toHaveLength(2);
    const terrainM = 100 + donorX, temperatureC = Math.fround(20 + donorX * 0.01), levelWindU = 2 + donorX;
    for (const frame of body.frames) {
      expect(frame.profile).toMatchObject({ status: 'valid', modelTerrainM: terrainM, surfacePressureHpa: 987.6 });
      expect(frame.profile.levels.map(level => level.uWindMps)).toEqual([levelWindU, levelWindU]);
      expect(Object.keys(frame.layers).sort()).toEqual([...layers].sort());
      expect(frame.layers['sfc-temp-c']).toMatchObject({ value: temperatureC, interpolated: false, surfaceId: 'native' });
      expect(frame.layers['wind-10m-u']).toMatchObject({ value: donorWindU, interpolated: false, surfaceId: 'native' });
      const input = { terrainM, surfacePressureHpa: 987.6, surfaceTemperatureC: temperatureC, surfaceDewPointC: 10,
        levels: frame.profile.levels.map(level => ({ ...level, heightM: level.heightM ?? NaN,
          temperatureC: level.temperatureC ?? NaN, uMps: level.uWindMps, vMps: level.vWindMps })) };
      const cloud = nativeColumnCloudDiagnostics(input, 700);
      expect(frame.derived.mixedLayerLclM).toBeCloseTo(cloud.mixedLayerLclM!);
      expect(frame.derived.effectiveCloudLimitM).toBeCloseTo(cloud.effectiveCloudLimitM!);
      expect(frame.derived.blTopWindSpeedMps).toBeCloseTo(Math.hypot(levelWindU, -3));
      expect(frame.derived.wind10mSpeedMps).toBeCloseTo(Math.hypot(donorWindU, 4));
    }
    expect(profileReads(f)).toHaveLength(1);
    expect(f.get.mock.calls.some(([key]) => key.startsWith('coverage/') && key.includes(f.fine.surface.coverage.hash))).toBe(false);
    assertReleased(f);
  });

  it('defaults extended profiles to the first frame and supports bounded complete-field pages', async () => {
    const frameHours = Array.from({ length: 144 }, (_, index) => index + 1);
    const f = attachNativeProfiles(createV5Fixture({ grid: column, nativeLayers: layers, nativeValue, mapFrameCount: 24, frameHours }), { levels: 21, groupSize: 16 });
    const first = await read(await f.request(path(f, 'lat=9&lon=-180')));
    expect(first.frames.map(frame => frame.id)).toEqual(['h001']);
    expect(first.frames[0]!.profile.levels).toHaveLength(21);
    expect(Object.keys(first.frames[0]!.layers)).toHaveLength(layers.length);
    const selection = f.manifest.frames.slice(0, 24).map(frame => frame.id).join(',');
    const body = await read(await f.request(path(f, `lat=9&lon=-180&frame=${selection}`)));
    expect(body.frames).toHaveLength(24);
    expect(body.frames.length * Object.keys(body.frames[0]!.layers).length).toBeGreaterThan(256);
    const before = ranges(f).length, all = await f.request(path(f, 'lat=9&lon=-180&frame=all'));
    expect(all.status).toBe(429); await all.body?.cancel();
    expect(ranges(f)).toHaveLength(before);
    assertReleased(f);
  });

  it('serves complete diagnostics for a layer subset even when the old representation is cached', async () => {
    const f = fixture(), query = 'lat=8.8&lon=-115.3125&frame=h002';
    const staleKey = new URL(`https://api.test${path(f, `${query}&layers=wind-10m-u,wind-10m-v`)}`);
    staleKey.searchParams.set('__representation', 'profile-v2');
    const stale = JSON.stringify({ frames: [{ id: 'h002', derived: { usableLiftTopV2M: null } }] });
    const cache = {
      match: vi.fn(async (request: Request) => request.url === staleKey.href ? new Response(stale, { headers: { etag: '"old-profile"' } }) : undefined),
      put: vi.fn(async (_request: Request, response: Response) => { await response.arrayBuffer(); })
    };
    vi.stubGlobal('caches', { default: cache });
    const body = await read(await f.request(path(f, `${query}&layers=wind-10m-v,wind-10m-u`)));
    expect(body.frames.map(frame => frame.id)).toEqual(['h002']);
    expect(Object.keys(body.frames[0]!.layers)).toEqual(['wind-10m-u', 'wind-10m-v']);
    expect(body.frames[0]!.profile.levels).toHaveLength(2);
    expect(body.frames[0]!.derived.usableLiftTopV2M).not.toBeNull();
    expect(body.frames[0]!.derived.blTopWindSpeedMps).not.toBeNull();
    expect(body.frames[0]!.derived.cuPotentialM).toBe(-650);
    expect(body.frames[0]!.derived.cumulus).toBe(false);
    assertReleased(f);
  });

  it('retains nocturnal profiles, clouds and winds while thermal outputs remain zero', async () => {
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers,
      nativeValue: (layer, frame, x) => layer === 'thermal-velocity' ? 0 : layer === 'thermal-top-msl' ? 100 + x : nativeValue(layer, frame, x) }));
    const body = await read(await f.request(path(f)));
    for (const frame of body.frames) {
      expect(frame.profile.status).toBe('valid'); expect(frame.profile.levels).toHaveLength(2);
      expect(frame.layers['thermal-velocity']!.value).toBe(0);
      expect(frame.layers['cloud-cover-total']!.value).toBe(80);
      expect(frame.derived.wind10mSpeedMps).toBe(5);
      expect(frame.derived.blTopWindSpeedMps).toBeGreaterThan(0);
      expect(frame.derived.cumulus).toBe(false); expect(frame.derived.overdeveloped).toBe(false);
    }
  });

  it.each([
    { terrain: 500.4, top: 500.4, velocity: 0, packed: 500, topWind: Math.hypot(3, 12), shear: 8 },
    { terrain: 500.6, top: 500.6, velocity: 0, packed: 501, topWind: Math.hypot(3, 12.02), shear: 8.02 },
    { terrain: 500.4, top: 500.45, velocity: 2, packed: 500, topWind: 5, shear: 0 },
    { terrain: 500.6, top: 500.8, velocity: 0.2, packed: 501, topWind: 5, shear: 0 }
  ])('selects the native layer top across V1 terrain rounding for terrain $terrain and top $top', async ({ terrain, top, velocity, packed, topWind, shear }) => {
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers,
      nativeValue: (layer, frame, x) => layer === 'thermal-velocity' ? velocity : layer === 'thermal-top-msl' ? top
        : layer === 'pbl-height-agl' ? 500 : nativeValue(layer, frame, x) }), {
      profile: () => ({ modelTerrainM: terrain, surfacePressureHpa: 1000, status: 'valid', levels: [
        { pressureHpa: 980, heightM: 600, temperatureC: 18, dewPointC: 9, uWindMps: 3, vWindMps: 4, omegaPaS: null },
        { pressureHpa: 920, heightM: 1100, temperatureC: 15, dewPointC: 7, uWindMps: 3, vWindMps: 14, omegaPaS: null }
      ] })
    });
    const body = await read(await f.request(path(f)));
    const frame = body.frames[0]!;
    expect(frame.profile.modelTerrainM).toBe(packed);
    expect(frame.layers['thermal-top-msl']!.value).toBe(Math.fround(top));
    expect(frame.derived.blTopWindSpeedMps).toBeCloseTo(topWind, 5);
    expect(frame.derived.blWindShearMps).toBeCloseTo(shear, 5);
    if (velocity > 0) expect(frame.derived.overdeveloped).not.toBeNull();
    assertReleased(f);
  });

  it('returns outside-domain frames without reading scalar or profile ranges', async () => {
    const f = fixture(), body = await read(await f.request(path(f, 'lat=-50&lon=0')));
    expect(body.cell).toBeNull();
    expect(body.frames.every(frame => frame.profile.status === 'outside-domain' && frame.profile.surfacePressureHpa === null && !frame.profile.levels.length)).toBe(true);
    expect(body.frames.every(frame => Object.values(frame.layers).every(layer => layer.status === 'outside-domain'))).toBe(true);
    expect(ranges(f)).toHaveLength(0); assertReleased(f);
  });

  it('reports profiles unavailable for a retained build without them', async () => {
    const f = createV5Fixture(), response = await f.request(path(f));
    expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ title: 'profile-unavailable' });
    expect(ranges(f)).toHaveLength(0);
  });

  it.each(['lat=91&lon=0', 'lat=0&lon=181', 'lat=NaN&lon=0', 'lat=0&lon=0&layers=usable-lift-msl'])('rejects invalid native profile selection: %s', async query => {
    const f = fixture(), response = await f.request(path(f, query));
    expect(response.status).toBe(400); await response.body?.cancel();
    expect(ranges(f)).toHaveLength(0);
  });

  it.each(['missing', 'sha256', 'range', 'short', 'codec'] as const)('fails closed for %s profile data and releases leases', async defect => {
    const f = fixture(), surface = f.manifest.surfaces.find(surface => surface.kind === 'native')!, key = surface.profiles!.groups[0]!.shards[0]!.key;
    if (defect === 'missing') f.objects.delete(key);
    if (defect === 'sha256') f.shardSha.set(key, '0'.repeat(64));
    if (defect === 'codec') f.objects.get(key)!.fill(0);
    if (defect === 'range' || defect === 'short') wrapGet(f.get, (object, objectKey, options) => {
      if (objectKey !== key || !object || !options?.range) return object;
      if (defect === 'range') return { ...object, range: { ...options.range, offset: options.range.offset + 1 } };
      return { ...object, body: bodyOf(new Uint8Array(options.range.length - 1)) };
    });
    const response = await f.request(path(f));
    expect(response.status).toBe(503); await response.body?.cancel(); assertReleased(f);
  });

  it('rejects oversized profile responses before coverage reads', async () => {
    const f = attachNativeProfiles(createV5Fixture({ frameHours: Array.from({ length: 85 }, (_, index) => index + 1) }), { groupSize: 1 });
    maxLevels(f);
    const response = await f.request(path(f, 'lat=8.8&lon=-115.3125&frame=all'));
    expect(response.status).toBe(429); expect(await response.json()).toMatchObject({ title: 'sample-limit' });
    expect(f.get.mock.calls.some(([key]) => key.startsWith('coverage/'))).toBe(false);
    expect(ranges(f)).toHaveLength(0); assertReleased(f);
  });

  it('charges the packed span between selected frames before numeric reads', async () => {
    const f = attachNativeProfiles(createV5Fixture({ grid: column, frameHours: Array.from({ length: 85 }, (_, index) => index + 1) }));
    maxLevels(f);
    const response = await f.request(path(f, 'lat=9&lon=-180&frame=h001,h085'));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ detail: 'Selected profile ranges exceed the byte budget' });
    expect(ranges(f)).toHaveLength(0); assertReleased(f);
  });

  it('bounds profile and scalar concurrency together at eight reads and coalesces scalar group spans across pages', async () => {
    const f = attachNativeProfiles(createGroupedV5Fixture({ groups: [[1], [2], [3], [4], [5], [6]], nativeLayers: layers, nativeValue }), { groupSize: 1 });
    const hold = holdRanges(f), pending = f.request(path(f, 'lat=8.8&lon=-115.3125&frame=all'));
    try { await waitFor(() => expect(hold.active).toBe(8)); } finally { hold.release(); }
    expect((await read(await pending)).frames).toHaveLength(6);
    expect(hold.peak).toBe(8);
    expect(hold.peak).toBeLessThanOrEqual(MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST);
    expect(hold.active).toBe(0); assertReleased(f);

    const shared = attachNativeProfiles(createGroupedV5Fixture({ groups: [[1, 2, 3, 4]], nativeLayers: layers, nativeValue }), { groupSize: 1 });
    const scalar = holdRanges(shared, key => key.includes('/samples/'));
    const first = shared.request(path(shared, 'lat=8.8&lon=-115.3125&frame=h001,h002'));
    const second = shared.request(path(shared, 'lat=8.8&lon=-115.3125&frame=h003,h004'));
    // Both pages must reach their profile reads before the shared scalar read can finish.
    try { await waitFor(() => expect(profileReads(shared)).toHaveLength(4)); } finally { scalar.release(); }
    const [firstRes, secondRes] = await Promise.all([first, second]);
    expect((await read(firstRes)).frames.map(frame => frame.id)).toEqual(['h001', 'h002']);
    expect((await read(secondRes)).frames.map(frame => frame.id)).toEqual(['h003', 'h004']);
    expect(scalar.calls).toBe(1);
    assertReleased(shared);

    // Near-limit requests fall back to narrow scalar channel spans instead of exceeding MAX_SAMPLE_RANGE_BYTES.
    const nearLimit = attachNativeProfiles(createGroupedV5Fixture({ grid: column, nativeLayers: layers, nativeValue,
      groups: [Array.from({ length: 24 }, (_, i) => i + 1), Array.from({ length: 49 }, (_, i) => 25 + i)] }), {
      levels: 255,
      profile: () => ({ modelTerrainM: 100, surfacePressureHpa: 987.6, status: 'valid', levels: Array.from({ length: 255 }, (_, index) =>
        ({ pressureHpa: 1000 - index * 2, heightM: 600 + index * 50, temperatureC: 15, dewPointC: 10, uWindMps: 2, vWindMps: -3, omegaPaS: 0.1 })) })
    });
    const nearRes = await nearLimit.request(path(nearLimit, 'lat=9&lon=-180&frame=h001,h073'));
    expect(nearRes.status).toBe(200);
    expect((await read(nearRes)).frames.map(frame => frame.id)).toEqual(['h001', 'h073']);
    assertReleased(nearLimit);
  });

  it('releases an aborted profile request while its R2 owner drains', async () => {
    const f = fixture(), hold = holdRanges(f), controller = new AbortController(), owners = waitContext();
    const pending = f.app.fetch(apiRequest(path(f), { signal: controller.signal }), workerEnv(f.bucket, { AV_RESPONSE_CACHE: 'off' }), owners.ctx);
    await hold.opened; controller.abort();
    const response = await pending;
    expect(response.status).toBe(499); await response.body?.cancel();
    expect(coverageMemory(f.bucket).leaseRefs).toBe(0);
    hold.release(); await owners.settle(); assertReleased(f);
  });

  it.each(['profile', 'samples'] as const)('applies rate and query middleware to /%s before binary work', async endpoint => {
    const f = fixture(), app = createApp({ products: { gfs: f.product } });
    const query = endpoint === 'profile' ? 'lat=9&lon=-180' : 'points=9,-180', url = `/v1/models/gfs/runs/${f.buildId}/${endpoint}?${query}`;
    const denied = await fetchApi(app, url, workerEnv(f.bucket, { SAMPLE_RATE_LIMITER: limiter(false) }));
    expect(denied.status).toBe(429); await denied.body?.cancel(); expect(f.get).not.toHaveBeenCalled();
    const duplicate = await fetchApi(app, `${url}&${query}`, workerEnv(f.bucket));
    expect(duplicate.status).toBe(400); await duplicate.body?.cancel(); expect(f.get).not.toHaveBeenCalled();
  });

  it('keeps public blWindShearMps and buoyancyShearRatio endpoint-defined across cold and warm profile-v5 cache reads', async () => {
    const scalars: Partial<Record<LayerId, number>> = { 'wind-10m-u': 2, 'wind-10m-v': 0, 'thermal-top-msl': 1100, 'thermal-velocity': 2.4 };
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue: (layer, frame, x) => scalars[layer] ?? nativeValue(layer, frame, x) }), {
      levels: 3,
      profile: () => ({ modelTerrainM: 100, surfacePressureHpa: 990, status: 'valid', levels: [
        { pressureHpa: 950, heightM: 450, temperatureC: 22, dewPointC: 8, uWindMps: 14, vWindMps: 0, omegaPaS: null },
        { pressureHpa: 900, heightM: 900, temperatureC: 18, dewPointC: 6, uWindMps: 2, vWindMps: 0, omegaPaS: null },
        { pressureHpa: 850, heightM: 1400, temperatureC: 14, dewPointC: 3, uWindMps: 2, vWindMps: 0, omegaPaS: null }
      ] })
    });
    const entries = new Map<string, Response>();
    vi.stubGlobal('caches', { default: {
      match: vi.fn(async (req: Request) => entries.get(req.url)?.clone()),
      put: vi.fn(async (req: Request, res: Response) => { entries.set(req.url, res.clone()); })
    } });
    const issue = () => fetchApi(f.app, path(f, 'lat=8.8&lon=-115.3125&frame=h001'), workerEnv(f.bucket));
    const cold = await read(await issue());
    const warmRes = await issue();
    expect(warmRes.headers.get('x-av-response-cache')).toBe('hit');
    const warm = await read(warmRes);
    expect(cold.frames[0]!.derived.blWindShearMps).toBe(0);
    expect(cold.frames[0]!.derived.buoyancyShearRatio).toBeCloseTo(2.4 / 0.2, 4);
    expect(warm).toEqual(cold);
    assertReleased(f);
  });

  it('returns derived usableLiftTopV2M and overdeveloped for liquid-vapor-pressure GFS columns and bypasses profile-v4 cache', async () => {
    const scalars: Partial<Record<LayerId, number>> = {
      'sfc-temp-c': -2, 'sfc-dewpoint-c': -16, 'surface-lcl-msl': 1950, 'thermal-top-msl': 2000, 'thermal-velocity': 2.6 };
    const level = (pressureHpa: number, heightM: number, temperatureC: number, uWindMps: number) =>
      ({ pressureHpa, heightM, temperatureC, dewPointC: dewpointFromGfsV16RhC(temperatureC, 98), uWindMps, vWindMps: 0, omegaPaS: null });
    const columnValue = (layer: LayerId, frame: number, x: number) => scalars[layer] ?? nativeValue(layer, frame, x);
    const normalized = attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue: columnValue }), {
      levels: 2, profile: () => ({ modelTerrainM: 200, surfacePressureHpa: 990, status: 'valid', levels: [level(880, 1000, -18, 6), level(790, 2000, -19, 8)] })
    });
    // Seed a stale profile-v4 entry (v2 cloud limit) to verify the bump to profile-v5
    const staleKey = new URL(`https://api.test${path(normalized, 'lat=8.8&lon=-115.3125&frame=h001')}`);
    staleKey.searchParams.set('__representation', 'profile-v4');
    vi.stubGlobal('caches', { default: {
      match: vi.fn(async (req: Request) => req.url === staleKey.href
        ? new Response(JSON.stringify({ frames: [{ id: 'h001', derived: { usableLiftTopV2M: 1000, overdeveloped: true } }] })) : undefined),
      put: vi.fn(async (_req: Request, res: Response) => { await res.arrayBuffer(); })
    } });
    const derived = (await read(await normalized.request(path(normalized, 'lat=8.8&lon=-115.3125&frame=h001')))).frames[0]!.derived;
    expect(derived.overdeveloped).toBe(false);
    expect(derived.usableLiftTopV2M!).toBeGreaterThan(1800);
    expect(derived.mixedLayerLclM!).toBeGreaterThan(0);
    assertReleased(normalized);
  });

  it('preserves single-donor stored cloud flags across 0.01 C dewpoint packing on v3+ and falls back on legacy v2', async () => {
    const scalars: Partial<Record<LayerId, number>> = {
      'sfc-temp-c': 20, 'sfc-dewpoint-c': 14, 'surface-lcl-msl': 850, 'thermal-top-msl': 2000, 'thermal-velocity': 2.4
    };
    const buildCase = (topDewPointC: number, support: number, legacyV2 = false) => {
      const f = attachNativeProfiles(createV5Fixture({
        nativeLayers: layers,
        nativeValue: (layer, frame, x) => scalars[layer] ?? nativeValue(layer, frame, x),
        nativeFlags: (layer, frame, x) => {
          const v = scalars[layer] ?? nativeValue(layer, frame, x);
          if (v === null) return STATUS_UNAVAILABLE;
          return layer === 'thermal-velocity' || layer === 'thermal-top-msl' ? STATUS_VALID | support : STATUS_VALID;
        }
      }), {
        levels: 2,
        profile: () => ({
          modelTerrainM: 100, surfacePressureHpa: 1000, status: 'valid',
          levels: [
            { pressureHpa: 900, heightM: 1000, temperatureC: 11, dewPointC: 8, uWindMps: 3, vWindMps: 4, omegaPaS: null },
            { pressureHpa: 800, heightM: 2000, temperatureC: 3.48, dewPointC: topDewPointC, uWindMps: 4, vWindMps: 5, omegaPaS: null }
          ]
        })
      });
      if (legacyV2) {
        const earlier = (d: typeof f.manifest.descriptors, from: string, to: string) => ({
          ...d,
          layers: Object.fromEntries(Object.entries(d.layers).map(([id, layer]) => [id, layer.methodId === from ? { ...layer, methodId: to } : layer])),
          methods: Object.fromEntries(Object.entries(d.methods).map(([id, method]) => id === from ? [to, { ...method, id: to }] : [id, method]))
        });
        f.manifest.descriptors = ['soaring', 'cloud', 'wind'].reduce(
          (d, group) => earlier(d, `native-${group}-v3`, `native-${group}-v2`),
          f.manifest.descriptors
        );
        f.manifest.method = {
          ...f.manifest.method,
          id: [...new Set(f.manifest.layers.map(layer => f.manifest.descriptors.layers[layer]!.methodId))].join('+')
        };
        storeManifest(f);
      }
      return f;
    };

    const query = 'lat=8.8&lon=-115.3125&frame=h001';
    const cuCapped = SUPPORT_CUMULUS | SUPPORT_CLOUD_CAPPED;

    // Td = 1.196 C (unquantized RH = 84.992% < 85%, stored SUPPORT_OVERDEVELOPED = 0) packs to 1.20 C (packed RH = 85.017% >= 85%).
    // Also seed a stale profile-v5 cache entry (overdeveloped: true) to verify the bump to profile-v6 bypasses it.
    const boundary = buildCase(1.196, cuCapped);
    const staleKey = new URL(`https://api.test${path(boundary, query)}`);
    staleKey.searchParams.set('__representation', 'profile-v5');
    const cachePut = vi.fn(async (_req: Request, res: Response) => { await res.arrayBuffer(); });
    vi.stubGlobal('caches', { default: {
      match: vi.fn(async (req: Request) => req.url === staleKey.href
        ? new Response(JSON.stringify({ frames: [{ id: 'h001', derived: { overdeveloped: true } }] })) : undefined),
      put: cachePut
    } });
    const boundaryFrame = (await read(await boundary.request(path(boundary, query)))).frames[0]!;
    vi.unstubAllGlobals();
    const profilePuts = cachePut.mock.calls
      .map(([req]) => new URL((req as Request).url))
      .filter(url => url.pathname.endsWith('/profile'));
    expect(profilePuts).toHaveLength(1);
    expect(profilePuts[0]!.searchParams.get('__representation')).toBe('profile-v7:map-v1:none');
    const packedRh = nativeColumnHumidityAtHeight({
      terrainM: boundaryFrame.profile.modelTerrainM!,
      surfaceTemperatureC: 20, surfaceDewPointC: 14,
      levels: boundaryFrame.profile.levels.map(l => ({ ...l, heightM: l.heightM!, temperatureC: l.temperatureC!, uMps: l.uWindMps, vMps: l.vWindMps }))
    }, 2000);
    expect(boundaryFrame.profile.levels[1]!.dewPointC).toBe(1.2);
    expect(packedRh).toBeGreaterThanOrEqual(85);
    expect(boundaryFrame.layers['thermal-velocity']!.support).toBe(cuCapped);
    expect(boundaryFrame.derived.cumulus).toBe(true);
    expect(boundaryFrame.derived.overdeveloped).toBe(false);
    expect(boundaryFrame.derived.cloudCapped).toBe(true);
    assertReleased(boundary);

    // Control: Td = 1.194 C packs to 1.19 C (packed RH < 85%) and agrees with stored SUPPORT_OVERDEVELOPED = 0.
    const control = buildCase(1.194, cuCapped);
    const controlFrame = (await read(await control.request(path(control, query)))).frames[0]!;
    expect(controlFrame.profile.levels[1]!.dewPointC).toBe(1.19);
    expect(controlFrame.derived.cumulus).toBe(true);
    expect(controlFrame.derived.overdeveloped).toBe(false);
    expect(controlFrame.derived.cloudCapped).toBe(true);
    assertReleased(control);

    // Stored SUPPORT_OVERDEVELOPED = 1 is preserved even when packed Td = 1.19 C would recompute false.
    const storedOd = buildCase(1.194, cuCapped | SUPPORT_OVERDEVELOPED);
    const storedOdFrame = (await read(await storedOd.request(path(storedOd, `${query}&layers=sfc-temp-c`)))).frames[0]!;
    expect(storedOdFrame.derived.cumulus).toBe(true);
    expect(storedOdFrame.derived.overdeveloped).toBe(true);
    expect(storedOdFrame.derived.cloudCapped).toBe(true);
    assertReleased(storedOd);

    // Legacy v2 build falls back to recomputed cloud flags from packed profile levels.
    const legacy = buildCase(1.196, cuCapped, true);
    const legacyFrame = (await read(await legacy.request(path(legacy, query)))).frames[0]!;
    expect(legacyFrame.profile.levels[1]!.dewPointC).toBe(1.2);
    expect(legacyFrame.derived.overdeveloped).toBe(true);
    assertReleased(legacy);
  });

  function attachTerrain(f: Fixture, mask?: number) {
    const native = f.manifest.surfaces.find(s => s.kind === 'native')!;
    const fine = f.manifest.surfaces.find(s => s.kind === 'fine')!;
    const prefix = `builds/gfs/${f.buildId}/map-data`;
    const putObj = (key: string, bytes: Uint8Array) => {
      const digest = sha256Hex(bytes);
      f.objects.set(key, bytes);
      f.shardSha.set(key, digest);
      return { bytes: bytes.byteLength, sha256: digest };
    };
    const fineLayout = windLayout(fine.grid.width, fine.grid.height, WIND_FINE_TILE_SIZE);
    const fineTilesAcross = Math.ceil(fine.grid.width / WIND_FINE_TILE_SIZE);
    const fineChunks = Array.from({ length: fineLayout.count }, () => new Uint8Array(fineLayout.chunkBytes));
    const setFineCell = (col: number, row: number, elevationM: number, output = true) => {
      const tile = Math.floor(row / WIND_FINE_TILE_SIZE) * fineTilesAcross + Math.floor(col / WIND_FINE_TILE_SIZE);
      const pos = ((row % WIND_FINE_TILE_SIZE) * WIND_FINE_TILE_SIZE + (col % WIND_FINE_TILE_SIZE)) * WIND_FINE_CELL_BYTES;
      const view = new DataView(fineChunks[tile]!.buffer);
      view.setInt16(pos + FINE_CELL.terrain, elevationM, true);
      view.setUint8(pos + FINE_CELL.mslFlags, output ? STATUS_VALID : STATUS_OUTSIDE);
      view.setUint8(pos + FINE_CELL.aglFlags, output ? STATUS_VALID : STATUS_OUTSIDE);
      view.setUint8(pos + FINE_CELL.packed, output ? (STATUS_VALID | FINE_CELL_OUTPUT) : STATUS_OUTSIDE);
    };
    // Fill every fine cell with flat 2000 m terrain by default, then carve distinct point scenarios.
    for (let r = 0; r < fine.grid.height; r++) for (let c = 0; c < fine.grid.width; c++) setFineCell(c, r, 2000, true);
    const fineGeom = contracts.prepareGridGeometry(fine.grid);
    const valleyCell = { c: 12, r: 16 }, boundaryCell = { c: 16, r: 16 }, summitCell = { c: 20, r: 16 }, oceanCell = { c: 24, r: 16 };
    setFineCell(valleyCell.c, valleyCell.r, 999, true);
    setFineCell(boundaryCell.c, boundaryCell.r, 1000, true);
    setFineCell(summitCell.c, summitCell.r, 2600, true);
    setFineCell(oceanCell.c, oceanCell.r, 0, false);

    setFineCell(12, 17, 0, false);
    setFineCell(10, 16, 0);
    setFineCell(11, 16, -75);
    const first = new DataView(fineChunks[0]!.buffer);
    const pos = (column: number) => (16 * WIND_FINE_TILE_SIZE + column) * WIND_FINE_CELL_BYTES;
    first.setUint8(pos(10) + FINE_CELL.aglFlags, STATUS_OUTSIDE | SUPPORT_CUMULUS);
    first.setUint8(pos(11) + FINE_CELL.mslFlags, STATUS_OUTSIDE | SUPPORT_CUMULUS);
    first.setUint8(pos(26) + FINE_CELL.packed, FINE_CELL_OUTPUT | STATUS_UNAVAILABLE);
    first.setUint8(pos(27) + FINE_CELL.packed, 0x20);
    first.setUint8(pos(28) + 9, 1);
    if (fine.grid.width > 64 && fine.grid.height > 64) {
      setFineCell(63, 63, 2100);
      setFineCell(64, 63, 2200);
      setFineCell(63, 64, 2300);
      setFineCell(64, 64, 2588);
    }
    const fineMask = mask === undefined ? undefined : encodeTileMask(Uint8Array.of(mask), fineLayout.count);
    const stored = fineChunks.filter((_, i) => mask === undefined || mask & (1 << i));
    const finePlanes = stored.map(chunk => toBytePlanes(chunk, WIND_FINE_CELL_BYTES));
    const fineBin = new Uint8Array(finePlanes.reduce((sum, c) => sum + c.byteLength, 0));
    const fineIdx = new Uint8Array(finePlanes.length * 32);
    for (let i = 0, off = 0; i < finePlanes.length; i++) {
      fineBin.set(finePlanes[i]!, off);
      off += finePlanes[i]!.byteLength;
      fineIdx.set(Buffer.from(sha256Hex(finePlanes[i]!), 'hex'), i * 32);
    }
    const windTileSize = 16;
    const windLayoutInfo = windLayout(native.grid.width, native.grid.height, windTileSize, 2);
    const dummyWind = new Uint8Array(windLayoutInfo.count * windLayoutInfo.chunkBytes);
    const dummyWindIdx = new Uint8Array(windLayoutInfo.count * 32);
    const lift = liftOverviewStrides(fine.grid).map(stride => {
      const { count: total, chunkBytes } = liftOverviewLayout(fine.grid, stride, stride === 2 ? stored.length : undefined);
      return { stride, shards: [{ bytes: total * chunkBytes, sha256: 'a'.repeat(64), indexSha256: 'b'.repeat(64), count: total }] };
    });
    const frameRefs = f.manifest.frames.map(frame => {
      const fineBinRef = putObj(`${prefix}/${frame.id}/fine-0.bin`, fineBin);
      const fineIdxRef = putObj(`${prefix}/${frame.id}/fine-0.idx`, fineIdx);
      const windBinRef = putObj(`${prefix}/${frame.id}/wind-0.bin`, dummyWind);
      const windIdxRef = putObj(`${prefix}/${frame.id}/wind-0.idx`, dummyWindIdx);
      const descBytes = new TextEncoder().encode(JSON.stringify({
        version: 6, fineMask, frame: frame.id, levels: 2, tileSize: windTileSize, fineTileSize: WIND_FINE_TILE_SIZE,
        wind: [{ ...windBinRef, indexSha256: windIdxRef.sha256, count: windLayoutInfo.count }],
        fine: [{ ...fineBinRef, indexSha256: fineIdxRef.sha256, count: stored.length }],
        lift
      }));
      const descRef = putObj(`${prefix}/${frame.id}.json`, descBytes);
      return { id: frame.id, ...descRef };
    });
    const mapDataRef = storeMapData(f, frameRefs);
    f.manifest.mapData = mapDataRef;
    storeManifest(f);
    const ptrKey = 'catalog/gfs/latest.json';
    const ptr = contracts.storedModelPointerSchema.parse(JSON.parse(new TextDecoder().decode(f.objects.get(ptrKey)!)));
    ptr.retained[0]!.mapData = mapDataRef;
    f.objects.set(ptrKey, new TextEncoder().encode(JSON.stringify(ptr)));

    const atCell = (cell: { c: number; r: number }) => {
      const pt = fineGeom.gridToGeographic(cell.c, cell.r)!;
      return `lat=${pt.lat}&lon=${pt.lon}&frame=h001,h002`;
    };

    return { prefix, entry: ptr.retained[0]!, atCell, valleyCell, boundaryCell, summitCell, oceanCell };
  }

  it.each([true, false])('keeps model and point responses distinct while sharing native ranges (model first %s)', async modelFirst => {
    const f = fixture();
    const { atCell, valleyCell, prefix } = attachTerrain(f);
    const point = path(f, atCell(valleyCell)), model = point + '&terrain=model';
    const cache = new MemoryCache();
    vi.stubGlobal('caches', { default: cache });
    try {
      const get = (url: string) => fetchApi(f.app, url, workerEnv(f.bucket));
      expect((await get(point + '&terrain=other')).status).toBe(400);
      const first = await read(await get(modelFirst ? model : point));
      expect(f.get.mock.calls.some(([key]) => key.startsWith(prefix))).toBe(!modelFirst);
      const reads = profileReads(f).length;
      const second = await read(await get(modelFirst ? point : model));
      expect(reads).toBeGreaterThan(0);
      expect(profileReads(f)).toHaveLength(reads);
      const [full, cell] = modelFirst ? [second, first] : [first, second];
      expect(full.frames.map(frame => frame.derived.belowGroundBridgeExceeded)).toEqual([false, false]);
      expect(await read(await get(point))).toEqual(full);
      for (const frame of full.frames) delete frame.derived.belowGroundBridgeExceeded;
      expect(cell).toStrictEqual(full);
      expect(await read(await get(model))).toStrictEqual(cell);
      expect(cache.entries.size).toBe(2);
      assertReleased(f);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('can serve a native column when the fine terrain shard is unavailable', async () => {
    const f = fixture();
    const { prefix, atCell, valleyCell } = attachTerrain(f);
    f.objects.delete(`${prefix}/h001/fine-0.bin`);
    const url = path(f, atCell(valleyCell));
    expect((await f.request(url)).status).toBe(503);
    f.get.mockClear();
    expect((await read(await f.request(url + '&terrain=model'))).frames[0]!.profile.status).toBe('valid');
    expect(f.get.mock.calls.some(([key]) => key.startsWith(prefix))).toBe(false);
    assertReleased(f);
  });

  it('reads static fine terrain without lift validation, rejecting reserved bytes even on warm reads', async () => {
    const f = fixture();
    const { entry } = attachTerrain(f);
    const { ctx } = waitContext(), signal = new AbortController().signal;
    const terrain = (x: number, y = 16) => {
      const { lat, lon } = finePoint(x, y);
      return readPointFineTerrainM(f.bucket, f.manifest, entry, lat, lon, ctx, signal);
    };
    expect(await terrain(12)).toBe(999);
    const first = f.get.mock.calls.length;
    expect(await terrain(12.2)).toBeCloseTo(1199.2, 6);
    expect(await terrain(12, 16.8)).toBeNull();
    expect(await terrain(10)).toBe(0);
    expect(await terrain(11)).toBe(-75);
    expect(await terrain(26)).toBeNull();
    expect(await terrain(25.5)).toBe(2000);
    for (const x of [27, 28]) await expect(terrain(x)).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
    expect(f.get.mock.calls).toHaveLength(first);
    assertReleased(f);
  });


  it.each([undefined, 0b0101])('reads only stored tiles at a four-way corner with mask %s', async mask => {
    const grid = { ...column, width: 64, height: 34, dx: 360 / 64, dy: -0.5 };
    const f = attachNativeProfiles(createV5Fixture({ grid, nativeLayers: layers, nativeValue }));
    const { entry } = attachTerrain(f, mask);
    const { ctx } = waitContext(), signal = new AbortController().signal;
    const at = (col: number) => readPointFineTerrainM(f.bucket, f.manifest, entry, 17 - 63.5 * 0.25, -180 + col * 360 / 128, ctx, signal);
    expect(await at(63.5)).toBe(mask ? 2100 : 2297);
    if (mask) expect(await at(63.9)).toBeNull();
    expect(ranges(f).filter(([key]) => key.endsWith('fine-0.bin'))).toHaveLength(mask ? 2 : 4);
    assertReleased(f);
  });

  function coldProfile() {
    const grid = { ...column, width: 64, dx: 360 / 64 };
    const frameHours = Array.from({ length: 24 }, (_, i) => i + 1);
    const f = attachNativeProfiles(createV5Fixture({ grid, nativeLayers: layers, nativeValue, frameHours }), { groupSize: 1 });
    const { prefix } = attachTerrain(f);
    // Halfway between fine columns 63 and 64.
    return { f, prefix, url: path(f, 'lat=8.8&lon=-1.40625&frame=all') };
  }

  it('shares the eight reads across profiles, scalars and two fine tiles', async () => {
    const { f, url } = coldProfile(), hold = holdRanges(f);
    const pending = f.request(url);
    try { await waitFor(() => expect(hold.active).toBeGreaterThanOrEqual(MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST)); }
    finally { hold.release(); }
    expect((await read(await pending)).frames).toHaveLength(24);
    expect(ranges(f).filter(([key]) => key.endsWith('fine-0.bin'))).toHaveLength(2);
    expect(hold.peak).toBe(MAX_SAMPLE_CONCURRENT_READS_PER_REQUEST);
    assertReleased(f);
  });

  it('starts no more donor ranges after terrain fails with donor reads in flight', async () => {
    const { f, prefix, url } = coldProfile();
    f.objects.delete(prefix + '/h001/fine-0.bin');
    const hold = holdRanges(f, key => !key.includes('/map-data/')), owners = waitContext();
    const res = await f.app.fetch(apiRequest(url), workerEnv(f.bucket), owners.ctx);
    const calls = hold.calls;
    hold.release();
    expect(res.status).toBe(503);
    expect(calls).toBeGreaterThan(0);
    await res.arrayBuffer();
    await owners.settle();
    await new Promise(resolve => setImmediate(resolve));
    expect(hold.calls).toBe(calls);
    assertReleased(f);
  });

  it('skips terrain storage after donor failure during a shared metadata cache miss', async () => {
    const { f, prefix, url } = coldProfile(), hold = gate(), owners = waitContext();
    const key = prefix + '.json';
    const match = async (request: Request) => {
      if (decodeURIComponent(request.url).includes('wind:' + key)) { hold.open(); await hold.released; }
    };
    vi.stubGlobal('caches', { default: { match, put: async () => {} } });
    const get = f.get.getMockImplementation()!;
    f.get.mockImplementation(async (name, options) => {
      if (name.includes('/profiles/')) { await hold.opened; return null; }
      return get(name, options);
    });
    try {
      const res = await f.app.fetch(apiRequest(url), workerEnv(f.bucket), owners.ctx);
      await res.arrayBuffer();
      expect(res.status).toBe(503);
    } finally {
      hold.release();
      await owners.settle();
      vi.unstubAllGlobals();
    }
    expect(f.get.mock.calls.some(([name]) => name === key)).toBe(false);
    assertReleased(f);
  });

  it('computes per-point belowGroundBridgeExceeded from fine companion DEM tiles without reading fine coverage, omits it on retained builds and outside fine DEM, and bypasses profile-v6 cache', async () => {
    // 1. Retained builds without mapData omit belowGroundBridgeExceeded.
    const retainedFixture = fixture();
    const retained = await read(await retainedFixture.request(path(retainedFixture, 'lat=8.8&lon=-115.3125&frame=all')));
    for (const frame of retained.frames) expect(frame.derived.belowGroundBridgeExceeded).toBeUndefined();
    assertReleased(retainedFixture);

    // 2. Build with mapData fine companion tiles: donor modelTerrainM = 2000 m at every native cell,
    //    while fine DEM varies per point across the same build & frame:
    //    - valley (fine cell 6,8): 999 m -> 2000 - 999 = 1001 > 1000 -> true
    //    - boundary (fine cell 8,8): 1000 m -> 2000 - 1000 = 1000 <= 1000 -> false
    //    - summit (fine cell 10,8): 2600 m -> 2000 - 2600 = -600 <= 1000 -> false
    //    - ocean / outside fine DEM (fine cell 12,8): packed=STATUS_OUTSIDE (no output bit) -> omitted (undefined)
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue }), {
      levels: 2,
      profile: () => ({
        modelTerrainM: 2000, surfacePressureHpa: 800, status: 'valid',
        levels: [
          { pressureHpa: 750, heightM: 2500, temperatureC: 10, dewPointC: 4, uWindMps: 3, vWindMps: 4, omegaPaS: null },
          { pressureHpa: 650, heightM: 3600, temperatureC: 2, dewPointC: -4, uWindMps: 5, vWindMps: 6, omegaPaS: null }
        ]
      })
    });
    const { atCell, valleyCell, boundaryCell, summitCell, oceanCell } = attachTerrain(f);

    // Seed a stale profile-v6 cache entry for the valley point to verify bump to profile-v7 bypasses it.
    const valleyQuery = atCell(valleyCell);
    const staleKey = new URL(`https://api.test${path(f, valleyQuery)}`);
    staleKey.searchParams.set('__representation', 'profile-v6');
    const cachePut = vi.fn(async (_req: Request, res: Response) => { await res.arrayBuffer(); });
    vi.stubGlobal('caches', { default: {
      match: vi.fn(async (req: Request) => req.url === staleKey.href
        ? new Response(JSON.stringify({ frames: [{ id: 'h001', derived: {} }] })) : undefined),
      put: cachePut
    } });
    const valleyRes = await read(await f.request(path(f, valleyQuery)));
    vi.unstubAllGlobals();
    const profilePuts = cachePut.mock.calls
      .map(([req]) => new URL((req as Request).url))
      .filter(url => url.pathname.endsWith('/profile'));
    expect(profilePuts).toHaveLength(1);
    expect(profilePuts[0]!.searchParams.get('__representation')).toBe(`profile-v7:map-v1:${f.manifest.mapData!.sha256}:${f.manifest.mapData!.bytes}`);

    // Deep valley (>1,000 m below donor terrain): true
    expect(valleyRes.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([true, true]);

    // Same build & frames at exact 1,000 m boundary and mountain summit: false (never domain-wide!)
    const boundaryRes = await read(await f.request(path(f, atCell(boundaryCell))));
    expect(boundaryRes.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([false, false]);
    const summitRes = await read(await f.request(path(f, atCell(summitCell))));
    expect(summitRes.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([false, false]);

    // Same build & frames at ocean / outside fine DEM coverage (still inside native coverage): omitted (undefined)
    const oceanRes = await read(await f.request(path(f, atCell(oceanCell))));
    expect(oceanRes.cell).not.toBeNull();
    expect(oceanRes.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([undefined, undefined]);

    // Outside native domain: omitted (undefined)
    const outsideRes = await read(await f.request(path(f, 'lat=-50&lon=0&frame=h001')));
    expect(outsideRes.frames[0]!.derived.belowGroundBridgeExceeded).toBeUndefined();

    // Fine coverage mask is never opened by /profile.
    expect(f.get.mock.calls.some(([key]) => key.startsWith('coverage/') && key.includes(f.fine.surface.coverage.hash))).toBe(false);
    assertReleased(f);
  });

  it('reuses cached donor-cell profile payloads across shifted coordinates with 0 repeat R2 reads while preserving lat/lon, ETags, and sparse-mask edges', async () => {
    const f = attachNativeProfiles(createGroupedV5Fixture({ groups: [[1], [2]], nativeLayers: layers, nativeValue }), { groupSize: 1 });
    const cache = new MemoryCache();
    vi.stubGlobal('caches', { default: cache });
    try {
      const origin = nativePoint(6, 8);
      const firstRes = await fetchApi(f.app, path(f, `lat=${origin.lat}&lon=${origin.lon}&frame=all`), workerEnv(f.bucket));
      const firstEtag = firstRes.headers.get('etag');
      const first = await read(firstRes);
      expect(first.cell?.index).toBe(8 * 32 + 6);
      expect(ranges(f).length).toBeGreaterThan(0);

      const callsAfterFirst = f.get.mock.calls.length;
      const shiftedLat = origin.lat - 0.001, shiftedLon = origin.lon + 0.001;
      const shiftedRes = await fetchApi(f.app, path(f, `lat=${shiftedLat}&lon=${shiftedLon}&frame=all`), workerEnv(f.bucket));
      const shiftedEtag = shiftedRes.headers.get('etag');
      expect(shiftedRes.headers.get('x-av-r2-reads')).toBe('0');
      expect(shiftedRes.headers.get('x-av-response-cache')).toBe('miss');
      expect(f.get.mock.calls).toHaveLength(callsAfterFirst);
      const shifted = await read(shiftedRes);
      expect(shifted.lat).toBe(shiftedLat);
      expect(shifted.lon).toBe(shiftedLon);
      expect(shifted.cell).toEqual(first.cell);
      expect(shifted.frames).toEqual(first.frames);
      expect(shiftedEtag).not.toBe(firstEtag);

      // Revalidation preserves exact per-coordinate ETag.
      const revalidated = await fetchApi(f.app, path(f, `lat=${shiftedLat}&lon=${shiftedLon}&frame=all`), workerEnv(f.bucket), {
        init: { headers: { 'if-none-match': shiftedEtag! } }
      });
      expect(revalidated.status).toBe(304);
      expect(f.get.mock.calls).toHaveLength(callsAfterFirst);

      // Cold isolate (fresh bucket object with empty ByteCaches) reuses shared storage cache for another shifted point on the same donor.
      const coldGet = vi.fn(f.get.getMockImplementation()!);
      const coldBucket = { get: coldGet } as unknown as R2Bucket;
      const crossIsolateLat = origin.lat - 0.002, crossIsolateLon = origin.lon - 0.001;
      const crossRes = await fetchApi(f.app, path(f, `lat=${crossIsolateLat}&lon=${crossIsolateLon}&frame=all`), workerEnv(coldBucket));
      const cross = await read(crossRes);
      expect(cross.lat).toBe(crossIsolateLat);
      expect(cross.lon).toBe(crossIsolateLon);
      expect(cross.cell).toEqual(first.cell);
      expect(cross.frames).toEqual(first.frames);
      expect(rangeCalls(coldGet)).toHaveLength(0);

      // Sparse-mask edge: a point outside the sparse mask never receives the cached edge donor payload.
      const outsideRes = await fetchApi(f.app, path(f, `lat=10.5&lon=${origin.lon}&frame=all`), workerEnv(f.bucket));
      const outside = await read(outsideRes);
      expect(outside.cell).toBeNull();
      expect(outside.frames.every(frame => frame.profile.status === 'outside-domain')).toBe(true);
      expect(f.get.mock.calls).toHaveLength(callsAfterFirst);

      // A point resolving to a different native donor cell reads that donor's own data.
      const neighbor = nativePoint(7, 8);
      const neighborRes = await fetchApi(f.app, path(f, `lat=${neighbor.lat}&lon=${neighbor.lon}&frame=all`), workerEnv(f.bucket));
      const neighborBody = await read(neighborRes);
      expect(neighborBody.cell?.index).toBe(8 * 32 + 7);
      expect(neighborBody.frames[0]!.layers['sfc-temp-c']!.value).not.toBe(first.frames[0]!.layers['sfc-temp-c']!.value);
      expect(f.get.mock.calls.length).toBeGreaterThan(callsAfterFirst);

      assertReleased(f);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('recomputes per-point fineTerrainM and belowGroundBridgeExceeded with 0 repeat R2 reads on shifted coordinates hitting the same donor', async () => {
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue }), {
      levels: 2,
      profile: () => ({
        modelTerrainM: 2000, surfacePressureHpa: 800, status: 'valid',
        levels: [
          { pressureHpa: 750, heightM: 2500, temperatureC: 10, dewPointC: 4, uWindMps: 3, vWindMps: 4, omegaPaS: null },
          { pressureHpa: 650, heightM: 3600, temperatureC: 2, dewPointC: -4, uWindMps: 5, vWindMps: 6, omegaPaS: null }
        ]
      })
    });
    attachTerrain(f);

    // 1. Valley fine cell (12, 16) -> native donor (6, 8), fineTerrainM = 999 m -> belowGroundBridgeExceeded = true
    const valleyPt = finePoint(12, 16);
    const valleyRes = await fetchApi(f.app, path(f, `lat=${valleyPt.lat}&lon=${valleyPt.lon}&frame=h001,h002`), workerEnv(f.bucket));
    const valleyEtag = valleyRes.headers.get('etag');
    const valley = await read(valleyRes);
    expect(valley.cell?.index).toBe(8 * 32 + 6);
    expect(valley.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([true, true]);

    const callsAfterFirst = f.get.mock.calls.length;

    // 2. Shifted point still in native donor (6, 8), blended fineTerrainM = 0.8*999 + 0.2*2000 = 1199.2 m -> false
    const slopePt = finePoint(12.2, 16);
    const slopeRes = await fetchApi(f.app, path(f, `lat=${slopePt.lat}&lon=${slopePt.lon}&frame=h001,h002`), workerEnv(f.bucket));
    expect(slopeRes.headers.get('x-av-r2-reads')).toBe('0');
    expect(f.get.mock.calls).toHaveLength(callsAfterFirst);
    const slopeEtag = slopeRes.headers.get('etag');
    const slope = await read(slopeRes);
    expect(slope.lat).toBe(slopePt.lat);
    expect(slope.lon).toBe(slopePt.lon);
    expect(slope.cell).toEqual(valley.cell);
    expect(slope.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([false, false]);
    expect(slopeEtag).not.toBe(valleyEtag);

    // 3. Shifted point still in native donor (6, 8), nearest fine cell (12, 17) outside fine DEM -> omitted (undefined)
    const oceanPt = finePoint(12, 16.8);
    const oceanRes = await fetchApi(f.app, path(f, `lat=${oceanPt.lat}&lon=${oceanPt.lon}&frame=h001,h002`), workerEnv(f.bucket));
    expect(oceanRes.headers.get('x-av-r2-reads')).toBe('0');
    expect(f.get.mock.calls).toHaveLength(callsAfterFirst);
    const ocean = await read(oceanRes);
    expect(ocean.lat).toBe(oceanPt.lat);
    expect(ocean.lon).toBe(oceanPt.lon);
    expect(ocean.cell).toEqual(valley.cell);
    expect(ocean.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([undefined, undefined]);

    assertReleased(f);
  });

  it('caches realistic 24-frame 21-level pages in the 512 KiB isolate donor cache with AV_RESPONSE_CACHE=off', async () => {
    const frameHours = Array.from({ length: 24 }, (_, index) => index + 1);
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue, frameHours }), { levels: 21, groupSize: 6 });
    const selection = f.manifest.frames.map(frame => frame.id).join(',');
    const origin = nativePoint(6, 8);
    const env = workerEnv(f.bucket, { AV_RESPONSE_CACHE: 'off' });

    const firstRes = await fetchApi(f.app, path(f, `lat=${origin.lat}&lon=${origin.lon}&frame=${selection}`), env);
    const firstEtag = firstRes.headers.get('etag');
    const first = await read(firstRes);
    expect(first.frames).toHaveLength(24);
    expect(first.frames[0]!.profile.levels).toHaveLength(21);
    expect(ranges(f).length).toBeGreaterThan(0);

    const callsAfterFirst = f.get.mock.calls.length;
    const shiftedLat = origin.lat - 0.001, shiftedLon = origin.lon + 0.001;
    const shiftedRes = await fetchApi(f.app, path(f, `lat=${shiftedLat}&lon=${shiftedLon}&frame=${selection}`), env);
    expect(shiftedRes.headers.get('x-av-response-cache')).toBe('bypass');
    expect(shiftedRes.headers.get('x-av-r2-reads')).toBe('0');
    expect(f.get.mock.calls).toHaveLength(callsAfterFirst);
    const shiftedEtag = shiftedRes.headers.get('etag');
    const shifted = await read(shiftedRes);
    expect(shifted.lat).toBe(shiftedLat);
    expect(shifted.lon).toBe(shiftedLon);
    expect(shifted.cell).toEqual(first.cell);
    expect(shifted.frames).toEqual(first.frames);
    expect(shiftedEtag).not.toBe(firstEtag);

    assertReleased(f);
  });

  it('binds optional fine terrain to the retained entry, rejects conflicts with uncached 503, preserves donor reuse, and leaves /sample unaffected', async () => {
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue }), {
      levels: 2,
      profile: () => ({
        modelTerrainM: 2000, surfacePressureHpa: 800, status: 'valid',
        levels: [
          { pressureHpa: 750, heightM: 2500, temperatureC: 10, dewPointC: 4, uWindMps: 3, vWindMps: 4, omegaPaS: null },
          { pressureHpa: 650, heightM: 3600, temperatureC: 2, dewPointC: -4, uWindMps: 5, vWindMps: 6, omegaPaS: null }
        ]
      })
    });
    const { atCell, valleyCell } = attachTerrain(f);
    const savedRef = { ...f.manifest.mapData! };
    const ptrKey = 'catalog/gfs/latest.json';
    const setPointerMapData = (ref: { sha256: string; bytes: number } | undefined) => {
      const ptr = JSON.parse(new TextDecoder().decode(f.objects.get(ptrKey)!)) as { retained: Array<Record<string, unknown>> };
      if (ref) ptr.retained[0]!.mapData = ref; else delete ptr.retained[0]!.mapData;
      f.objects.set(ptrKey, new TextEncoder().encode(JSON.stringify(ptr)));
    };

    const cache = new MemoryCache();
    vi.stubGlobal('caches', { default: cache });
    try {
      const valleyQuery = atCell(valleyCell);
      const env = workerEnv(f.bucket);

      // 1. Matching manifest + retained mapData -> computes belowGroundBridgeExceeded: true and caches warm hits with 0 reads.
      const coldRes = await fetchApi(f.app, path(f, valleyQuery), env);
      const cold = await read(coldRes);
      expect(cold.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([true, true]);
      const callsAfterCold = f.get.mock.calls.length;
      const warmRes = await fetchApi(f.app, path(f, valleyQuery), env);
      expect(warmRes.headers.get('x-av-response-cache')).toBe('hit');
      expect(warmRes.headers.get('x-av-r2-reads')).toBe('0');
      expect(f.get.mock.calls).toHaveLength(callsAfterCold);
      expect(await read(warmRes)).toEqual(cold);

      // 2. Removed retained mapData after pointer refresh (+61 s) -> misses old terrain-bound response cache,
      //    reuses donor-only payload with 0 donor range reads, and omits belowGroundBridgeExceeded from JSON.
      setPointerMapData(undefined);
      vi.advanceTimersByTime(61_000);
      const rangesBeforeRemoved = ranges(f).length;
      const removedRes = await fetchApi(f.app, path(f, valleyQuery), env);
      expect(removedRes.headers.get('x-av-response-cache')).toBe('miss');
      expect(ranges(f)).toHaveLength(rangesBeforeRemoved);
      const removedText = await removedRes.clone().text();
      expect(removedText).not.toContain('belowGroundBridgeExceeded');
      const removed = await read(removedRes);
      expect(removed.frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([undefined, undefined]);

      // 3. Conflicting retained digest AND independent byte-length conflict after pointer refresh -> uncached 503 publication-invalid,
      //    while unrelated /sample control continues returning 200.
      for (const bad of [{ ...savedRef, sha256: 'f'.repeat(64) }, { ...savedRef, bytes: savedRef.bytes + 1 }]) {
        setPointerMapData(bad);
        vi.advanceTimersByTime(61_000);
        const putsBefore = cache.puts;
        const badRes = await fetchApi(f.app, path(f, valleyQuery), env);
        expect(badRes.status).toBe(503);
        expect(badRes.headers.get('cache-control')).toBe('no-store');
        expect(await badRes.json()).toMatchObject({ title: 'publication-invalid' });
        expect(cache.puts).toBe(putsBefore);

        const sampleRes = await fetchApi(f.app, `/v1/models/gfs/runs/${f.buildId}/sample?lat=8.8&lon=-115.3125&frame=h001&layers=sfc-temp-c`, env);
        expect(sampleRes.status).toBe(200);
        await sampleRes.arrayBuffer();
      }

      // 4. Omitted manifest mapData with present retained mapData (legacy) -> optional null terrain path, omits flag.
      vi.stubGlobal('caches', { default: new MemoryCache() });
      const legacy = attachNativeProfiles(createV5Fixture({ nativeLayers: layers, nativeValue }), { levels: 2 });
      const legacyTerrain = attachTerrain(legacy);
      delete legacy.manifest.mapData;
      storeManifest(legacy);
      const legacyRes = await fetchApi(legacy.app, path(legacy, legacyTerrain.atCell(legacyTerrain.valleyCell)), workerEnv(legacy.bucket));
      const legacyText = await legacyRes.clone().text();
      expect(legacyText).not.toContain('belowGroundBridgeExceeded');
      expect((await read(legacyRes)).frames.map(fr => fr.derived.belowGroundBridgeExceeded)).toEqual([undefined, undefined]);
      assertReleased(legacy);
    } finally {
      vi.unstubAllGlobals();
    }
    assertReleased(f);
  });
});

async function replayProfile(f: Fixture, env: ReturnType<typeof workerEnv>, query: string, copies?: Fetcher) {
  f.get.mockClear();
  const ctx = waitContext(copies), request = apiRequest(path(f, query));
  const start = performance.now(), response = await f.app.fetch(request, env, ctx.ctx);
  const headers = performance.now(), bytes = await response.arrayBuffer();
  const drained = performance.now(), data = profileResponseSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  const decoded = performance.now();
  await ctx.settle();
  expect(data.cell).not.toBeNull();
  expect(bytes.byteLength).toBeLessThanOrEqual(contracts.MAX_POINT_RESPONSE_BYTES);
  expect(inFlightAllocationBytes()).toBe(0);
  const reads = f.get.mock.calls.length, rangesRead = ranges(f);
  const rangeBytes = rangesRead.reduce((sum, [, options]) => sum + options!.range!.length, 0);
  expect(response.headers.get('x-av-r2-reads')).toBe(String(reads));
  expect(new Set(rangesRead.map(([key]) => key)).size).toBe(rangesRead.length);
  expect(response.headers.get('etag')).toBeTruthy();
  return { reads, rangeBytes, frames: data.frames.length, bytes: bytes.byteLength, etag: response.headers.get('etag'), hit: response.headers.get('x-av-response-cache') === 'hit',
    ttfb: headers - start, transfer: drained - headers, decode: decoded - drained };
}

// The unit run replays the shipped layout (one map frame per profile group) on the point, probe and tail pages;
// AV_PROFILE_BENCH=1 adds 2- and 4-frame map groups and every page, and prints 20-trial timings.
it('replays cold, warm and donor GFS profile pages (every shard layout under AV_PROFILE_BENCH=1)', async () => {
  const bench = process.env.AV_PROFILE_BENCH === '1', trials = bench ? 20 : 0;
  const product = getProduct('gfs')!, mapFrameCount = contracts.mapFrameCount(product), levels = product.capabilities.maxVerticalLevels;
  const nativeLayers = product.layers.filter(id => layerSurface(id) === 'native');
  const cap = contracts.maxProfileFrames(levels, nativeLayers.length);
  const baseline = new Map<string, Awaited<ReturnType<typeof replayProfile>>>();
  const report = [];
  for (const size of bench ? [1, 2, 4] : [1]) {
    const f = attachNativeProfiles(createV5Fixture({ nativeLayers, nativeValue, frameHours: product.frameHours, mapFrameCount, sampleGroupFrames: 24 }),
      { levels, groupSize: first => first < mapFrameCount ? size : product.tailFramesPerShard! });
    const build = { manifest: f.manifest, templates: {}, expiresAtMs: Date.parse(f.manifest.expiresAt) };
    const { frames, layers } = pointSeriesSelection(build, 'forecast');
    const windgram = layers.filter(id => nativeLayers.includes(id));
    const pages = {
      point: [frames.slice(0, 1), windgram], page: [frames.slice(6, 12), windgram],
      map: [frames.slice(0, mapFrameCount), nativeLayers], probe: [frames.slice(0, cap), nativeLayers], tail: [frames.slice(cap), nativeLayers]
    } as const;
    if (trials) wrapGet(f.get, async object => { await new Promise(resolve => setTimeout(resolve, 10)); return object; });
    for (const [page, [ids, fields]] of Object.entries(pages)) {
      if (!bench && page !== 'point' && page !== 'probe' && page !== 'tail') continue;
      const query = `&frame=${ids.join(',')}&layers=${fields.join(',')}`;
      const results = [];
      for (let i = 0; i <= trials; i++) {
        vi.stubGlobal('caches', { default: new MemoryCache() });
        const env = workerEnv({ get: f.get }), exact = 'lat=9&lon=-112.5' + query, copies = pointerCopies(
          // The shared copy reads in its own invocation, past f.get.
          { get: (...args: Parameters<typeof f.get>) => f.get.getMockImplementation()!(...args) } as unknown as R2Bucket);
        const cold = await replayProfile(f, env, exact, copies), warm = await replayProfile(f, env, exact, copies);
        const donor = await replayProfile(f, workerEnv({ get: f.get }), 'lat=9&lon=-112.499' + query, copies);
        expect(cold.hit).toBe(false);
        expect(cold.reads).toBeGreaterThan(0);
        expect(warm).toMatchObject({ hit: true, reads: 0, etag: cold.etag });
        expect(donor).toMatchObject({ hit: false, reads: 0 });
        if (!baseline.has(page)) baseline.set(page, cold);
        const { reads, etag, rangeBytes } = baseline.get(page)!;
        expect(cold.reads).toBeLessThanOrEqual(reads);
        expect(cold).toMatchObject({ etag, rangeBytes, frames: ids.length });
        if (i > 0) results.push({ cold, warm, donor });
      }
      if (trials) for (const state of ['cold', 'warm', 'donor'] as const) {
        const samples = results.map(t => t[state]), mid = Math.floor((samples.length - 1) / 2);
        const median = (key: 'ttfb' | 'transfer' | 'decode') => samples.map(s => s[key]).sort((a, b) => a - b)[mid].toFixed(3);
        report.push({ size, page, frames: ids.length, state, reads: samples[0].reads, rangeBytes: samples[0].rangeBytes,
          hits: samples.filter(s => s.hit).length, bytes: samples[0].bytes,
          ttfb: median('ttfb'), transfer: median('transfer'), decode: median('decode') });
      }
    }
  }
  if (trials) console.table(report);
}, 90_000);
