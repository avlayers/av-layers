import { expect, it, vi } from 'vitest';
import { GeoJSONVT } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import type { PinnedBuild } from '@av/client';
import { inTile } from '@av/client/route/airspace';
import { tileKey, TILE_EXTENT, TILE_ZOOM } from '@av/client/route/airspace-format';
import { DEFAULT_TRANSECT_COLUMNS } from '@av/contracts/transect';
import { LaunchClient } from '../src/upstream.ts';
import { readAirspace, readWave } from '../src/overlays.ts';

const appOrigin = 'https://test.example', baseUrl = `${appOrigin}/airspace/airspace-2026-06-01-1`;
const cycle = '2026-06-01T12:00:00Z', validTime = '2026-06-01T13:00:00Z';
const options = { appOrigin, signal: new AbortController().signal, now: () => Date.parse(cycle) };
const points = [{ lat: 46, lon: 7 }, { lat: 46, lon: 7.25 }];
const frame = { id: 'h001', validTime, intervalStart: cycle, intervalEnd: validTime };
const run = { model: 'av-wrf', buildId: 'b1', cycle, createdAt: cycle, expiresAt: '2026-06-02T12:00:00Z' };
const build = { manifest: { ...run, frames: [frame], surfaces: [{ kind: 'native', profiles: {} }] } } as unknown as PinnedBuild;

function wave(overrides: object = {}) {
  const columns = Array.from({ length: DEFAULT_TRANSECT_COLUMNS }, (_, i) => {
    const t = i / (DEFAULT_TRANSECT_COLUMNS - 1);
    return {
      distanceM: 20_000 * t, lat: 46, lon: 7 + 0.25 * t, bearingDeg: 90, status: i === 10 ? 'unavailable' : 'valid',
      terrainM: 1100, z: [1300, 1800, 2500], theta: [290, 300, 310], w: [0.2, i === 10 ? 10 : 1.4, -2],
      rh: [60, 95, 55], uAlong: [i === 6 ? -4 : 4, 6, 8], vCross: [1, 1, 2]
    };
  });
  const fetchImpl = vi.fn(async () => Response.json({
    ...run, version: 1, frame, columns, gridKm: 2, waveCapable: true, lengthM: 20_000, ...overrides
  }));
  return new LaunchClient({ baseUrl: appOrigin, fetchImpl });
}

it('reads one pinned Wave hour with the chart mask, rotor geometry and unavailable column', async () => {
  const api = wave();
  expect(await readWave(api, build, points, frame.id, options)).toMatchObject({
    available: true, partial: true, valid_utc: validTime, motion_threshold_mps: 0.5,
    strongest_up: { vertical_mps: 1.4, altitude_msl_m: 1800 }, strongest_down: { vertical_mps: -2 },
    rotor_bands: [{ from_m: 2340, to_m: 2766, low_msl_m: 1650, high_msl_m: 1950 }],
    lowest_cloud_cell_msl_m: 1550, incomplete_m: [4255]
  });
  expect(api.xcOptions.fetchImpl).toHaveBeenCalledOnce();
});

it('withholds sections for the wrong run, unresolvable waves and absent profiles', async () => {
  for (const [change, reason] of [
    [{ buildId: 'other' }, 'transect_unavailable'],
    [{ waveCapable: false, gridKm: 13 }, 'coarse_grid'],
    [{ gridKm: 0.1 }, 'column_spacing']
  ] as const) {
    expect(await readWave(wave(change), build, points, frame.id, options)).toMatchObject({ available: false, reason });
  }
  expect(await readWave(wave(), build, [...points].reverse(), frame.id, options)).toMatchObject({ available: false, reason: 'wrong_section' });
  const api = wave();
  expect(await readWave(api, { ...build, manifest: { ...build.manifest, surfaces: [] } }, points, frame.id, options)).toMatchObject({ available: false });
  expect(api.xcOptions.fetchImpl).not.toHaveBeenCalled();
});

