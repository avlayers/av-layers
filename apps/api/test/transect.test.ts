import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAYER_IDS, layerSurface, MAX_PROFILE_LEVELS } from '@av/contracts';
import {
  DEFAULT_TRANSECT_COLUMNS, isWaveCapableGridKm, MAX_TRANSECT_COLUMNS,
  MAX_TRANSECT_R2_READS, MAX_TRANSECT_RANGE_BYTES, transectResponseSchema
} from '@av/contracts/transect';
import {
  effectiveCloudHumidityPercent, geometricWFromOmegaMps, potentialTemperatureK,
  specificHumidityFromDewPointKgKg, THERMODYNAMIC_CONSTANTS
} from '@av/thermodynamics';
import { profileRecordBytes } from '@av/forecast';
import { coverageMemory } from '../src/coverage';
import { inFlightAllocationBytes } from '../src/resources';
import { rangeCalls, sha256Hex, storeManifest } from './api-env';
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

  it('enforces the 256 KiB combined range read budget', async () => {
    const f = makeFixture({ frameHours: Array.from({ length: 30 }, (_, i) => i + 1) });
    const surface = f.manifest.surfaces.find(s => s.kind === 'native')!;
    const profiles = surface.profiles!;
    profiles.levelCount = MAX_PROFILE_LEVELS;
    profiles.recordBytes = profileRecordBytes(MAX_PROFILE_LEVELS);
    for (const group of profiles.groups) {
      for (const shard of group.shards) shard.bytes = shard.storedCells * group.frameCount * profiles.recordBytes;
    }
    storeManifest(f);
    const pts = [1, 6, 11, 16, 21].map(x => { const p = nativePoint(x, 9); return `${p.lat},${p.lon}`; }).join(';');
    const res = await f.request(path(f, `points=${pts}&columns=64`));
    expect(res.status).toBe(429);
    expect(MAX_TRANSECT_RANGE_BYTES).toBe(256 * 1024);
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
});
