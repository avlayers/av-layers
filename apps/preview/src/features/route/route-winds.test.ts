import type { PinnedBuild } from '@av/client';
import { WindDataCache } from '@av/client/wind';
import type { RegularLatLonGrid } from '@av/contracts/geometry';
import { STATUS_VALID } from '@av/contracts/layers';
import {
  encodeOverviewMode, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE, fieldStrides,
  LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, liftOverviewLayout, liftOverviewStrides,
  OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD, overviewStrides, toBytePlanes, WIND_FINE_CELL_BYTES,
  WIND_HEIGHTS, WIND_LIFT_MODE, WIND_MSL_HEIGHTS, WIND_OVERVIEW_CELLS, windLayout, windOverviewLayout, type WindFrame
} from '@av/contracts/wind-data';
import { describe, expect, it, vi } from 'vitest';
import type { RouteSample } from '@av/client/route/model';
import { bracket, RouteWinds } from './route-winds';

const DIGEST = 'a'.repeat(64);
const GRID: RegularLatLonGrid = { kind: 'regular-latlon', width: 16, height: 16, lon0: 5, lat0: 45, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: false };

function makeBuild() {
  const wind = windLayout(GRID.width, GRID.height, 16, 2), fine = windLayout(GRID.width, GRID.height, 64);
  const overview = overviewStrides(GRID).map(stride => {
    const layout = windOverviewLayout(GRID, stride);
    return { stride, shards: [{ sha256: DIGEST, indexSha256: DIGEST, count: layout.count, bytes: layout.count * layout.chunkBytes }] };
  });
  const lift = liftOverviewStrides(GRID).map(stride => {
    const layout = liftOverviewLayout(GRID, stride);
    return { stride, shards: [{ sha256: DIGEST, indexSha256: DIGEST, count: layout.count, bytes: layout.count * LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES }] };
  });
  const fields = [{
    layer: OVERVIEW_TERRAIN_FIELD,
    scale: OVERVIEW_TERRAIN_ENCODING.scale,
    offset: OVERVIEW_TERRAIN_ENCODING.offset,
    levels: fieldStrides(GRID).map(stride => ({ stride })),
    shards: [{ sha256: DIGEST, indexSha256: DIGEST, count: fieldStrides(GRID).length, bytes: fieldStrides(GRID).length * FIELD_CHUNK_BYTES }]
  }];
  const descriptor: WindFrame = {
    version: 6, frame: 'f001', levels: 2, tileSize: 16, fineTileSize: 64,
    wind: [{ sha256: DIGEST, indexSha256: DIGEST, count: wind.count, bytes: wind.count * wind.chunkBytes }],
    fine: [{ sha256: DIGEST, indexSha256: DIGEST, count: fine.count, bytes: fine.count * 64 * 64 * WIND_FINE_CELL_BYTES }],
    overview, lift, fields
  };
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  const build = {
    expiresAtMs: Date.parse(expiresAt),
    manifest: {
      model: 'icon-eu', buildId: 'b-terrain', expiresAt,
      mapData: { bytes: 128, sha256: DIGEST },
      frames: [{ id: 'f001' }],
      surfaces: [{ kind: 'native', grid: GRID }, { kind: 'fine', grid: GRID }],
      descriptors: { bounds: [5, 45, 9, 49] }
    }
  } as unknown as PinnedBuild;
  return { build, descriptor };
}

function makeOverviewTerrainChunk(elevationM: number): Uint8Array {
  const cells = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(cells.buffer);
  const stored = Math.round(elevationM * OVERVIEW_TERRAIN_ENCODING.scale) + OVERVIEW_TERRAIN_ENCODING.offset;
  for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
    const pos = i * FIELD_CELL_BYTES;
    view.setUint16(pos, stored, true);
    view.setUint8(pos + 2, STATUS_VALID);
  }
  return toBytePlanes(cells, FIELD_CELL_BYTES);
}

/** Overview wind where each `WIND_HEIGHTS` layer `h` has eastward wind `u = h / 100` m/s, `v = 0`. */
function makeOverviewWindChunk(mode: number): Uint8Array {
  const u = new Float32Array(WIND_OVERVIEW_CELLS), v = new Float32Array(WIND_OVERVIEW_CELLS), status = new Uint8Array(WIND_OVERVIEW_CELLS).fill(STATUS_VALID);
  const height = mode === 0 || mode === WIND_LIFT_MODE ? 0 : mode > WIND_LIFT_MODE ? WIND_MSL_HEIGHTS[mode - WIND_LIFT_MODE - 1]! : WIND_HEIGHTS[mode - 1]!;
  u.fill(height / 100);
  return encodeOverviewMode(u, v, status);
}