const { x, y } = inTile(46, 7);
function tile(f = '500 ft GND') {
  const coordinates = [[[7.05, 45.9], [7.05, 46.1], [7.2, 46.1], [7.2, 45.9], [7.05, 45.9]]];
  const features = [
    { id: 'r', k: 'nogo', c: '', n: 'TEST', s: 'R TEST', f, t: '1200 ft GND' },
    { id: 'a', k: 'ctl', c: 'D', n: 'AREA', s: 'TMA AREA', f: '65 FL STD', t: '115 FL STD' }
  ].map(properties => ({ type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates }, properties }));
  const index = new GeoJSONVT({ type: 'FeatureCollection', features }, { maxZoom: TILE_ZOOM, extent: TILE_EXTENT });
  return new Uint8Array(fromGeojsonVt({ area: index.getTile(TILE_ZOOM, x, y)! }, { version: 2, extent: TILE_EXTENT }));
}

it('omits openAIP by default and rejects stale, future, malformed or foreign releases before reads', async () => {
  const fetchImpl = vi.fn(async () => new Response());
  expect(await readAirspace(points, options)).toEqual({ available: false, reason: 'not_configured' });
  for (const url of [baseUrl.replace('06-01', '04-01'), baseUrl.replace('06-01', '06-02'), baseUrl + '?foo', baseUrl.replace('test.', 'other.')]) {
    expect(await readAirspace(points, options, { baseUrl: url, fetchImpl })).toMatchObject({ available: false });
  }
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('preserves unconverted AGL limits, conservative FL bounds, attribution and tile gaps', async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    expect(init?.redirect).toBe('manual');
    if (input === `${baseUrl}/tiles.json`) return Response.json([tileKey(x, y), tileKey(x + 1, y)]);
    if (input === `${baseUrl}/7/${x}/${y}.pbf`) return new Response(tile());
    return new Response(null, { status: 404 });
  };
  const res = await readAirspace([points[0]!, { lat: 46, lon: 8.6 }], options, { baseUrl, fetchImpl });
  expect(res).toMatchObject({
    available: true, partial: true, attribution: expect.stringContaining('CC BY-NC 4.0'), not_assessed: expect.arrayContaining(['clearance', 'airspace_gaps', 'AGL_to_MSL']),
    crossings: expect.arrayContaining([
      expect.objectContaining({ name: 'TEST', terrain_missing: true, floor: '500 ft GND', floor_low_msl_m: null, ceiling_high_msl_m: null }),
      expect.objectContaining({ name: 'AREA', floor: '65 FL STD', floor_low_msl_m: 1399, ceiling_high_msl_m: 4110 })
    ])
  });
  if (res.available) expect(res.unknown_m).toHaveLength(1);
});

it('treats a listed broken tile as unknown, while an unlisted tile is empty', async () => {
  for (const body of [tile(''), new Uint8Array(128 * 1024 + 1)]) {
    const res = await readAirspace(points, options, { baseUrl, fetchImpl: async url =>
      String(url).endsWith('json') ? Response.json([tileKey(x, y)]) : new Response(body) });
    expect(res).toMatchObject({ available: false, reason: 'tiles_unavailable', partial: true, crossings: [], unknown_m: [[0, expect.any(Number)]] });
  }
  expect(await readAirspace(points, options, { baseUrl, fetchImpl: async () => Response.json([]) }))
    .toMatchObject({ available: false, reason: 'invalid_index' });
  const fetchImpl = vi.fn(async () => Response.json([0]));
  expect(await readAirspace(points, options, { baseUrl, fetchImpl })).toMatchObject({ partial: false, crossings: [], unknown_m: [] });
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it('propagates cancellation through optional reads', async () => {
  const aborted = { ...options, signal: AbortSignal.abort() };
  await expect(readWave(wave(), build, points, frame.id, aborted)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(readAirspace(points, aborted)).rejects.toMatchObject({ name: 'AbortError' });
});
