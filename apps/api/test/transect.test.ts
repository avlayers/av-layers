import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYER_IDS, layerSurface, prepareGridGeometry } from '@av/contracts';
import {
  DEFAULT_TRANSECT_COLUMNS, isWaveCapableGridKm, MAX_TRANSECT_COLUMNS,
  MAX_TRANSECT_R2_READS, MAX_TRANSECT_RANGE_BYTES, transectResponseSchema
} from '@av/contracts/transect';
import {
  effectiveCloudHumidityPercent, geometricWFromOmegaMps, potentialTemperatureK,
  specificHumidityFromDewPointKgKg, THERMODYNAMIC_CONSTANTS
} from '@av/thermodynamics';
import { coverageMemory } from '../src/coverage';
import { inFlightAllocationBytes } from '../src/resources';
import { rangeCalls, sha256Hex } from './api-env';
import { NOW, attachNativeProfiles, createV5Fixture, nativePoint } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const layers = LAYER_IDS.filter(layer => layerSurface(layer) === 'native');

function makeFixture(options: Parameters<typeof createV5Fixture>[0] = {}, profileOptions: Parameters<typeof attachNativeProfiles>[1] = {}) {
  return attachNativeProfiles(createV5Fixture({ nativeLayers: layers, ...options }), profileOptions);
}

const path = (f: ReturnType<typeof makeFixture>, query: string) => `/v1/models/${f.manifest.model}/runs/${f.buildId}/transect?${query}`;
const profileReads = (f: ReturnType<typeof makeFixture>) => rangeCalls(f.get).filter(([key]) => key.includes('/profiles/'));

async function readTransect(response: Response) {
  const bytes = await response.arrayBuffer(), text = new TextDecoder().decode(bytes);
  expect(response.status, text).toBe(200);
  expect(response.headers.get('etag')).toBe(`"${sha256Hex(new Uint8Array(bytes))}"`);
  expect(response.headers.get('cache-control')).toContain('immutable');
  return transectResponseSchema.parse(JSON.parse(text));
}

function assertReleased(f: ReturnType<typeof makeFixture>) {
  expect(coverageMemory(f.bucket).leaseRefs).toBe(0);
  expect(coverageMemory(f.bucket).leasedBytes).toBe(0);
  expect(inFlightAllocationBytes()).toBe(0);
}