function makeFetch(descriptor: WindFrame, overviewTerrainM: number) {
  const terrainChunk = makeOverviewTerrainChunk(overviewTerrainM);
  const requested: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    if (url.endsWith('/data/f001')) return new Response(JSON.stringify(descriptor), { status: 200, headers: { 'content-type': 'application/json' } });
    const ov = /\/overview-\d+\/(\d+)(?:-(\d+))?$/.exec(url);
    if (ov) {
      const lo = Number(ov[1]), hi = Number(ov[2] ?? ov[1]);
      const parts = Array.from({ length: hi - lo + 1 }, (_, i) => makeOverviewWindChunk(lo + i));
      const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
      let at = 0;
      for (const p of parts) { out.set(p, at); at += p.length; }
      return new Response(out, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    const tf = new RegExp(`/field-${OVERVIEW_TERRAIN_FIELD}/(\\d+)(?:-(\\d+))?$`).exec(url);
    if (tf) {
      const lo = Number(tf[1]), hi = Number(tf[2] ?? tf[1]);
      const out = new Uint8Array((hi - lo + 1) * terrainChunk.length);
      for (let i = 0; i <= hi - lo; i++) out.set(terrainChunk, i * terrainChunk.length);
      return new Response(out, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchImpl, requested };
}

describe('route winds', () => {
  it('reads between the published heights, exact at the lowest, and null below lowest or above highest', () => {
    expect(bracket(WIND_HEIGHTS[0] - 1, WIND_HEIGHTS)).toBeNull();
    expect(bracket(-300, WIND_HEIGHTS)).toBeNull();
    expect(bracket(WIND_HEIGHTS[0], WIND_HEIGHTS)).toEqual({ low: WIND_HEIGHTS[0], high: WIND_HEIGHTS[0], t: 0 });
    expect(bracket(300, WIND_HEIGHTS)).toEqual({ low: 250, high: 500, t: 0.2 });
    expect(bracket(WIND_HEIGHTS.at(-1)!, WIND_HEIGHTS)).toMatchObject({ high: WIND_HEIGHTS.at(-1) });
    expect(bracket(WIND_HEIGHTS.at(-1)! + 1, WIND_HEIGHTS)).toBeNull();
  });

  it('reads route winds directly from MSL overview modes without fetching overview-terrain-m', async () => {
    const { build, descriptor } = makeBuild();
    const { fetchImpl, requested } = makeFetch(descriptor, 1800);
    const reader = new RouteWinds('https://api.test', new WindDataCache(), fetchImpl);
    const samples: RouteSample[] = [
      { atM: 0, lat: 46.5, lon: 6.5, frame: 'f001', leg: 0, etaMs: 0 },
      { atM: 10000, lat: 46.75, lon: 6.75, frame: 'f001', leg: 0, etaMs: 0 }
    ];
    const groundM = (atM: number) => atM === 0 ? 800 : 2800;
    const winds = await reader.read(build, samples, groundM, [1500, 2050, 2830, 5000], new AbortController().signal);
    const byPoint = (atM: number) => winds.filter(w => w.atM === atM).map(w => ({ heightM: w.heightM, mps: Number(w.mps.toFixed(2)) }));

    // Valley (fine DEM 800 m, coarse terrain 1800 m): the constant-MSL overview reads open valley air at 1500 m MSL
    // and true un-shifted 2050/2830/5000 m MSL without coarse-terrain distortion or 4000 m AGL cap.
    expect(byPoint(0)).toEqual([
      { heightM: 1500, mps: 15 },
      { heightM: 2050, mps: 20.5 },
      { heightM: 2830, mps: 28.3 },
      { heightM: 5000, mps: 50 }
    ]);
    // Peak (fine DEM 2800 m): 1500/2050/2830 m MSL are within MIN_AGL_M (60 m) of ground -> skipped; 5000 m MSL reads 50 m/s.
    expect(byPoint(10000)).toEqual([{ heightM: 5000, mps: 50 }]);
    expect(requested.some(url => url.includes(`/field-${OVERVIEW_TERRAIN_FIELD}/`))).toBe(false);

    // High plateau (fine DEM 3600 m, between 3500 m and 4500 m MSL stops): 3750, 4000, 4250 m MSL blend 'surface' (0 m/s at 3610 m)
    // to 4500 m MSL (45 m/s) instead of dropping low-level barbs because 3500 m MSL is below ground!
    const highWinds = await reader.read(build, [{ atM: 0, lat: 46.5, lon: 6.5, frame: 'f001', leg: 0, etaMs: 0 }], () => 3600, [3750, 4000, 4250], new AbortController().signal);
    expect(highWinds.map(w => ({ heightM: w.heightM, mps: Number(w.mps.toFixed(2)) }))).toEqual([
      { heightM: 3750, mps: Number((45 * (3750 - 3610) / (4500 - 3610)).toFixed(2)) },
      { heightM: 4000, mps: Number((45 * (4000 - 3610) / (4500 - 3610)).toFixed(2)) },
      { heightM: 4250, mps: Number((45 * (4250 - 3610) / (4500 - 3610)).toFixed(2)) }
    ]);

    // Tight shared cache (holds only descriptor + 2 overview chunks = 32 KiB + 2 * 5120 B = 43,008 B):
    // unpinning older bracket modes via trimHeights lets all 5 consecutive brackets read without WindCapacityError!
    const tightCache = new WindDataCache(45_000, 64);
    const tightReader = new RouteWinds('https://api.test', tightCache, fetchImpl);
    const multiBand = await tightReader.read(build, [{ atM: 0, lat: 46.5, lon: 6.5, frame: 'f001', leg: 0, etaMs: 0 }], () => 800, [1250, 1750, 2250, 2750, 3250, 4000], new AbortController().signal);
    expect(multiBand.map(w => w.heightM).sort((a, b) => a - b)).toEqual([1250, 1750, 2250, 2750, 3250, 4000]);
  });
});