describe('bounded /transect API', () => {
  it('takes the first output column on a seam tie and skips a halo-only column', async () => {
    const f = makeFixture({ nativeActive: (x, y) => y === 8 && (x === 0 || x === 31) });
    const result = await readTransect(await f.request(path(f, 'points=9,174.375;9,-168.75&columns=2')));
    expect(result.columns.map(column => [column.status, column.terrainM])).toEqual([['valid', 131], ['outside-domain', null]]);
    expect(profileReads(f)).toHaveLength(1);
    assertReleased(f);
  });

  it('computes theta, signed w, rh, uAlong, and vCross from native profile columns', async () => {
    const f = makeFixture({}, {
      levels: 3,
      profile: (_frame, x) => ({
        modelTerrainM: 500 + x * 10,
        surfacePressureHpa: 950,
        status: 'valid',
        levels: [
          { pressureHpa: 900, heightM: 1000, temperatureC: 12, dewPointC: 11.5, uWindMps: 10, vWindMps: 0, omegaPaS: -1.5 },
          { pressureHpa: 800, heightM: 2000, temperatureC: 5, dewPointC: -5, uWindMps: 12, vWindMps: 4, omegaPaS: 2.0 },
          { pressureHpa: 700, heightM: 3100, temperatureC: -3, dewPointC: -3.5, uWindMps: 15, vWindMps: -5, omegaPaS: 0 }
        ]
      })
    });
    const a = nativePoint(2, 9), b = nativePoint(4, 9); // Due East transect (bearing ~90°)
    const result = await readTransect(await f.request(path(f, `points=${a.lat},${a.lon};${b.lat},${b.lon}&frame=h001&columns=8`)));
    expect(result.columns).toHaveLength(8);
    expect(result.frame.id).toBe('h001');
    expect(result.lengthM).toBeGreaterThan(0);
    expect(result.waveCapable).toBe(isWaveCapableGridKm(result.gridKm));
    expect(profileReads(f).length).toBeLessThanOrEqual(MAX_TRANSECT_R2_READS);

    const col = result.columns[0]!;
    expect(col.status).toBe('valid');
    expect(col.z).toEqual([1000, 2000, 3100]);

    // Potential temperature
    const expectedTheta0 = potentialTemperatureK(12 + THERMODYNAMIC_CONSTANTS.kelvinOffset, 900);
    expect(col.theta[0]).toBeCloseTo(expectedTheta0, 1);

    // Signed w: omega < 0 => upward (+w), omega > 0 => downward (-w), omega === 0 => 0
    const q0 = specificHumidityFromDewPointKgKg(11.5, 900);
    expect(col.w[0]).toBeCloseTo(geometricWFromOmegaMps(-1.5, 900, 12, q0), 1);
    expect(col.w[0]!).toBeGreaterThan(0);
    expect(col.w[1]!).toBeLessThan(0);
    expect(col.w[2]).toBe(0);

    // Cloud RH
    expect(col.rh[0]).toBeCloseTo(effectiveCloudHumidityPercent(12, 11.5), 0);
    expect(col.rh[0]!).toBeGreaterThanOrEqual(90);
    expect(col.rh[1]!).toBeLessThan(60);

    // Due East leg (initial great-circle bearing ~88.4° at 8°N): uAlong ≈ u, vCross ≈ -v
    expect(Math.abs(col.bearingDeg - 90)).toBeLessThan(2);
    expect(col.uAlong[0]).toBeCloseTo(10, 0);
    expect(col.vCross[0]).toBeCloseTo(0, 0);
    expect(col.uAlong[1]).toBeCloseTo(12, 0);
    expect(col.vCross[1]).toBeCloseTo(-4, 0);
    assertReleased(f);
  });

  it('projects wind on the local great-circle tangent in both directions', async () => {
    const grid = { kind: 'regular-latlon' as const, width: 32, height: 18, lon0: -131, lat0: 62, dx: 0.25, dy: -0.25, wrapLongitude: false, earthRadiusM: 6371229 };
    const f = makeFixture({ grid, bounds: [-131, 57, -123, 62] }, {
      levels: 2, profile: () => ({
        status: 'valid', modelTerrainM: 500, surfacePressureHpa: 950,
        levels: [
          { pressureHpa: 940, heightM: 600, temperatureC: 12, dewPointC: 3, uWindMps: 2, vWindMps: 10, omegaPaS: 0 },
          { pressureHpa: 850, heightM: 1400, temperatureC: 7, dewPointC: 1, uWindMps: -1, vWindMps: -10, omegaPaS: 0 }
        ]
      })
    });
    const across = async (points: string) => readTransect(await f.request(path(f, `points=${points}&columns=3`)));
    const east = await across('60,-130;60,-124'), west = await across('60,-124;60,-130');
    expect(east.lengthM).toBe(west.lengthM);
    expect(east.columns.map(c => c.bearingDeg)).toEqual([87.4, 90, 92.6]);
    expect(west.columns.map(c => c.bearingDeg)).toEqual([272.6, 270, 267.4]);
    expect(east.columns[2]!.uAlong).toEqual([1.54, -0.55]);
    expect(west.columns[0]!.uAlong).toEqual([-1.54, 0.55]);
    expect(east.columns[1]!.vCross).toEqual([-10, 10]);
    expect(west.columns[1]!.vCross).toEqual([10, -10]);
    assertReleased(f);
  });

  it('keeps the incoming tangent when a station rounds onto the next turnpoint', async () => {
    const f = makeFixture();
    const mid = await readTransect(await f.request(path(f, 'points=57,8;57,8.125;57,8.25&columns=7')));
    expect(mid.columns[3]!.bearingDeg).toBe(90.1);
    const equator = await readTransect(await f.request(path(f, 'points=0,8;0,8.05;0,8.47')));
    expect(equator.columns[5]!.bearingDeg).toBe(90);
    assertReleased(f);
  });

  it('defaults to 48 columns, caps at 64, and validates single-frame and query bounds', async () => {
    const f = makeFixture();
    const a = nativePoint(2, 8), b = nativePoint(18, 8);
    const pts = `${a.lat},${a.lon};${b.lat},${b.lon}`;

    const def = await readTransect(await f.request(path(f, `points=${pts}`)));
    expect(def.columns).toHaveLength(DEFAULT_TRANSECT_COLUMNS);

    const max = await readTransect(await f.request(path(f, `points=${pts}&columns=${MAX_TRANSECT_COLUMNS}`)));
    expect(max.columns).toHaveLength(MAX_TRANSECT_COLUMNS);
    expect(profileReads(f).length).toBeLessThanOrEqual(MAX_TRANSECT_R2_READS);

    expect((await f.request(path(f, `points=${pts}&columns=${MAX_TRANSECT_COLUMNS + 1}`))).status).toBe(429);
    expect((await f.request(path(f, `points=${pts}&columns=1`))).status).toBe(400);
    expect((await f.request(path(f, `points=${pts}&columns=abc`))).status).toBe(400);
    expect((await f.request(path(f, `points=${pts}&frame=all`))).status).toBe(400);
    expect((await f.request(path(f, `points=${pts}&frame=h001,h002`))).status).toBe(400);
    expect((await f.request(path(f, `points=${pts}&frame=h999`))).status).toBe(404);
    expect((await f.request(path(f, `points=${a.lat},${a.lon}`))).status).toBe(400);
    expect((await f.request(path(f, `points=${a.lat},${a.lon};${a.lat},${a.lon}`))).status).toBe(400);
    assertReleased(f);
  });

  it('returns 409 when build has no native profiles', async () => {
    const f = createV5Fixture({ nativeLayers: layers });
    const a = nativePoint(2, 8), b = nativePoint(18, 8);
    const res = await f.request(path(f, `points=${a.lat},${a.lon};${b.lat},${b.lon}`));
    expect(res.status).toBe(409);
  });

  it('gates waveCapable strictly on gridKm <= 3.5', async () => {
    expect(isWaveCapableGridKm(3.5)).toBe(true);
    expect(isWaveCapableGridKm(3.51)).toBe(false);
    expect(isWaveCapableGridKm(1.0)).toBe(true);

    // Coarse grid (~111 km) -> waveCapable: false
    const coarse = makeFixture();
    const ca = nativePoint(2, 8), cb = nativePoint(10, 8);
    const coarseRes = await readTransect(await coarse.request(path(coarse, `points=${ca.lat},${ca.lon};${cb.lat},${cb.lon}&columns=6`)));
    expect(coarseRes.gridKm).toBeGreaterThan(3.5);
    expect(coarseRes.waveCapable).toBe(false);

    // Fine 2.5 km Lambert grid -> waveCapable: true
    const fineGrid = {
      kind: 'lambert-conformal' as const, width: 32, height: 18,
      dxM: 2500, dyM: 2500, x0M: -40000, y0M: -22500,
      standardParallel1Deg: 45, standardParallel2Deg: 47, centralMeridianDeg: 8, latitudeOfOriginDeg: 46,
      wrapLongitude: false as const, earthRadiusM: 6371229
    };
    const fine = makeFixture({ grid: fineGrid });
    const fineRes = await readTransect(await fine.request(path(fine, 'points=45.95,7.8;46.05,8.2&columns=8')));
    expect(fineRes.gridKm).toBeCloseTo(2.5, 2);
    expect(fineRes.waveCapable).toBe(true);
    assertReleased(fine);
  });

  it('enforces the 256 KiB byte budget and 48-read cap when a 64-column route cannot coalesce into 6 waves', async () => {
    expect(MAX_TRANSECT_RANGE_BYTES).toBe(256 * 1024);
    expect(MAX_TRANSECT_R2_READS).toBe(48);
    const fineGrid = {
      kind: 'lambert-conformal' as const, width: 64, height: 80,
      dxM: 1000, dyM: 1000, x0M: -32000, y0M: -40000,
      standardParallel1Deg: 45, standardParallel2Deg: 47, centralMeridianDeg: 8, latitudeOfOriginDeg: 46,
      wrapLongitude: false as const, earthRadiusM: 6371229
    };
    const f = makeFixture(
      { grid: fineGrid, bounds: [7, 45, 9, 47], frameHours: [1, 2, 3], nativeActive: () => true },
      {
        levels: 40, groupSize: 3, shardTargetBytes: 1_500_000,
        profile: (_frame, x, y) => ({
          modelTerrainM: 500 + x + y, surfacePressureHpa: 980, status: 'valid',
          levels: Array.from({ length: 40 }, (_, i) => ({
            pressureHpa: 980 - i * 20, heightM: 700 + i * 300,
            temperatureC: 15 - i * 1.5, dewPointC: 10 - i * 1.5,
            uWindMps: 5, vWindMps: -2, omegaPaS: 0.1
          }))
        })
      }
    );
    const geometry = prepareGridGeometry(fineGrid);
    const a = geometry.gridToGeographic(16, 1)!, b = geometry.gridToGeographic(48, 78)!;
    const res = await f.request(path(f, `points=${a.lat.toFixed(5)},${a.lon.toFixed(5)};${b.lat.toFixed(5)},${b.lon.toFixed(5)}&frame=h001&columns=${MAX_TRANSECT_COLUMNS}`));
    expect(res.status).toBe(429);
    expect(await res.text()).toContain('range read budget');
    expect(profileReads(f)).toHaveLength(0);
    assertReleased(f);
  });

  it('wraps ~359.98° bearings to 0 and strips leading duplicate turnpoints', async () => {
    const f = makeFixture();
    // Almost due North slightly West (~359.98°): rounded 360.0 must wrap to 0 to satisfy lt(360).
    const nearNorth = await readTransect(await f.request(path(f, 'points=8.0,-115.0;9.0,-115.0004&columns=4')));
    expect(nearNorth.columns[0]!.bearingDeg).toBe(0);

    // Leading duplicate turnpoint [A, A, B] must keep leg A->B bearing at station 0 instead of 0°.
    const a = nativePoint(2, 9), b = nativePoint(4, 9);
    const dup = await readTransect(await f.request(path(f, `points=${a.lat},${a.lon};${a.lat},${a.lon};${b.lat},${b.lon}&columns=4`)));
    expect(Math.abs(dup.columns[0]!.bearingDeg - 90)).toBeLessThan(2);
    assertReleased(f);
  });

  it.each([2, 3])('serves 48-column fine-model transects across >=3 block rows and >=2 shards (%i-frame, 40-level)', async groupSize => {
    const fineGrid = {
      kind: 'lambert-conformal' as const, width: 48, height: 64,
      dxM: 1000, dyM: 1000, x0M: -24000, y0M: -32000,
      standardParallel1Deg: 45, standardParallel2Deg: 47, centralMeridianDeg: 8, latitudeOfOriginDeg: 46,
      wrapLongitude: false as const, earthRadiusM: 6371229
    };
    const levels = Array.from({ length: 40 }, (_, i) => ({
      pressureHpa: 980 - i * 20, heightM: 1200 + i * 300,
      temperatureC: 15 - i * 1.5, dewPointC: 10 - i * 1.5,
      uWindMps: 5, vWindMps: -2, omegaPaS: 0.1
    }));
    const f = makeFixture(
      { grid: fineGrid, bounds: [7, 45, 9, 47], frameHours: Array.from({ length: groupSize }, (_, i) => i + 1), nativeActive: () => true },
      { levels: 40, groupSize, shardTargetBytes: 1_500_000, profile: (_frame, x, y) => ({ modelTerrainM: 500 + x * 10 + y, surfacePressureHpa: 980, status: 'valid', levels }) }
    );
    const profiles = f.manifest.surfaces.find(s => s.kind === 'native')!.profiles!;
    expect(profiles.groups[0]!.shards.length).toBeGreaterThanOrEqual(2);
    const geometry = prepareGridGeometry(fineGrid);
    const a = geometry.gridToGeographic(8, 3)!, b = geometry.gridToGeographic(40, 60)!;
    const res = await f.request(path(f, `points=${a.lat.toFixed(5)},${a.lon.toFixed(5)};${b.lat.toFixed(5)},${b.lon.toFixed(5)}&frame=h001&columns=${DEFAULT_TRANSECT_COLUMNS}`));
    const result = await readTransect(res);
    expect(result.columns).toHaveLength(DEFAULT_TRANSECT_COLUMNS);
    expect(result.columns.every(c => c.status === 'valid' && c.z.length === 40)).toBe(true);
    expect(result.columns[0]!.terrainM).toBe(500 + 8 * 10 + 3);
    expect(result.columns[result.columns.length - 1]!.terrainM).toBe(500 + 40 * 10 + 60);
    const reads = profileReads(f);
    expect(new Set(reads.map(([key]) => key)).size).toBeGreaterThanOrEqual(2);
    expect(reads.length).toBeLessThanOrEqual(MAX_TRANSECT_R2_READS);
    const totalBytes = reads.reduce((sum, [, opts]) => sum + (opts?.range?.length ?? 0), 0);
    expect(totalBytes).toBeLessThanOrEqual(MAX_TRANSECT_RANGE_BYTES);
    assertReleased(f);
  });
});
