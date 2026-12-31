import { describe, expect, it } from 'vitest';
import { createProductDescriptors } from '@av/contracts';
import { getProduct, PRODUCTS } from '@av/contracts/models';
import { cumulativeM, decodeRoute, encodeRoute, flightMs, pointAlong } from '@av/client/route/model';
import { bearingDeg, ddaGridSegment, distanceM, lonNear, prepareGridGeometry, type LambertConformalGrid, type RegularLatLonGrid, type RotatedLatLonGrid } from '@av/contracts/geometry';
import { cappedPeakNetClimbMps } from '@av/contracts/units';
import { DEFAULT_HORIZON_DEG, solarPosition } from '@av/solar';
import { XC_POLAR_SPEEDS_KMH, XC_POLARS } from '@av/contracts/xc-file';
import {
  FAI_MIN_LEG_SHARE, FAI_SCORE_MIN_LEG_SHARE, MAX_SUGGESTED_ROUTE_M,
  resolveXcEstimateTime, routeEstimateResponseSchema, xcEstimateStart, type SuggestedXcRoute
} from '@av/contracts/xc-route';
import { cellSunsetMs, waterRangeM } from './flight.ts';
import { scoreRoute } from '@av/contracts/fai';
import type { XcAirspaceIndex } from './airspace.ts';
import { buildCandidateGraph, linkVertices } from './candidate-graph.ts';
import { createChainEvaluator, resolveOriginAir } from './leg-evaluator.ts';
import {
  AIRSPACE_TILE_ZOOM, airspaceRing, airspaceTilesAround, airspaceTilesForBox, buildMapDataXcLattice, classifyHardHazard, computeRowInvDx, createXcAirspaceIndex, decodeAirspaceMvtTile,
  getLatticeMetricBasis, isHardHazard, locateLatticePoint, oct8, searchRadiusM, selectSolarDayFrames, solarDayIndex, xcHazardInputs,
  DIRS, effectiveXcAirspeedMps, prepareSolvedLattice, solveXcGrid, solveXcOpenGrid, suggestXcRoutes, wingFromSpeedKmh,
  XC_HAZ_GUST, XC_HAZ_LOW_CLOUD, XC_HAZ_RAIN, XC_HAZ_STAR, XC_HAZ_STORM, XC_HAZ_WIND_ALOFT,
  XC_POLAR_PRESETS, XC_SEVERE_ROUTE, XC_SEVERE_STORM,
  type DecodedAirspaceTile, type MapDataChunkProvider, type XcFrameMeta, type XcLattice
} from './index.ts';
import {
  CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_MAYBE, CLOUD_TIER_SHIFT,
  encodeLift, encodeOverviewMode, FIELD_ENCODINGS, FIELD_TILE_SIZE, fieldLayout, LIFT_OVERVIEW_TILE_SIZE, liftOverviewLayout,
  overviewMode, OVERVIEW_TERRAIN_CREST_SHIFT, OVERVIEW_TERRAIN_CREST_STEP_M, OVERVIEW_TERRAIN_ENCODING, PRECIP_STORM_SHIFT,
  STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT, toBytePlanes, WIND_LIFT_MODE, WIND_OVERVIEW_CELLS
} from '@av/contracts/wind-data';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';

interface BoxZone {
  readonly k: string; readonly c: string; readonly n: string; readonly f?: string; readonly t: string;
  readonly short?: string; readonly s: number; readonly nLat: number; readonly w: number; readonly e: number;
}
const pushVar = (out: number[], v: number) => {
  let n = v >>> 0;
  while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; }
  out.push(n);
};
const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
const msg = (tag: number, body: readonly number[]) => {
  const out: number[] = []; pushVar(out, tag); pushVar(out, body.length);
  for (const b of body) out.push(b);
  return out;
};
const strBytes = (s: string) => [...new TextEncoder().encode(s)];
const mercPt = (lat: number, lon: number, tx: number, ty: number, extent: number) => {
  const rad = (lat * Math.PI) / 180, sin = Math.sin(rad);
  const fx = ((lon + 180) / 360) * (1 << AIRSPACE_TILE_ZOOM);
  const fy = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * (1 << AIRSPACE_TILE_ZOOM);
  return [Math.round((fx - tx) * extent), Math.round((fy - ty) * extent)] as const;
};
const encodeMvtTile = (tx: number, ty: number, zones: readonly BoxZone[], omitExtent = false): Uint8Array => {
  const keys = ['k', 'c', 'n', 'f', 't', 's'], extent = omitExtent ? 4096 : 8192;
  const vals: string[] = [];
  const valIdx = (s: string) => { const i = vals.indexOf(s); if (i >= 0) return i; vals.push(s); return vals.length - 1; };
  const feats: number[][] = [];
  for (const z of zones) {
    const [x0, y0] = mercPt(z.nLat, z.w, tx, ty, extent), [x1, y1] = mercPt(z.s, z.e, tx, ty, extent);
    const tags: number[] = [];
    for (const [ki, sv] of [[0, z.k], [1, z.c], [2, z.n], [3, z.f], [4, z.t], [5, z.short ?? z.n]] as const) {
      if (sv === undefined) continue;
      pushVar(tags, ki); pushVar(tags, valIdx(sv));
    }
    const geom: number[] = [];
    pushVar(geom, (1 << 3) | 1); pushVar(geom, zz(x0)); pushVar(geom, zz(y0));
    pushVar(geom, (3 << 3) | 2);
    pushVar(geom, zz(x1 - x0)); pushVar(geom, zz(0));
    pushVar(geom, zz(0)); pushVar(geom, zz(y1 - y0));
    pushVar(geom, zz(x0 - x1)); pushVar(geom, zz(0));
    pushVar(geom, (1 << 3) | 7);
    feats.push([...msg(18, tags), 24, 3, ...msg(34, geom)]);
  }
  const layer = [
    120, 2, ...msg(10, strBytes('area')), ...omitExtent ? [] : [40, 128, 64],
    ...keys.flatMap(k => msg(26, strBytes(k))),
    ...vals.flatMap(v => msg(34, msg(10, strBytes(v)))),
    ...feats.flatMap(f => msg(18, f))
  ];
  return Uint8Array.from(msg(26, layer));
};

/** Production airspace over lat/lon boxes, cut along the z7 tiles they cross. */
const boxAir = (zones: readonly BoxZone[], controlled?: 'include'): XcAirspaceIndex => {
  const tiles = new Map<number, DecodedAirspaceTile>(), Z = 1 << AIRSPACE_TILE_ZOOM;
  const lonAt = (x: number) => (x / Z) * 360 - 180, latAt = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / Z))) * 180) / Math.PI;
  const byTile = new Map<number, BoxZone[]>();
  for (const z of zones) {
    const [x0, y0] = mercPt(z.nLat, z.w, 0, 0, 1e6).map(v => v / 1e6), [x1, y1] = mercPt(z.s, z.e, 0, 0, 1e6).map(v => v / 1e6);
    for (let tx = Math.floor(x0); tx <= Math.floor(x1 - 1e-9); tx++) {
      for (let ty = Math.floor(y0); ty <= Math.floor(y1 - 1e-9); ty++) {
        const cut = { ...z, w: Math.max(z.w, lonAt(tx)), e: Math.min(z.e, lonAt(tx + 1)), nLat: Math.min(z.nLat, latAt(ty)), s: Math.max(z.s, latAt(ty + 1)) };
        const key = tx * Z + ty;
        byTile.set(key, [...byTile.get(key) ?? [], cut]);
      }
    }
  }
  for (const [key, cut] of byTile) tiles.set(key, decodeAirspaceMvtTile(encodeMvtTile(Math.floor(key / Z), key % Z, cut)));
  return createXcAirspaceIndex(tiles, controlled);
};
/** A limit from `f` over 3 degrees around (`lat`, `lon`), but none within `half` degrees of it. */
const holeAir = (lat: number, lon: number, half: number, f: string) => boxAir([
  limitBox(lat - 3, lat - half, lon - 3, lon + 3, f), limitBox(lat + half, lat + 3, lon - 3, lon + 3, f),
  limitBox(lat - half, lat + half, lon - 3, lon - half, f), limitBox(lat - half, lat + half, lon + half, lon + 3, f)
]);
/** Airspace with a limit only far from every test lattice: present, but nothing near the tests. */
const farAir = () => boxAir([limitBox(-1, 0, 0, 1, '1000 m MSL')]);
/** A limit from `f` (a published limit key such as `1950 m MSL`) over a lat/lon box. */
const limitBox = (s: number, nLat: number, w: number, e: number, f: string, k = 'nogo'): BoxZone => ({ k, c: 'R', n: 'TEST', f, t: '195 FL STD', s, nLat, w, e });

function makeSyntheticLattice(opts: {
  lon0?: number;
  lat0?: number;
  columns?: number;
  rows?: number;
  frameCount?: number;
  windU?: number;
  windV?: number;
  afternoonBlowoutFromFrame?: number;
  climbMps?: number;
  ceilingM?: number;
  stormAfterFrame?: number;
  stormColStart?: number;
  wrapLongitude?: boolean;
  seaExceptStrip?: boolean;
}): XcLattice {
  const columns = opts.columns ?? 32, rows = opts.rows ?? 32, cells = columns * rows;
  const lon0 = opts.lon0 ?? 6.2, lat0 = opts.lat0 ?? 45.8;
  const baseUtcHour = Math.round(10 - lon0 / 15);
  // One frame after the flying hours, at night, so the last flying hour ends at a frame (#2323).
  const frames: XcFrameMeta[] = Array.from({ length: (opts.frameCount ?? 8) + 1 }, (_, i) => {
    const validMs = Date.UTC(2026, 6, 15, baseUtcHour + i, 0, 0);
    return { id: `f0${10 + i}`, validTime: new Date(validMs).toISOString(), validMs };
  });

  const lats = new Float64Array(cells), lons = new Float64Array(cells);
  const groundM = new Float32Array(cells).fill(600), crestM = new Float32Array(cells).fill(750);
  const covered = new Uint8Array(cells).fill(1), land = new Uint8Array(cells).fill(1);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const idx = r * columns + c;
      lats[idx] = lat0 + (r - rows / 2) * 0.04;
      lons[idx] = opts.wrapLongitude ? -180 + (c * 360) / columns : lon0 + (c - columns / 2) * 0.055;
      const isSea = opts.seaExceptStrip ? (r < 14 || r > 17) : (!opts.wrapLongitude && c <= 1);
      if (isSea) {
        groundM[idx] = 0; crestM[idx] = 0; land[idx] = 0;
        if (opts.seaExceptStrip) covered[idx] = 0;
      }
    }
  }

  const F = frames.length;
  const ceilingM = new Float32Array(F * cells).fill(opts.ceilingM ?? 2600);
  const climbMps = new Float32Array(F * cells).fill(opts.climbMps ?? 1.8);
  const windU = new Float32Array(F * cells).fill(opts.windU ?? 1.0);
  const windV = new Float32Array(F * cells).fill(opts.windV ?? 0.5);
  const hazard = new Uint8Array(F * cells);
  const unavailable = new Uint8Array(F * cells);
  const daylight = new Uint8Array(F * cells).fill(1, 0, (F - 1) * cells);

  if (opts.afternoonBlowoutFromFrame !== undefined) {
    for (let f = opts.afternoonBlowoutFromFrame; f < F; f++) {
      windU.fill(12.5, f * cells, (f + 1) * cells);
    }
  }

  if (opts.stormAfterFrame !== undefined) {
    for (let f = opts.stormAfterFrame; f < F; f++) {
      for (let r = 0; r < rows; r++) {
        for (let c = opts.stormColStart ?? 0; c < columns; c++) {
          hazard[f * cells + r * columns + c] = 1;
        }
      }
    }
  }

  const dxM = 4300, dyM = 4450;
  return {
    model: 'icon-eu', buildId: 'test-build-01', localSolarDate: '2026-07-15',
    columns, rows, dxM, dyM,
    rowInvDx: computeRowInvDx(columns, rows, lats, lons, dxM),
    wrapLongitude: opts.wrapLongitude ?? false,
    frames, lats, lons,
    groundM, crestM, covered, land, ceilingM, climbMps, windU, windV, hazard, unavailable, daylight
  };
}

it('checks airspace out to the rounded grid across the equator and antimeridian', () => {
  const grid = { lats: Float64Array.of(0, 4.5), lons: Float64Array.of(177, 182.5) };
  const tiles = airspaceTilesAround(2.251, 179.75, 250_000, grid);
  expect(tiles).toContainEqual({ x: 0, y: 64, key: 64 });
  expect(tiles).toContainEqual({ x: 126, y: 64, key: 126 * 128 + 64 });
  expect(tiles.length).toBeLessThan(12);
});

describe('@av/xc space-time solver & task optimizer', () => {
  it('reads the published gust limit only for a finite parameter and checks CAPE availability independently', () => {
    const descriptors = createProductDescriptors(getProduct('gfs')!);
    const { layers, methods } = descriptors, star = layers['star-rating']!.methodId;
    expect(layers['cape-jkg']).toBeDefined();
    for (const limit of [32, 0, Infinity, NaN]) {
      const current = { ...methods[star]!, parameters: { gustHazardKmh: limit } };
      expect(xcHazardInputs({ ...descriptors, methods: { [star]: current } })).toEqual({
        gustHazardKmh: Number.isFinite(limit) ? limit : undefined, expectCape: true
      });
    }
    expect(xcHazardInputs({ ...descriptors, layers: {} })).toEqual({ gustHazardKmh: undefined, expectCape: false });
  });

  it('checks just launch airspace when no start qualifies and prepares each covered grid cell once for both fields', () => {
    let calls = 0;
    // Counts the solver's own point reads, not the index's internal ones.
    const far = farAir();
    const airspace: XcAirspaceIndex = { ...far, maxAltitudeM: (la, lo, g) => { calls++; return far.maxAltitudeM(la, lo, g); } };
    const lattice = { ...makeSyntheticLattice({ columns: 12, rows: 12, climbMps: 0 }), airspace };
    const rejected = suggestXcRoutes(lattice, { lat: 45.8, lon: 6.2 });
    expect(rejected.summary.unflyableReason).toBe('no-lift');
    expect(calls).toBe(1);

    calls = 0;
    lattice.climbMps.fill(2);
    const both = solveXcGrid(lattice);
    expect(calls).toBe(lattice.covered.length);
    expect(both).toEqual(solveXcGrid({ ...lattice, airspace: undefined }));
  });

  it('preserves all 16 bearings on sub-cell steps beside an advancing storm', () => {
    const grid = makeSyntheticLattice({ columns: 12, rows: 12, windU: 2.2, windV: -0.9, stormAfterFrame: 4, stormColStart: 7 });
    const center = 6 * grid.columns + 6, spacing = 55_000;
    const axis = new Float32Array(grid.land.length).fill(1 / spacing), zero = new Float32Array(grid.land.length);
    const metricBasis = { dFxEast: axis, dFyNorth: axis, dFyEast: zero, dFxNorth: zero };
    let reach: number[] = [];
    solveXcOpenGrid({ ...grid, dxM: spacing, dyM: spacing, metricBasis }, XC_POLAR_PRESETS['pg-sport'], undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === center) reach = Array.from(dpNext.subarray(cell * DIRS, (cell + 1) * DIRS), Math.round);
      return 0;
    });
    // Metres clockwise from north. Both heading ties and the origin weight matter near the wall (`c <= 1` sea has 0 thermal airspeed).
    // The final glide ends by sunset (#2322), so bearings whose flight runs to the end of the day lose it.
    expect(reach).toEqual([
      147967, 75316, 90842, 93435, 104674, 149725, 176521, 197639,
      206054, 184128, 173078, 135544, 132188, 116073, 136597, 136238
    ]);
  });

  it('recommends a valid closed FAI triangle (>= 28.5% shortest leg) on a light-wind booming thermal day', () => {
    const lattice = makeSyntheticLattice({ windU: 1.2, windV: 0.5, climbMps: 1.9, ceilingM: 2800 });
    const est = suggestXcRoutes(lattice, { lat: 45.8, lon: 6.2, name: 'Planfait' });
    expect(() => routeEstimateResponseSchema.parse(est)).not.toThrow();
    expect(est.summary.recommendedMode).toBe('fai');
    expect(est.summary.maxFaiTriangleKm).toBeGreaterThan(35);
    const fai = est.routes.find(r => r.mode === 'fai')!;
    expect(fai).toBeDefined();
    expect(fai.closed).toBe(true);
    expect(fai.turnpoints[0]).toEqual(fai.turnpoints.at(-1));
    // Launch lies on one side of the triangle.
    const [first, second, third, home] = fai.legShares;
    expect(Math.min(first! + home!, second!, third!)).toBeGreaterThanOrEqual(FAI_MIN_LEG_SHARE);
  });

  it('captures polar wind-blowout cliff: pg-club gets 0 km closed triangle while hang-glider penetrates upwind', () => {
    const lattice = makeSyntheticLattice({ windU: 8.8, windV: 0, climbMps: 2.2, ceilingM: 2700 });
    const club = solveXcGrid(lattice, XC_POLAR_PRESETS['pg-club']);
    const hg = solveXcGrid(lattice, XC_POLAR_PRESETS['hang-glider']);
    const center = 16 * 32 + 16;
    expect(club.dayPeakTriangleM[center]!).toBe(0);
    expect(club.dayPeakOpenM[center]!).toBeGreaterThan(60_000);
    expect(hg.dayPeakTriangleM[center]!).toBeGreaterThan(40_000);
  });

  it('preserves early-closing morning triangles before a late-afternoon valley-wind blowout', () => {
    const lattice = makeSyntheticLattice({ windU: 1.5, windV: 0, afternoonBlowoutFromFrame: 5, climbMps: 2.0, ceilingM: 2700 });
    const solved = solveXcGrid(lattice, XC_POLAR_PRESETS['pg-sport']);
    const center = 16 * 32 + 16;
    expect(solved.triangleM[center]!).toBeGreaterThan(40_000);
  });

  it('caps a triangle by the Open reach from launch, so a cell without lift to climb out shows none (#2388)', () => {
    const lattice = makeSyntheticLattice({ windU: 1.5, windV: 0, climbMps: 2.0, ceilingM: 2700 });
    const cells = lattice.columns * lattice.rows, center = 16 * 32 + 16;
    lattice.climbMps[center] = 0; // no thermal at the launch in the first hour
    const solved = solveXcGrid(lattice, XC_POLAR_PRESETS['pg-sport']);
    expect(solved.openM[center]).toBe(0);
    expect(solved.triangleM[center]).toBe(0);
    expect(solved.triangleM[cells + center]!).toBeGreaterThan(40_000);
    // Each leg is at most half the Open reach, as the triangle field caps it.
    expect(Math.max(...solved.triangleM.map((t, fc) => t - 1.5 * solved.openM[fc]!))).toBeLessThanOrEqual(1);
  });

  it('flies a time-bound triangle in the window left after the climb from launch (#2405)', () => {
    const triangleAt = (groundM: number) => {
      const lattice = makeSyntheticLattice({ windU: 0, windV: 0, climbMps: 2.0, ceilingM: 2700 });
      const cells = lattice.columns * lattice.rows, center = 16 * 32 + 16;
      lattice.daylight.fill(0, cells); // a one-hour window, so time binds
      lattice.groundM[center] = lattice.crestM[center] = groundM;
      return solveXcGrid(lattice, XC_POLAR_PRESETS['pg-sport']).triangleM[center]!;
    };
    // 1,400 m less to climb at 2 m/s gives the circuit 700 s more, at no less than 5 m/s round the course.
    const low = triangleAt(600), high = triangleAt(2000);
    expect(low).toBeGreaterThan(10_000);
    expect(high - low).toBeGreaterThan(700 * 5);
  });

  it('preserves low-speed headwind penetration and the water reserve for both XC solvers', () => {
    expect(wingFromSpeedKmh(5).trimSpeedKmh).toBe(34.5);
    expect(wingFromSpeedKmh(36)).toBe(XC_POLAR_PRESETS['pg-club']);
    expect(wingFromSpeedKmh(90).trimSpeedKmh).toBe(85);
    expect(waterRangeM(150, 10)).toBe(0);
    expect(waterRangeM(1150, 10)).toBe(7000);
    expect(waterRangeM(3000, 10)).toBe(15_000);
  });

  it('bounds closed triangles on narrow coastal strips so vertices cannot extend over uncovered ocean', () => {
    const strip = makeSyntheticLattice({ windU: 0.5, windV: 0, climbMps: 2.2, ceilingM: 2800, seaExceptStrip: true });
    const solved = solveXcGrid(strip, XC_POLAR_PRESETS['pg-sport']);
    const center = 16 * 32 + 16;
    expect(solved.dayPeakOpenM[center]!).toBeGreaterThan(45_000);
    // Strip is only 4 rows (~17 km) wide north-south, so equilateral triangles cannot exceed ~3x corridor width
    expect(solved.dayPeakTriangleM[center]!).toBeLessThan(solved.dayPeakOpenM[center]! * 0.75);
  });

  it('withholds routes on hazardous days and wraps cleanly across the antimeridian on periodic grids', () => {
    const storm = makeSyntheticLattice({ stormAfterFrame: 0, stormColStart: 0 });
    const est = suggestXcRoutes(storm, { lat: 45.8, lon: 6.2 });
    expect(est.routes).toHaveLength(0);
    expect(est.summary.unflyableReason).toBe('hazard');

    const global = makeSyntheticLattice({ columns: 36, rows: 16, lat0: -20, lon0: 180, windU: -4.0, windV: 0, wrapLongitude: true });
    const solved = solveXcGrid(global, XC_POLAR_PRESETS['pg-sport']);
    // Column 0 (-180°) flying west (`windU = -4`) wraps into column 35 (+170°) without domain clipping!
    expect(solved.dayPeakOpenM[8 * 36]!).toBeGreaterThan(40_000);
  });

  it('clamps only within half a frame step and keeps an exact fractional longitude across year end', () => {
    const start = Date.parse('2026-12-31T15:43:12Z');
    const frames = Array.from({ length: 26 }, (_, i) => {
      const validMs = start + (i - 1) * 3_600_000;
      return { id: String(i), validMs, validTime: new Date(validMs).toISOString() };
    });
    const select = (ms: number) => selectSolarDayFrames(frames, 169.2, ms);
    expect(solarDayIndex(169.2, start)).toBe(20819);
    expect(select(start - 1)).toEqual({ date: '2026-12-31', frames: frames.slice(0, 1), outOfHorizon: false });
    expect(select(start)).toEqual({ date: '2027-01-01', frames: frames.slice(1, 25), outOfHorizon: false });
    expect(select(start + 1)).toEqual(select(start));
    expect(select(start - 5_400_000).frames).toEqual(frames.slice(0, 1));
    expect(select(start - 5_400_001).outOfHorizon).toBe(true);
    expect(select(start + 88_200_000).frames).toEqual(frames.slice(-1));
    expect(select(start + 88_200_001).outOfHorizon).toBe(true);
    expect(selectSolarDayFrames([], 169.2, start)).toEqual({ date: '2027-01-01', frames: [], outOfHorizon: true });
  });

  it('checks XC Day coverage at solar noon for the canonical route longitude', () => {
    const noon = Date.parse('2027-01-01T00:43:12Z');
    const start = (frames: number[]) => xcEstimateStart(noon, frames.map(validMs => ({ validMs })), -45, 169.20001, 'day', noon - 86_400_000);
    expect(start([noon - 1, noon])).toEqual({ time: '2027-01-01', atMs: noon });
    expect(start([noon + 1])).toEqual({ time: '2027-01-01T00:43:12.001Z', atMs: noon + 1 });
    expect(start([])).toEqual({ time: '2027-01-01', atMs: null });
  });

  it('keeps New Zealand afternoon frames across 03:00 UTC in one unbroken local solar day', () => {
    const frames: XcFrameMeta[] = Array.from({ length: 36 }, (_, h) => {
      const validMs = Date.UTC(2026, 11, 27, h, 0, 0);
      return { id: `f${String(h + 1).padStart(3, '0')}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const selected = selectSolarDayFrames(frames, 169.2, Date.UTC(2026, 11, 28, 2, 0, 0));
    const utcHours = selected.frames.map(f => new Date(f.validMs).getUTCHours() + (new Date(f.validMs).getUTCDate() - 27) * 24);
    expect(utcHours).toContain(26);
    expect(utcHours).toContain(28);
  });

  it('solves a full 48x48x8 space-time grid AND 4-mode route optimization in milliseconds', () => {
    const lattice = makeSyntheticLattice({ columns: 48, rows: 48, windU: 1.8, windV: 0.9, climbMps: 2.1, ceilingM: 2900 });
    for (let i = 0; i < 3; i++) {
      solveXcGrid(lattice);
      suggestXcRoutes(lattice, { lat: 45.8, lon: 6.2 });
      suggestXcRoutes(lattice, { lat: 45.8, lon: 6.2 });
    }
    const t0 = performance.now();
    const liveEst = suggestXcRoutes(lattice, { lat: 45.8, lon: 6.2 });
    const liveMs = performance.now() - t0;
    const t1 = performance.now();
    const solved = solveXcGrid(lattice);
    const gridMs = performance.now() - t1;

    expect(liveEst.routes.map(r => r.mode)).toEqual(expect.arrayContaining(['fai', 'flat', 'oar', 'open']));
    expect(solved.dayPeakTriangleM[24 * 48 + 24]!).toBeGreaterThan(80_000);
    expect(liveMs).toBeLessThan(600);
    expect(gridMs).toBeLessThan(2000);
  });

  it('aligns wingFromSpeedKmh preset speeds with XC_POLAR_PRESETS and enforces positive cruxClearanceM + climb time after glide gaps', () => {
    for (const id of XC_POLARS) {
      expect(wingFromSpeedKmh(XC_POLAR_SPEEDS_KMH[id])).toEqual(XC_POLAR_PRESETS[id]);
    }
    // Monotonicity across 15..55 km/h (no 32 -> 33 km/h cliff; 20 km/h default penetrates moderate wind)
    let prevTrim = 0;
    for (const spd of [15, 20, 25, 30, 32, 33, 36, 39, 42, 50, 55]) {
      const w = wingFromSpeedKmh(spd);
      expect(w.trimSpeedKmh).toBeGreaterThanOrEqual(prevTrim);
      prevTrim = w.trimSpeedKmh;
    }
    const windyDefault = makeSyntheticLattice({ windU: 4.5, windV: 0, climbMps: 2.0, ceilingM: 2800 });
    const est20 = suggestXcRoutes(windyDefault, { lat: 45.8, lon: 6.2 }, { speedKmh: 20 });
    expect(est20.summary.maxFaiTriangleKm).toBeGreaterThan(25);

    // Single isolated thermal peak surrounded by 0 m/s dead sea-breeze plains cannot extrapolate a 100+ km closed triangle
    const isolatedPeak = makeSyntheticLattice({ windU: 0.5, windV: 0, climbMps: 0, ceilingM: 900 });
    const pCells = isolatedPeak.columns * isolatedPeak.rows;
    const center = 16 * 32 + 16;
    for (let f = 0; f < isolatedPeak.frames.length; f++) {
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        const c = (16 + dr) * 32 + (16 + dc);
        isolatedPeak.climbMps[f * pCells + c] = 3.2;
        isolatedPeak.ceilingM[f * pCells + c] = 3200;
      }
    }
    const isoSolved = solveXcGrid(isolatedPeak, XC_POLAR_PRESETS['pg-sport']);
    expect(isoSolved.dayPeakTriangleM[center]!).toBeLessThan(35_000);

    // 72h continuous Arctic midnight sun resets across local solar 03:00 instead of integrating a 3-day flight
    const arcticFrames: XcFrameMeta[] = Array.from({ length: 48 }, (_, h) => {
      const validMs = Date.UTC(2026, 5, 21, h, 0, 0);
      return { id: `f${String(h).padStart(3, '0')}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const arcticBase = makeSyntheticLattice({ lat0: 69.5, lon0: 19.0, columns: 24, rows: 24, climbMps: 1.5, ceilingM: 2200 });
    const aCells = 24 * 24, aF = arcticFrames.length;
    const arctic: XcLattice = {
      ...arcticBase,
      frames: arcticFrames,
      ceilingM: new Float32Array(aF * aCells).fill(2200),
      climbMps: new Float32Array(aF * aCells).fill(1.5),
      windU: new Float32Array(aF * aCells).fill(2.0),
      windV: new Float32Array(aF * aCells),
      hazard: new Uint8Array(aF * aCells),
      unavailable: new Uint8Array(aF * aCells),
      daylight: new Uint8Array(aF * aCells).fill(1)
    };
    const arcticSolved = solveXcGrid(arctic, XC_POLAR_PRESETS['pg-sport']);
    expect(arcticSolved.dayPeakOpenM[12 * 24 + 12]!).toBeLessThan(360_000);

    // Missing (`unavailable`) inputs block reach without reporting `hazard`
    const unavailLat = makeSyntheticLattice({ climbMps: 2.2, ceilingM: 2900 });
    unavailLat.unavailable.fill(1);
    const unavailEst = suggestXcRoutes(unavailLat, { lat: 45.8, lon: 6.2 });
    expect(unavailEst.routes).toHaveLength(0);

    const alpine = makeSyntheticLattice({ windU: 0, windV: 0, climbMps: 0.45, ceilingM: 2200 });
    const cells = alpine.columns * alpine.rows;
    // Carve a deep valley floor with high ridge crests and a blue hole midway so final glides and low-save climbs are exercised
    for (let i = 0; i < cells; i++) {
      alpine.groundM[i] = 500;
      alpine.crestM[i] = 1800;
    }
    for (let f = 0; f < alpine.frames.length; f++) {
      for (let c = 18; c <= 21; c++) {
        for (let r = 0; r < alpine.rows; r++) alpine.climbMps[f * cells + r * alpine.columns + c] = 0;
      }
    }
    const est = suggestXcRoutes(alpine, { lat: 45.8, lon: 6.2, groundM: 1800 });
    for (const r of est.routes) {
      expect(r.cruxClearanceM).toBeGreaterThanOrEqual(30);
      // Zero wind + 0.45 m/s weak thermals cannot exceed still-air MacCready average speed
      expect(r.averageSpeedKmh).toBeLessThan(28);
    }
  });

  it('keeps the Auto vertex order and computes only launch legs for out-and-return', () => {
    const lattice = makeSyntheticLattice({ columns: 16, rows: 16, windU: 1.8, windV: 0.9, climbMps: 2.1, ceilingM: 2900 });
    const origin = { lat: 45.8, lon: 6.2, groundM: 600 }, polar = XC_POLAR_PRESETS['pg-sport'];
    const args = [lattice, solveXcOpenGrid(lattice, polar), origin, locateLatticePoint(lattice, origin.lat, origin.lon), lattice.frames.map((_, f) => f), polar] as const;
    const full = buildCandidateGraph(...args), V = full.vertices.length;
    expect(full.triVertexLimit).toBeLessThan(full.oarVertexLimit);
    expect(full.oarVertexLimit).toBeLessThan(V);
    for (const mode of ['fai', 'flat', 'oar', 'open'] as const) {
      const graph = buildCandidateGraph(...args, mode);
      const n = mode === 'open' ? V : mode === 'oar' ? full.oarVertexLimit : full.triVertexLimit;
      expect(graph.vertices).toEqual(full.vertices.slice(0, n));
      expect(graph.pairDistM).toHaveLength(n * n);
      expect(graph.pairDistM.filter(Boolean)).toHaveLength((n - 1) * (mode === 'oar' ? 2 : n));
      for (const key of ['pairDistM', 'pairUx', 'pairUy'] as const) {
        expect(graph[key].subarray(0, n)).toEqual(full[key].subarray(0, n));
        expect(graph[key][(n - 1) * n]).toBe(full[key][(n - 1) * V]);
      }
    }
  });

  it('blocks enclosed walls, oblique hazard cells, coarse self-loops, free launch climbs, and past departures (P0 #1, #5, #6, #8)', () => {
    // 1. Complete 5x5 enclosure around launch (hazard, unavailable, or 3,200 m terrain under 2,600 m ceiling)
    for (const wall of ['hazard', 'unavailable', 'terrain'] as const) {
      const lat = makeSyntheticLattice({ columns: 5, rows: 5, windU: 3, windV: 0, climbMps: 2.0, ceilingM: 2600 });
      const center = 2 * 5 + 2, cells = 25;
      for (let i = 0; i < cells; i++) {
        lat.covered[i] = 1; lat.land[i] = 1; lat.groundM[i] = 600; lat.crestM[i] = 650;
      }
      for (let c = 0; c < cells; c++) {
        if (c === center) continue;
        if (wall === 'terrain') { lat.groundM[c] = 3200; lat.crestM[c] = 3200; }
        for (let f = 0; f < lat.frames.length; f++) {
          if (wall === 'hazard') lat.hazard[f * cells + c] = 1;
          if (wall === 'unavailable') lat.unavailable[f * cells + c] = 1;
        }
      }
      const solved = solveXcGrid(lat, XC_POLAR_PRESETS['pg-sport']);
      expect(solved.dayPeakTriangleM[center]!).toBe(0);
      expect(solved.dayPeakOpenM[center]!).toBeLessThan(15_000);
      const est = suggestXcRoutes(lat, { lat: lat.lats[center]!, lon: lat.lons[center]! });
      expect(est.routes).toHaveLength(0);
      expect(est.summary.maxOpenKm).toBe(0);
    }

    // 2. Oblique DDA cell crossing along open route rejects path when crossed cell is hazardous
    const clear = makeSyntheticLattice({ columns: 25, rows: 25, windU: 0, windV: 0, climbMps: 1.9, ceilingM: 2600 });
    for (let i = 0; i < 625; i++) { clear.covered[i] = 1; clear.land[i] = 1; clear.groundM[i] = 600; clear.crestM[i] = 750; }
    const clearOrig = { lat: clear.lats[312]!, lon: clear.lons[312]!, groundM: 600 };
    const baseOpen = suggestXcRoutes(clear, clearOrig, { mode: 'open' }).routes[0]!;
    expect(baseOpen).toBeDefined();
    // Poison the midpoint cell along the winning ray across all frames and verify fresh evaluation rejects it
    const poisoned = makeSyntheticLattice({ columns: 25, rows: 25, windU: 0, windV: 0, climbMps: 1.9, ceilingM: 2600 });
    for (let i = 0; i < 625; i++) { poisoned.covered[i] = 1; poisoned.land[i] = 1; poisoned.groundM[i] = 600; poisoned.crestM[i] = 750; }
    const tpEnd = locateLatticePoint(poisoned, baseOpen.turnpoints.at(-1)!.lat, baseOpen.turnpoints.at(-1)!.lon);
    const midCol = Math.round((12 + tpEnd.fx) / 2), midRow = Math.round((12 + tpEnd.fy) / 2);
    for (let f = 0; f < poisoned.frames.length; f++) poisoned.hazard[f * 625 + midRow * 25 + midCol] = 1;
    const pLoc = locateLatticePoint(poisoned, clearOrig.lat, clearOrig.lon);
    const allFrames = poisoned.frames.map((_, i) => i);
    const pSolved = solveXcGrid(clear, XC_POLAR_PRESETS['pg-sport']);
    const graph = buildCandidateGraph(clear, pSolved, clearOrig, pLoc, allFrames);
    const endIdx = graph.vertices.findIndex(v => distanceM(v.tp, baseOpen.turnpoints.at(-1)!) < 50);
    expect(endIdx).toBeGreaterThan(0);
    const pEval = createChainEvaluator(poisoned, XC_POLAR_PRESETS['pg-sport'], graph, pLoc.cell, 600, allFrames);
    expect(pEval.evalChain([0, endIdx], 0, 'open', 0)).toBeNull();

    // 3. Launch climb rate charges initial climb time and rejects zero-lift starts
    const zeroLift = makeSyntheticLattice({ windU: 0, windV: 0, climbMps: 1.9, ceilingM: 2600 });
    for (let f = 0; f < zeroLift.frames.length; f++) zeroLift.climbMps[f * 1024 + 16 * 32 + 16] = 0;
    const zeroEst = suggestXcRoutes(zeroLift, { lat: zeroLift.lats[16 * 32 + 16]!, lon: zeroLift.lons[16 * 32 + 16]! });
    expect(zeroEst.routes).toHaveLength(0);
    expect(zeroEst.summary.unflyableReason).toBe('no-lift');

    const weakLaunch = makeSyntheticLattice({ columns: 25, rows: 25, windU: 0, windV: 0, climbMps: 1.9, ceilingM: 2600 });
    for (let i = 0; i < 625; i++) { weakLaunch.covered[i] = 1; weakLaunch.land[i] = 1; weakLaunch.groundM[i] = 600; weakLaunch.crestM[i] = 750; }
    for (let f = 0; f < weakLaunch.frames.length; f++) weakLaunch.climbMps[f * 625 + 312] = 0.25;
    const fastChainEval = createChainEvaluator(clear, XC_POLAR_PRESETS['pg-sport'], graph, pLoc.cell, 600, allFrames);
    const slowChainEval = createChainEvaluator(weakLaunch, XC_POLAR_PRESETS['pg-sport'], graph, pLoc.cell, 600, allFrames);
    const fastRes = fastChainEval.evalChain([0, endIdx], 0, 'open', 0)!;
    const slowRes = slowChainEval.evalChain([0, endIdx], 0, 'open', 0)!;
    expect(fastRes).not.toBeNull();
    expect(slowRes).not.toBeNull();
    expect(slowRes.durationMinutes).toBeGreaterThan(fastRes.durationMinutes + 40);

    // 4. Fresh unmemoized replay matches every suggested route 1-to-1
    const windy = makeSyntheticLattice({ windU: 4.0, windV: -1.5, climbMps: 2.0, ceilingM: 2700 });
    const orig = { lat: windy.lats[16 * 32 + 16]!, lon: windy.lons[16 * 32 + 16]!, groundM: 600 };
    const wLoc = locateLatticePoint(windy, orig.lat, orig.lon);
    const wSolved = solveXcGrid(windy, XC_POLAR_PRESETS['pg-sport']);
    const windyEst = suggestXcRoutes(windy, orig);
    const wFrames = windy.frames.map((_, i) => i);
    const wGraph = buildCandidateGraph(windy, wSolved, orig, wLoc, wFrames);
    for (const r of [...windyEst.routes, ...windyEst.alternatives!]) {
      const vertices = [wGraph.vertices[0]!, ...r.turnpoints.slice(1, r.closed ? -1 : undefined).map(tp => wGraph.vertexAt(tp.lat, tp.lon)!)];
      const chain = [...vertices.keys(), ...(r.closed ? [0] : [])];
      const f0 = windy.frames.findIndex(f => f.id === r.startFrame);
      const freshEval = createChainEvaluator(windy, XC_POLAR_PRESETS['pg-sport'], { ...wGraph, vertices, ...linkVertices(vertices, 'auto') }, wLoc.cell, 600, wFrames);
      const replayed = freshEval.evalChain(chain, f0, r.mode, 0);
      expect(replayed).not.toBeNull();
      expect(replayed!.durationMinutes).toBe(r.durationMinutes);
      expect(replayed!.arrivalTime).toBe(r.arrivalTime);
      const distances = cumulativeM(r.turnpoints);
      const elapsed = flightMs(distances, distances.at(-1)!, r.averageSpeedKmh / 3.6,
        r.legSpeedsKmh!.map(kmh => kmh / 3.6), undefined, (r.launchDwellSeconds ?? 0) * 1000);
      expect(Math.abs(Date.parse(r.startTime) + elapsed - Date.parse(r.arrivalTime))).toBeLessThan(1);
    }

    // 5. Preferred start is a hard lower bound, and out-of-horizon dates report outOfHorizon
    const afternoonStorm = makeSyntheticLattice({ stormAfterFrame: 5, stormColStart: 0 });
    const lateEst = suggestXcRoutes(afternoonStorm, {
      lat: afternoonStorm.lats[16 * 32 + 16]!, lon: afternoonStorm.lons[16 * 32 + 16]!
    }, { preferredStartMs: afternoonStorm.frames[5]!.validMs });
    expect(lateEst.routes).toHaveLength(0);
    expect(selectSolarDayFrames(afternoonStorm.frames, 6.2, Date.UTC(2027, 0, 5, 12, 0, 0)).outOfHorizon).toBe(true);
  });

  it('inverts rotated-pole grids accurately, discovers 165+ km uniform O&R, applies World XContest multipliers, and obeys 500 km route cap (P0 #3, P1 #12-#15)', () => {
    // Rotated-pole HRDPS grid round-trip within metres
    const hrdpsGrid: RotatedLatLonGrid = {
      kind: 'rotated-latlon',
      width: 2540, height: 1290,
      earthRadiusM: 6_371_229,
      lon0: -43.524088, lat0: -20.043479,
      dx: 0.0225, dy: 0.0225,
      southPoleLatDeg: -31.758316, southPoleLonDeg: -92.402969,
      wrapLongitude: false
    };
    const frames: XcFrameMeta[] = [{ id: 'f001', validTime: '2026-07-15T18:00:00Z', validMs: Date.parse('2026-07-15T18:00:00Z') }];
    const geom = prepareGridGeometry(hrdpsGrid);
    const target = { lat: 35.6975, lon: -82.6694 };
    const gp = geom.geographicToGrid(target.lat, target.lon)!;
    const x0 = Math.floor(gp.x) - 10, y0 = Math.floor(gp.y) - 10, cols = 21, rows = 21, cells = cols * rows;
    const lats = new Float64Array(cells), lons = new Float64Array(cells);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const ll = geom.gridToGeographic(x0 + c, y0 + r)!;
      lats[r * cols + c] = ll.lat; lons[r * cols + c] = ll.lon;
    }
    const rotLat: XcLattice = {
      model: 'hrdps', buildId: 'rot-1', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM: 2500, dyM: 2500,
      rowInvDx: computeRowInvDx(cols, rows, lats, lons, 2500),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(600), crestM: new Float32Array(cells).fill(700),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(cells).fill(2500), climbMps: new Float32Array(cells).fill(2),
      windU: new Float32Array(cells), windV: new Float32Array(cells),
      hazard: new Uint8Array(cells), unavailable: new Uint8Array(cells), daylight: new Uint8Array(cells).fill(1),
      projectToLattice: (la, lo) => {
        const g = geom.geographicToGrid(la, lo);
        return g ? { fx: g.x - x0, fy: g.y - y0 } : null;
      }
    };
    const loc = locateLatticePoint(rotLat, target.lat, target.lon);
    const chosenCell = loc.cell;
    let bestM = Infinity;
    for (let i = 0; i < cells; i++) bestM = Math.min(bestM, distanceM(target, { lat: lats[i]!, lon: lons[i]! }));
    expect(distanceM(target, { lat: lats[chosenCell]!, lon: lons[chosenCell]! })).toBeCloseTo(bestM, 2);

    // Uniform 85x85 6 km calm Sport day finds >= 165 km O&R and World XContest 1.6 / 1.4 / 1.0 multipliers
    const bigCols = 85, bigRows = 85, bigCells = bigCols * bigRows;
    const bLats = new Float64Array(bigCells), bLons = new Float64Array(bigCells);
    for (let r = 0; r < bigRows; r++) for (let c = 0; c < bigCols; c++) {
      bLats[r * bigCols + c] = 45 + (r - 42) * (6000 / 111320);
      bLons[r * bigCols + c] = 6 + (c - 42) * (6000 / (111320 * Math.cos((45 * Math.PI) / 180)));
    }
    // Eight flying hours, then a night frame (#2323).
    const bigFrames: XcFrameMeta[] = Array.from({ length: 9 }, (_, i) => {
      const validMs = Date.UTC(2026, 6, 15, 10 + i, 0, 0);
      return { id: `h${10 + i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const uniformBig: XcLattice = {
      model: 'gfs', buildId: 'big-1', localSolarDate: '2026-07-15',
      columns: bigCols, rows: bigRows, dxM: 6000, dyM: 6000,
      rowInvDx: computeRowInvDx(bigCols, bigRows, bLats, bLons, 6000),
      wrapLongitude: false, frames: bigFrames, lats: bLats, lons: bLons,
      groundM: new Float32Array(bigCells).fill(600), crestM: new Float32Array(bigCells).fill(750),
      covered: new Uint8Array(bigCells).fill(1), land: new Uint8Array(bigCells).fill(1),
      ceilingM: new Float32Array(9 * bigCells).fill(2600), climbMps: new Float32Array(9 * bigCells).fill(1.9),
      windU: new Float32Array(9 * bigCells), windV: new Float32Array(9 * bigCells),
      hazard: new Uint8Array(9 * bigCells), unavailable: new Uint8Array(9 * bigCells),
      daylight: new Uint8Array(9 * bigCells).fill(1, 0, 8 * bigCells)
    };
    const bigCenter = 42 * bigCols + 42;
    const bigEst = suggestXcRoutes(uniformBig, { lat: bLats[bigCenter]!, lon: bLons[bigCenter]! });
    const oar = bigEst.routes.find(r => r.mode === 'oar')!;
    const fai = bigEst.routes.find(r => r.mode === 'fai')!;
    const flat = bigEst.routes.find(r => r.mode === 'flat')!;
    expect(oar.distanceKm).toBeGreaterThanOrEqual(165);
    expect(oar.robustLate30m).toBe(true);
    expect(fai.xcMultiplier).toBe(1.6);
    expect(flat.xcMultiplier).toBe(1.4);
    expect(oar.xcMultiplier).toBe(1.0);

    // Long 16-hour hang-glider day obeys 500 km polyline round-trip limit
    const longFrames: XcFrameMeta[] = Array.from({ length: 16 }, (_, i) => {
      const validMs = Date.UTC(2026, 6, 15, 5 + i, 0, 0);
      return { id: `l${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const longHg: XcLattice = {
      ...uniformBig,
      frames: longFrames,
      ceilingM: new Float32Array(16 * bigCells).fill(3800),
      climbMps: new Float32Array(16 * bigCells).fill(3.2),
      windU: new Float32Array(16 * bigCells).fill(3),
      windV: new Float32Array(16 * bigCells),
      hazard: new Uint8Array(16 * bigCells),
      unavailable: new Uint8Array(16 * bigCells),
      daylight: new Uint8Array(16 * bigCells).fill(1)
    };
    const hgEst = suggestXcRoutes(longHg, { lat: bLats[bigCenter]!, lon: bLons[bigCenter]! }, { polar: 'hang-glider' });
    expect(hgEst.routes.length).toBeGreaterThan(0);
    for (const r of hgEst.routes) {
      expect(decodeRoute(encodeRoute(r.turnpoints))).not.toBeNull();
      expect(r.legSpeedsKmh).toHaveLength(r.turnpoints.length - 1);
    }
  });

  it('checks the inward-shifted second leg after a slow outer climb shortens the triangle', () => {
    const columns = 25, rows = 19, cells = columns * rows, origin = 4 * columns + 12;
    const raw = makeSyntheticLattice({ columns, rows, windU: 0, windV: 0, climbMps: 2.4, ceilingM: 2800 });
    const grid = {
      ...raw, frames: raw.frames.slice(0, 3), dxM: 2000, dyM: 2000,
      metricBasis: { dFxEast: new Float32Array(cells).fill(1 / 2000), dFyNorth: new Float32Array(cells).fill(1 / 2000),
        dFyEast: new Float32Array(cells), dFxNorth: new Float32Array(cells) }
    };
    grid.daylight.fill(0, 2 * cells);
    for (let i = 0; i < 3 * cells; i++) {
      const x = i % columns - 12, y = Math.floor((i % cells) / columns) - 4;
      if (y >= 4) grid.climbMps[i] = 0.7;
      if (y < 0 || Math.abs(x) > y + 1) grid.hazard[i] = 1;
    }
    const distance = () => solveXcGrid(grid, XC_POLAR_PRESETS['pg-sport']).triangleM[origin]!;
    expect(distance()).toBeGreaterThan(32_000);
    for (let f = 0; f < 3; f++) for (const row of [4, 5]) grid.hazard[f * cells + origin + row * columns] = 1;
    expect(distance()).toBeLessThan(25_000);
  });

  it('traverses the projected route on long legs and rejects a cell off the grid chord', () => {
    const columns = 31, rows = 11, cells = columns * rows;
    const grid = makeSyntheticLattice({ columns, rows, lat0: 55, windU: 15, windV: 0, climbMps: 3 });
    const origin = 5 * columns + 3;
    const projectToLattice = (lat: number, lon: number) => ({
      fx: 15 + (lon - 10) * 12 / 3.5, fy: 5 + (lat - 55) / 0.04 + 2 * (1 - ((lon - 10) / 3.5) ** 2)
    });
    const vertices = [6.5, 13.5].map(lon => ({
      tp: { lat: 55, lon, groundM: 600 }, ...projectToLattice(55, lon), clipped: false, distM: 0, azDeg: 90, score: 0
    }));
    const length = distanceM(vertices[0]!.tp, vertices[1]!.tp);
    const graph = {
      vertices, pairDistM: Float64Array.of(0, length, length, 0),
      pairUx: Float32Array.of(0, 1, -1, 0), pairUy: new Float32Array(4)
    };
    const fly = () => createChainEvaluator({ ...grid, projectToLattice }, XC_POLAR_PRESETS['hang-glider'],
      graph, origin, 600, grid.frames.map((_, i) => i)).evalChain([0, 1], 0, 'open');
    expect(fly()).not.toBeNull();
    for (let f = 0; f < grid.frames.length; f++) grid.hazard[f * cells + 7 * columns + 15] = 1;
    expect(fly()).toBeNull();
  });

  it('Prevents downward-ceiling free altitude, knife-edge ridge bypasses, corner-pinch leaks, unverified triangle chords, goal ridge-tunneling, TOP_K pruning loss, and backward start drift', () => {
    // 1. Downward-sloping ceiling gradient (`2600, 2598, 2596...`) in weak 0.20 m/s lift + 9.0 m/s headwind cannot gain free altitude upwind
    const slope = makeSyntheticLattice({ columns: 25, rows: 25, windU: -9.0, windV: 0, climbMps: 0.20, ceilingM: 2600 });
    for (let i = 0; i < 625; i++) {
      slope.covered[i] = 1; slope.land[i] = 1; slope.groundM[i] = 600; slope.crestM[i] = 750;
    }
    const center12 = 12 * 25 + 12;
    for (let f = 0; f < slope.frames.length; f++) {
      slope.climbMps[f * 625 + center12] = 2.0; // fast climb at launch
      for (let r = 0; r < 25; r++) {
        for (let c = 13; c < 25; c++) {
          slope.ceilingM[f * 625 + r * 25 + c] = 2600 - (c - 12) * 2;
        }
      }
    }
    const slopeSolved = solveXcGrid(slope, XC_POLAR_PRESETS['pg-sport']);
    const eastCell = 12 * 25 + 18;
    const slopeGraph = {
      vertices: [
        { tp: { lat: slope.lats[center12]!, lon: slope.lons[center12]!, groundM: 600 }, fx: 12, fy: 12, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: { lat: slope.lats[eastCell]!, lon: slope.lons[eastCell]!, groundM: 600 }, fx: 18, fy: 12, clipped: false, distM: 25_800, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.from([0, 25_800, 25_800, 0]),
      pairUx: Float32Array.from([0, 1, -1, 0]),
      pairUy: Float32Array.from([0, 0, 0, 0])
    };
    const slopeEval = createChainEvaluator(slope, XC_POLAR_PRESETS['pg-sport'], slopeGraph, center12, 600, slope.frames.map((_, i) => i));
    expect(slopeEval.evalChain([0, 1], 0, 'open', 0)).toBeNull();
    void slopeSolved;

    // 2. Unbroken 3,200 m knife-edge ridge (`groundM = 800, crestM = 3200`) under 2,600 m ceiling blocks `solveXcGrid` completely
    const ridgeLat = makeSyntheticLattice({ columns: 10, rows: 5, windU: -6.6, windV: 0, climbMps: 2.0, ceilingM: 2600 });
    for (let i = 0; i < 50; i++) { ridgeLat.covered[i] = 1; ridgeLat.land[i] = 1; ridgeLat.groundM[i] = 600; ridgeLat.crestM[i] = 750; }
    for (let r = 0; r < 5; r++) {
      // Surround western basin (cols 0..3) with 3,200 m knife-edge ridge on col 4 and outer walls on borders
      const ridgeIdx = r * 10 + 4;
      ridgeLat.groundM[ridgeIdx] = 800;
      ridgeLat.crestM[ridgeIdx] = 3200;
      ridgeLat.crestM[r * 10 + 0] = 3200;
    }
    for (let c = 0; c <= 4; c++) {
      ridgeLat.crestM[0 * 10 + c] = 3200;
      ridgeLat.crestM[4 * 10 + c] = 3200;
    }
    const ridgeSolved = solveXcGrid(ridgeLat, XC_POLAR_PRESETS['pg-sport']);
    expect(ridgeSolved.dayPeakOpenM[2 * 10 + 4]!).toBe(0);
    // Enclosed western basin (cols 1..3, rows 1..3, ~12.9 km across) cannot leak 50+ km eastern plain reach across col 4
    expect(ridgeSolved.dayPeakOpenM[2 * 10 + 3]!).toBeLessThan(16_000);

    // 3. 2-cell clear island enclosed by `hazard = 1` walls has zero unverified `rawBonusM` overshoot beyond the 4.3 km neighbor
    const island2 = makeSyntheticLattice({ columns: 6, rows: 6, windU: 0, windV: 0, climbMps: 1.5, ceilingM: 2800 });
    for (let i = 0; i < 36; i++) { island2.covered[i] = 1; island2.land[i] = 1; island2.groundM[i] = 600; island2.crestM[i] = 650; }
    const cellA = 2 * 6 + 2, cellB = 2 * 6 + 3;
    for (let f = 0; f < island2.frames.length; f++) {
      for (let c = 0; c < 36; c++) {
        if (c !== cellA && c !== cellB) island2.hazard[f * 36 + c] = 1;
      }
    }
    const island2Solved = solveXcGrid(island2, XC_POLAR_PRESETS['pg-sport']);
    expect(island2Solved.dayPeakOpenM[cellA]!).toBeLessThan(6500);

    // 4. Unbroken 4-connected diagonal storm wall (`c + r = 25`) blocks 45° integer-to-integer rays in both evaluator and grid solver
    const diagWall = makeSyntheticLattice({ columns: 25, rows: 25, windU: 0, windV: 0, climbMps: 2.0, ceilingM: 2800 });
    for (let i = 0; i < 625; i++) { diagWall.covered[i] = 1; diagWall.land[i] = 1; diagWall.groundM[i] = 600; diagWall.crestM[i] = 700; }
    for (let c = 0; c < 25; c++) {
      const r = 25 - c;
      if (r >= 0 && r < 25) {
        for (let f = 0; f < diagWall.frames.length; f++) diagWall.hazard[f * 625 + r * 25 + c] = 1;
      }
    }
    const neCell = 18 * 25 + 18;
    const dDist = distanceM({ lat: diagWall.lats[center12]!, lon: diagWall.lons[center12]! }, { lat: diagWall.lats[neCell]!, lon: diagWall.lons[neCell]! });
    const diagGraph = {
      vertices: [
        { tp: { lat: diagWall.lats[center12]!, lon: diagWall.lons[center12]!, groundM: 600 }, fx: 12, fy: 12, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: { lat: diagWall.lats[neCell]!, lon: diagWall.lons[neCell]!, groundM: 600 }, fx: 18, fy: 18, clipped: false, distM: dDist, azDeg: 45, score: 1 }
      ],
      pairDistM: Float64Array.from([0, dDist, dDist, 0]),
      pairUx: Float32Array.from([0, Math.SQRT1_2, -Math.SQRT1_2, 0]),
      pairUy: Float32Array.from([0, Math.SQRT1_2, -Math.SQRT1_2, 0])
    };
    const diagEval = createChainEvaluator(diagWall, XC_POLAR_PRESETS['pg-sport'], diagGraph, center12, 600, diagWall.frames.map((_, i) => i));
    expect(diagEval.evalChain([0, 1], 0, 'open', 0)).toBeNull();

    // 5. Goal-substep ridge-tunneling: blue final glide at ~850 m MSL into mountain-ringed goal (`groundM = 500, crestM = 1800`) is rejected
    const ringGoal = makeSyntheticLattice({ columns: 25, rows: 25, windU: 0, windV: 0, climbMps: 1.8, ceilingM: 1250 });
    for (let i = 0; i < 625; i++) { ringGoal.covered[i] = 1; ringGoal.land[i] = 1; ringGoal.groundM[i] = 500; ringGoal.crestM[i] = 600; }
    const goalCell = 12 * 25 + 15;
    ringGoal.groundM[goalCell] = 500;
    ringGoal.crestM[goalCell] = 1800;
    for (let f = 0; f < ringGoal.frames.length; f++) {
      for (let c = 13; c <= 15; c++) ringGoal.climbMps[f * 625 + 12 * 25 + c] = 0;
    }
    const gDist = distanceM({ lat: ringGoal.lats[center12]!, lon: ringGoal.lons[center12]! }, { lat: ringGoal.lats[goalCell]!, lon: ringGoal.lons[goalCell]! });
    const ringGraph = {
      vertices: [
        { tp: { lat: ringGoal.lats[center12]!, lon: ringGoal.lons[center12]!, groundM: 500 }, fx: 12, fy: 12, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: { lat: ringGoal.lats[goalCell]!, lon: ringGoal.lons[goalCell]!, groundM: 500 }, fx: 15, fy: 12, clipped: false, distM: gDist, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.from([0, gDist, gDist, 0]),
      pairUx: Float32Array.from([0, 1, -1, 0]),
      pairUy: Float32Array.from([0, 0, 0, 0])
    };
    const ringEval = createChainEvaluator(ringGoal, XC_POLAR_PRESETS['pg-sport'], ringGraph, center12, 500, ringGoal.frames.map((_, i) => i));
    expect(ringEval.evalChain([0, 1], 0, 'open', 0)).toBeNull();

    // 6. Closed-triangle solver checks ALL occupied frames (`f = 0, 1` hazard ring around origin blocks 8h triangle at `f = 0`)
    const frameGapTri = makeSyntheticLattice({ columns: 15, rows: 15, windU: 0, windV: 0, climbMps: 2.0, ceilingM: 2800 });
    for (let i = 0; i < 225; i++) { frameGapTri.covered[i] = 1; frameGapTri.land[i] = 1; frameGapTri.groundM[i] = 600; frameGapTri.crestM[i] = 700; }
    const triOrigin = 7 * 15 + 7;
    for (const f of [0, 1]) {
      for (let c = 0; c < 225; c++) {
        if (c !== triOrigin) frameGapTri.hazard[f * 225 + c] = 1;
      }
    }
    const gapSolved = solveXcGrid(frameGapTri, XC_POLAR_PRESETS['pg-sport']);
    expect(gapSolved.triangleM[0 * 225 + triOrigin]!).toBe(0);

    // 6b. Closed-triangle solver verifies interior Leg-2 chord at actual candidate radius (blocked NE corridor cuts 0°->60° chord)
    const bayTri = makeSyntheticLattice({ columns: 32, rows: 32, windU: 0, windV: 0, climbMps: 2.0, ceilingM: 2800 });
    const bayCells = 32 * 32, bayOrig = 16 * 32 + 16;
    for (let i = 0; i < bayCells; i++) { bayTri.covered[i] = 1; bayTri.land[i] = 1; bayTri.groundM[i] = 600; bayTri.crestM[i] = 700; }
    // Restrict daylight/lift to 3 frames so candidate triangle radius is ~25 km while 100 km rays exist at 0° and 60°,
    // and block every non-NE direction plus the 45° NE interior chord cells `(18..21, 18..21)`
    for (let f = 3; f < bayTri.frames.length; f++) bayTri.daylight.fill(0, f * bayCells, (f + 1) * bayCells);
    for (let r = 0; r < 32; r++) {
      for (let c = 0; c < 32; c++) {
        const dr = r - 16, dc = c - 16;
        const outsideNeSector = dr < 0 || dc < 0;
        const interiorBay = dr >= 2 && dr <= 6 && dc >= 2 && dc <= 6 && Math.abs(dr - dc) <= 1;
        if ((outsideNeSector && (dr !== 0 || dc !== 0)) || interiorBay) {
          for (let f = 0; f < 3; f++) bayTri.hazard[f * bayCells + r * 32 + c] = 1;
        }
      }
    }
    const baySolved = solveXcGrid(bayTri, XC_POLAR_PRESETS['pg-sport']);
    // Only a triangle small enough to pass south-west of the blocked chord cells fits.
    expect(baySolved.triangleM[bayOrig]!).toBeGreaterThan(20_000);
    expect(baySolved.triangleM[bayOrig]!).toBeLessThan(36_000);

    // 6c. Delay-robust runner-up beats slightly longer late-arriving triangles without TOP_K truncation loss
    const stormLate = makeSyntheticLattice({ columns: 48, rows: 48, windU: 0, windV: 0, climbMps: 1.9, ceilingM: 2800 });
    for (let i = 0; i < 48 * 48; i++) { stormLate.covered[i] = 1; stormLate.land[i] = 1; stormLate.groundM[i] = 600; stormLate.crestM[i] = 700; }
    // Frame 7 (17:00) becomes hazardous everywhere, so any triangle finishing >= 16:30 fails the +30m delay test
    stormLate.hazard.fill(1, 7 * 48 * 48, 8 * 48 * 48);
    const stormLateOrig = { lat: stormLate.lats[24 * 48 + 24]!, lon: stormLate.lons[24 * 48 + 24]!, groundM: 600 };
    const lateRobustEst = suggestXcRoutes(stormLate, stormLateOrig, { mode: 'fai' });
    expect(lateRobustEst.routes[0]?.robustLate30m).toBe(true);

    // 7. Strict `preferredStartMs` lower bound: past last frame returns `no-daylight`, and +10 min mid-hour never jumps backward
    const base8 = makeSyntheticLattice({ windU: 1.0, windV: 0, climbMps: 2.0, ceilingM: 2800 });
    const postHorizon = suggestXcRoutes(base8, { lat: 45.8, lon: 6.2 }, {
      preferredStartMs: base8.frames.at(-1)!.validMs + 1_500_000
    });
    expect(postHorizon.routes).toHaveLength(0);
    expect(postHorizon.summary.unflyableReason).toBe('no-daylight');

    const midHourAsk = base8.frames[2]!.validMs + 600_000;
    const midHourEst = suggestXcRoutes(base8, { lat: 45.8, lon: 6.2 }, { preferredStartMs: midHourAsk });
    expect(midHourEst.routes.length).toBeGreaterThan(0);
    for (const r of midHourEst.routes) {
      expect(Date.parse(r.startTime)).toBeGreaterThanOrEqual(midHourAsk);
    }

    // 8. Wrapped longitude (`lon: 185.2`) normalizes cleanly into `[-180, 180]` on direct callers
    const globalWrap = makeSyntheticLattice({ columns: 36, rows: 16, lat0: -20, lon0: 180, windU: 0, windV: 0, wrapLongitude: true });
    const wrapEst = suggestXcRoutes(globalWrap, { lat: -20, lon: 185.2 });
    expect(() => routeEstimateResponseSchema.parse(wrapEst)).not.toThrow();
  });

  it('Enforces Forecaster lattice invariants: LCL/CAPE missingness, co-occurring hazard+unavailable priority, CLOUD_TIER enum max-pooling, perimeter mask, and odd-grid boundary basis', async () => {
    const nativeGrid = { kind: 'regular-latlon' as const, width: 9, height: 9, earthRadiusM: 6_371_229, lon0: 6.0, lat0: 45.5, dx: 0.03, dy: 0.03, wrapLongitude: false };
    const fineGrid = { ...nativeGrid, width: 17, height: 17, dx: 0.015, dy: 0.015 };
    const frames: XcFrameMeta[] = [{ id: 'f001', validTime: '2026-07-15T12:00:00.000Z', validMs: Date.parse('2026-07-15T12:00:00.000Z') }];

    const buildTestLattice = async (cfg: {
      crestOrder?: 'serial' | 'reversed';
      omitLcl?: boolean;
      expectCape?: boolean;
      includeCape?: boolean;
      capeUnavailable?: boolean;
      mixedGustHazardAndUnavailable?: boolean;
      mixedLowHillsAndUnavailable?: boolean;
      mixedLowHillsAndMissingGust?: boolean;
      cloudMaybePlusCumulus?: boolean;
      outsidePerimeterCenter?: boolean;
      starHazardMissing?: boolean;
      subCellCrestReliefBins?: number;
      activeStorm?: boolean;
      windU?: number;
      gustMps?: number;
      nightFrame?: boolean;
    }) => {
      const testFrames: XcFrameMeta[] = cfg.nightFrame
        ? [{ id: 'f001', validTime: '2026-07-15T01:00:00.000Z', validMs: Date.parse('2026-07-15T01:00:00.000Z') }]
        : frames;
      const baseFields: Array<[string, number]> = [
        ['overview-terrain-m', 600],
        ['thermal-velocity', 2.4],
        ...(cfg.omitLcl ? [] : [['surface-lcl-msl', 2800] as [string, number]]),
        ['star-rating', 4.0],
        ['precip-rate', 0],
        ['wind-gust-10m', cfg.gustMps ?? 6],
        ...(cfg.includeCape ? [['cape-jkg', 400] as [string, number]] : [])
      ];
      const fields = baseFields.map(([layer, val]) => {
        const enc = FIELD_ENCODINGS[layer as keyof typeof FIELD_ENCODINGS] ?? OVERVIEW_TERRAIN_ENCODING;
        return { layer, scale: enc.scale, offset: enc.offset, value: val, levels: [{ stride: 1 }], shards: [] };
      });
      let secondReady!: () => void;
      const second = new Promise<void>(resolve => { secondReady = resolve; });
      const provider = {
        async readFrame(frame: string) {
          return { version: 6, frame, levels: 1, tileSize: 16, fineTileSize: 64, wind: [], fine: [], lift: [{ stride: 2, shards: [] }], overview: [{ stride: 2, shards: [] }], fields } as never;
        },
        async readSpans(fr: { frame: string }, kind: string, _sh: unknown, chunkBytes: number, spans: readonly { start: number; count: number }[]) {
          const map = new Map<number, Uint8Array>();
          for (const { start, count } of spans) {
            for (let id = start; id < start + count; id++) {
              if (kind === 'lift-2') {
                if (cfg.crestOrder === 'reversed' && fr.frame === 'f001') await second;
                const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
                for (let i = 0; i < 1024; i++) {
                  const ly = (i / 32) | 0, lx = i % 32;
                  const isOut = cfg.outsidePerimeterCenter && lx >= 1 && ly >= 1;
                  dv.setUint16(i * 6, encodeLift(isOut ? 0 : 2600), true);
                  dv.setUint16(i * 6 + 2, encodeLift(isOut ? 0 : fr.frame === 'f002' ? 1400 : 2000), true);
                  dv.setUint8(i * 6 + 4, isOut ? STATUS_OUTSIDE : STATUS_VALID);
                  dv.setUint8(i * 6 + 5, isOut ? STATUS_OUTSIDE : STATUS_VALID);
                }
                map.set(id, toBytePlanes(raw, 6));
              } else if (kind === 'overview-2') {
                map.set(id, encodeOverviewMode(new Float32Array(1024).fill(cfg.windU ?? 2), new Float32Array(1024), new Uint8Array(1024).fill(STATUS_VALID)));
              } else {
                const fd = fields.find(f => `field-${f.layer}` === kind)!;
                const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
                for (let i = 0; i < 4096; i++) {
                  let val = fd.value;
                  let fl = STATUS_VALID;
                  if (cfg.crestOrder && fd.layer === 'surface-lcl-msl') { val = 1400; fl |= CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                  if (cfg.capeUnavailable && fd.layer === 'cape-jkg') fl = STATUS_UNAVAILABLE;
                  if (cfg.mixedGustHazardAndUnavailable && fd.layer === 'wind-gust-10m') {
                    if (i % 2 === 0) { val = 20; fl = STATUS_VALID; } // 72 km/h hazard
                    else { val = 0; fl = STATUS_UNAVAILABLE; }
                  }
                  if (cfg.mixedLowHillsAndUnavailable) {
                    if (fd.layer === 'surface-lcl-msl') { val = 850; fl = STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                    if (fd.layer === 'thermal-velocity') fl = STATUS_UNAVAILABLE;
                  }
                  if (cfg.mixedLowHillsAndMissingGust) {
                    if (fd.layer === 'surface-lcl-msl') { val = 850; fl = STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                    if (fd.layer === 'wind-gust-10m') fl = STATUS_UNAVAILABLE;
                  }
                  if (cfg.activeStorm && fd.layer === 'precip-rate') {
                    val = 5;
                    fl = STATUS_VALID | (1 << PRECIP_STORM_SHIFT);
                  }
                  if (cfg.cloudMaybePlusCumulus && fd.layer === 'surface-lcl-msl') {
                    const tier = i % 2 === 0 ? CLOUD_MAYBE : CLOUD_CUMULUS;
                    fl = STATUS_VALID | (tier << CLOUD_TIER_SHIFT);
                  }
                  if (cfg.starHazardMissing && fd.layer === 'star-rating') {
                    fl = STATUS_VALID | (1 << 6);
                  }
                  if (cfg.subCellCrestReliefBins && fd.layer === 'overview-terrain-m') {
                    fl = STATUS_VALID | (cfg.subCellCrestReliefBins << 2);
                  }
                  dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
                  dv.setUint8(i * 3 + 2, fl);
                }
                map.set(id, toBytePlanes(raw, 3));
              }
            }
          }
          if (fr.frame === 'f002' && kind === 'field-wind-gust-10m') secondReady();
          return map;
        }
      };
      return buildMapDataXcLattice({
        model: 'test', buildId: 'b1', localSolarDate: '2026-07-15',
        nativeGrid, fineGrid, provider, expectCape: cfg.expectCape,
        frames: cfg.crestOrder ? [...testFrames, { id: 'f002', validTime: '2026-07-15T13:00:00.000Z', validMs: testFrames[0]!.validMs + 3_600_000 }] : testFrames,
        frameConcurrency: cfg.crestOrder === 'serial' ? 1 : 2
      });
    };

    // The later frame reveals a taller crest. Its I/O finishing first must not change earlier clearance.
    const serial = await buildTestLattice({ crestOrder: 'serial' });
    expect(serial.hazard[0]).toBe(0);
    expect(serial.hazard[serial.columns * serial.rows]).toBe(1);
    const data = (lattice: XcLattice) => ({ ...lattice, projectToLattice: lattice.projectToLattice?.(45.5, 6) });
    expect(data(await buildTestLattice({ crestOrder: 'reversed' }))).toEqual(data(serial));

    // R1#1: Missing `surface-lcl-msl` marks cells `unavailable` instead of dry flyable air
    const noLcl = await buildTestLattice({ omitLcl: true });
    expect(noLcl.unavailable[0]).toBe(1);
    expect(noLcl.climbMps[0]).toBe(0);

    // R1#4: Missing/unavailable `cape-jkg` when model expects CAPE marks cells `unavailable`
    const noCape = await buildTestLattice({ expectCape: true, includeCape: false });
    expect(noCape.unavailable[0]).toBe(1);
    const badCape = await buildTestLattice({ expectCape: true, includeCape: true, capeUnavailable: true });
    expect(badCape.unavailable[0]).toBe(1);

    // R1#2 / #1588: Known gust hazard (72 km/h) + sibling `STATUS_UNAVAILABLE` texel in footprint preserves BOTH `hazard = 1` and `unavailable = 1`,
    // keeps `severeHazard = 1`, and never relaxes into `windOnlyHazard` because both severe wind and missing sibling inputs are hard hazards.
    const mixedGust = await buildTestLattice({ mixedGustHazardAndUnavailable: true });
    expect(mixedGust.hazard[0]).toBe(1);
    expect(mixedGust.windOnlyHazard?.[0]).toBe(0);
    expect(mixedGust.severeHazard?.[0]).toBe(1);
    expect(mixedGust.severeUnavailable?.[0]).toBe(0);
    expect(mixedGust.unavailable[0]).toBe(1);

    // R1#2 / #1588: Known `CLOUD_HILLS` ridge obscuration (`lcl = 850 m` over `600 m` crest) preserves both `hazard = 1` and `unavailable = 1`
    // alongside unavailable sibling inputs, while omitting `severeHazard` so overcast hills do not hatch red; when gust is missing alongside `CLOUD_HILLS`, `severeUnavailable = 1`.
    const mixedHills = await buildTestLattice({ mixedLowHillsAndUnavailable: true });
    expect(mixedHills.hazard[0]).toBe(1);
    expect(mixedHills.windOnlyHazard?.[0]).toBe(0);
    expect(mixedHills.severeHazard?.[0]).toBe(0);
    expect(mixedHills.unavailable[0]).toBe(1);
    const hillsMissingGust = await buildTestLattice({ mixedLowHillsAndMissingGust: true });
    expect(hillsMissingGust.hazard[0]).toBe(1);
    expect(hillsMissingGust.severeHazard?.[0]).toBe(0);
    expect(hillsMissingGust.severeUnavailable?.[0]).toBe(1);
    expect(hillsMissingGust.unavailable[0]).toBe(1);

    // Severe XC hazard classification: storm (with 5 mm/h rain) = ROUTE|STORM, aloft gale (> 75 km/h) = ROUTE, 65 km/h aloft = windOnlyHazard (HG-flyable), sub-severe 55 km/h gust = 0, night = 0
    const stormLat = await buildTestLattice({ activeStorm: true });
    expect(stormLat.severeHazard?.[0]).toBe(XC_SEVERE_ROUTE | XC_SEVERE_STORM);
    const extremeWindLat = await buildTestLattice({ windU: 22 });
    expect(extremeWindLat.severeHazard?.[0]).toBe(XC_SEVERE_ROUTE);
    expect(extremeWindLat.windOnlyHazard?.[0]).toBe(0);
    const hgOnlyWindLat = await buildTestLattice({ windU: 18 });
    expect(hgOnlyWindLat.hazard[0]).toBe(1);
    expect(hgOnlyWindLat.windOnlyHazard?.[0]).toBe(1);
    expect(hgOnlyWindLat.severeHazard?.[0]).toBe(0);
    const subSevereGustLat = await buildTestLattice({ gustMps: 15.2 });
    expect(subSevereGustLat.hazard[0]).toBe(1);
    expect(subSevereGustLat.severeHazard?.[0]).toBe(0);
    const nightStormLat = await buildTestLattice({ activeStorm: true, gustMps: 20, nightFrame: true });
    expect(nightStormLat.daylight[0]).toBe(0);
    expect(nightStormLat.severeHazard?.[0]).toBe(0);

    // R1#7: `CLOUD_MAYBE` (1) + `CLOUD_CUMULUS` (2) max-pools to `CLOUD_CUMULUS` without fabricating `CLOUD_SPREADS` (-38% OD penalty)
    const normalCtrl = await buildTestLattice({});
    const maybePlusCu = await buildTestLattice({ cloudMaybePlusCumulus: true });
    expect(maybePlusCu.climbMps[0]!).toBeGreaterThan(normalCtrl.climbMps[0]! * 0.85);

    // R1#9: Coarse border cell with `STATUS_OUTSIDE` center and non-hazardous covered fringe does NOT emit `unavailable = 1`
    const perim = await buildTestLattice({ outsidePerimeterCenter: true });
    expect(perim.unavailable[0]).toBe(0);

    // R1#8: Odd-sized grid (`9x9` at `xcStride = 2` -> `5` coarse cols with `colNx[3]=7, colNx[4]=8`) has uniform metricBasis at boundary
    const basis = getLatticeMetricBasis(normalCtrl);
    expect(basis.dFxEast[4]!).toBeCloseTo(basis.dFxEast[2]!, 3);

    // R1#11: `selectSolarDayFrames` across 03:00 UTC rollover edge does not return `{ frames: [], outOfHorizon: false }`
    const edgeFrames: XcFrameMeta[] = [
      { id: 'f03', validTime: '2026-07-15T03:00:00.000Z', validMs: Date.parse('2026-07-15T03:00:00.000Z') },
      { id: 'f04', validTime: '2026-07-15T04:00:00.000Z', validMs: Date.parse('2026-07-15T04:00:00.000Z') }
    ];
    const edgeSel = selectSolarDayFrames(edgeFrames, 0, Date.parse('2026-07-15T02:45:00.000Z'));
    expect(edgeSel.outOfHorizon).toBe(false);
    expect(edgeSel.frames.length).toBe(2);

    // Second review P0 #6: `STAR_HAZARD_MISSING` (`1 << 6`) on a valid numeric `star-rating` marks cells `unavailable`
    const missingHazardCheck = await buildTestLattice({ starHazardMissing: true });
    expect(missingHazardCheck.unavailable[0]).toBe(1);
    expect(missingHazardCheck.climbMps[0]).toBe(0);

    // Second review P0 #3: `OVERVIEW_TERRAIN_CREST_SHIFT` preserves sub-cell fine-terrain ridge crest (`600 + 46 * 64 = 3544 m >= 3500 m`)
    const subCellRidge = await buildTestLattice({ subCellCrestReliefBins: 46 });
    expect(subCellRidge.groundM[0]).toBe(600);
    expect(subCellRidge.crestM[0]).toBeGreaterThanOrEqual(3500);

    // Second review P0 #4a: `xcStride = 2` pooled midpoint `(c * 2 + 0.5)` places `nx = 3.3` in `c = 1` (`[2, 3]`) and `nx = 3.7` in `c = 2` (`[4, 5]`, boundary at `3.5`)
    const ptAt33 = { lat: nativeGrid.lat0 + 4 * nativeGrid.dy, lon: nativeGrid.lon0 + 3.3 * nativeGrid.dx };
    expect(locateLatticePoint(normalCtrl, ptAt33.lat, ptAt33.lon).cell % normalCtrl.columns).toBe(1);
    const ptAt37 = { lat: nativeGrid.lat0 + 4 * nativeGrid.dy, lon: nativeGrid.lon0 + 3.7 * nativeGrid.dx };
    expect(locateLatticePoint(normalCtrl, ptAt37.lat, ptAt37.lon).cell % normalCtrl.columns).toBe(2);

    // Second review P0 #2, #5, #7:
    // - 24 km dead-air gaps (`spacing = 5` at 6 km) cannot be crossed by `solveXcGrid` beyond unassisted glide range
    // - Trailing-interval rain on `f1` (`(t0, t1]`) blocks `f0` departures in both `solveXcGrid` and `suggestXcRoutes`
    // - Weak launch climb (`0.5 m/s` over `2,000 m`) emits `launchDwellSeconds` separately from pure cruise `legSpeedsKmh[0]`
    const gapN = 45, gapMid = 22, gapCells = gapN * gapN, gapF = 6;
    const gapFrames: XcFrameMeta[] = Array.from({ length: gapF }, (_, i) => {
      const validMs = Date.UTC(2026, 6, 20, 10 + i);
      return { id: `g${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const gapLats = Float64Array.from({ length: gapCells }, (_, i) => 45 + (Math.floor(i / gapN) - gapMid) * (6000 / 111_195));
    const gapLons = Float64Array.from({ length: gapCells }, (_, i) => 6 + ((i % gapN) - gapMid) * (6000 / (111_195 * Math.cos(Math.PI / 4))));
    const gapLattice: XcLattice = {
      model: 'synthetic', buildId: 'gap', localSolarDate: '2026-07-20',
      columns: gapN, rows: gapN, dxM: 6000, dyM: 6000,
      rowInvDx: computeRowInvDx(gapN, gapN, gapLats, gapLons, 6000),
      wrapLongitude: false, frames: gapFrames, lats: gapLats, lons: gapLons,
      groundM: new Float32Array(gapCells).fill(600), crestM: new Float32Array(gapCells).fill(600),
      covered: new Uint8Array(gapCells).fill(1), land: new Uint8Array(gapCells).fill(1),
      climbMps: new Float32Array(gapF * gapCells), ceilingM: new Float32Array(gapF * gapCells).fill(NaN),
      windU: new Float32Array(gapF * gapCells), windV: new Float32Array(gapF * gapCells),
      hazard: new Uint8Array(gapF * gapCells), unavailable: new Uint8Array(gapF * gapCells),
      daylight: new Uint8Array(gapF * gapCells).fill(1)
    };
    for (let f = 0; f < gapF; f++) {
      for (let c = 0; c < gapCells; c++) {
        if (Math.floor(c / gapN) === gapMid && ((c % gapN) - gapMid) % 5 === 0) {
          gapLattice.climbMps[f * gapCells + c] = 2.8;
          gapLattice.ceilingM[f * gapCells + c] = 2200;
        }
      }
    }
    const midCell = gapMid * gapN + gapMid;
    const gapSolved = solveXcGrid(gapLattice, XC_POLAR_PRESETS['pg-sport']);
    expect(gapSolved.openM[midCell]! / 1000).toBeLessThan(18);
    expect(suggestXcRoutes(gapLattice, { lat: 45, lon: 6, groundM: 600 }).routes).toHaveLength(0);

    const rainLattice = makeSyntheticLattice({ windU: 0, windV: 0, climbMps: 2.2 });
    const rainOrigin = locateLatticePoint(rainLattice, 45.8, 6.2).cell;
    // Frame 1 (`11:00`) carries trailing `(10:00, 11:00]` rain at launch
    rainLattice.hazard[1 * rainLattice.columns * rainLattice.rows + rainOrigin] = 1;
    const rainSolved = solveXcGrid(rainLattice, XC_POLAR_PRESETS['pg-sport']);
    expect(rainSolved.openM[rainOrigin]).toBe(0);
    const rainRoutes = suggestXcRoutes(rainLattice, { lat: 45.8, lon: 6.2, groundM: 600 }).routes;
    expect(rainRoutes.length).toBeGreaterThan(0);
    for (const r of rainRoutes) {
      expect(Date.parse(r.startTime)).toBeGreaterThanOrEqual(rainLattice.frames[2]!.validMs);
    }

    // Weak climb-out at launch reports explicit `launchDwellSeconds` (~4,000 s) and pure cruise `legSpeedsKmh[0]` (> 24 km/h)
    const weakLaunch = makeSyntheticLattice({ windU: 0, windV: 0, climbMps: 2.4 });
    for (let f = 0; f < weakLaunch.frames.length; f++) {
      weakLaunch.climbMps[f * weakLaunch.columns * weakLaunch.rows + rainOrigin] = 0.5;
    }
    const weakOpen = suggestXcRoutes(weakLaunch, { lat: 45.8, lon: 6.2, groundM: 600 }, { mode: 'open' }).routes[0]!;
    expect(weakOpen.launchDwellSeconds).toBeGreaterThanOrEqual(3900);
    expect(weakOpen.legSpeedsKmh![0]!).toBeGreaterThan(24);
    void STATUS_NO_LIFT;
  });

  it('permits launch and cruise through model wind-only hazards while still vetoing convective hazards', () => {
    const windy = makeSyntheticLattice({ windU: 4.5, windV: 1.5, climbMps: 2.3, ceilingM: 2600 });
    const cells = windy.columns * windy.rows, F = windy.frames.length;
    const wh = new Uint8Array(F * cells);
    // Mark every cell-hour as a persnickety model strong-wind/gust hazard (`hazard = 1, windOnlyHazard = 1`)
    windy.hazard.fill(1);
    wh.fill(1);
    const windyLattice: XcLattice = { ...windy, windOnlyHazard: wh };

    const relaxed = suggestXcRoutes(windyLattice, { lat: 45.8, lon: 6.2, groundM: 600 });
    expect(relaxed.summary.unflyableReason).toBeNull();
    expect(relaxed.routes.length).toBeGreaterThan(0);

    // Convective storm hazard (`hazard = 1, windOnlyHazard = 0`) at launch still blocks strictly with `'hazard'`
    const stormWh = wh.slice();
    const oCell = locateLatticePoint(windyLattice, 45.8, 6.2).cell;
    for (let f = 0; f < F; f++) stormWh[f * cells + oCell] = 0;
    const blocked = suggestXcRoutes({ ...windyLattice, windOnlyHazard: stormWh }, { lat: 45.8, lon: 6.2, groundM: 600 });
    expect(blocked.routes).toHaveLength(0);
    expect(blocked.summary.unflyableReason).toBe('hazard');
  });

  describe('OpenAIP ceilings', () => {

    // Real Queenstown / Coronet Peak OpenAIP airspace stack (spanning the 168.75°E z7 tile seam 123/81 <-> 124/81)
    const zones: BoxZone[] = [
      { k: 'ctl', c: 'C', n: 'NZA756, QUEENSTOWN, CTR', f: '0 ft GND', t: '7500 ft MSL', s: -45.10, nLat: -44.91, w: 168.64, e: 168.86 },
      { k: 'notice', c: 'G', n: 'NZG755, CORONET PEAK', f: '0 ft GND', t: '5500 ft MSL', s: -44.95, nLat: -44.90, w: 168.70, e: 168.77 },
      { k: 'ctl', c: 'D', n: 'NZA731, QUEENSTOWN, CTA', f: '9500 ft MSL', t: '135 FL STD', s: -45.30, nLat: -44.60, w: 168.30, e: 169.30 },
      { k: 'ctl', c: 'B', n: 'NZC999, OTAGO CFZ', f: '0 ft GND', t: '9500 ft MSL', s: -45.30, nLat: -44.60, w: 168.30, e: 169.30 },
      { k: 'ctl', c: 'A', n: 'NZB999, WANAKA MBZ', f: '0 ft GND', t: '6500 ft MSL', s: -45.30, nLat: -44.60, w: 168.30, e: 169.30 }
    ];

    const ctr = zones[0]!, gliding = zones[1]!;
    const decoded = (stack: BoxZone[], omitExtent = false) =>
      new Map([[123 * 128 + 81, decodeAirspaceMvtTile(encodeMvtTile(123, 81, stack, omitExtent))]]);
    const index = (stack: BoxZone[], omitExtent = false) => createXcAirspaceIndex(decoded(stack, omitExtent));
    const peak = (stack: BoxZone[], omitExtent = false) => index(stack, omitExtent).maxAltitudeM(-44.9289, 168.735, 1130);

    it('keeps the short sampling step when all limits are controlled and included', () => {
      const tiles = decoded([ctr]);
      const included = createXcAirspaceIndex(tiles, 'include');
      expect(included.empty).toBe(false);
      expect(included.maxAltitudeM(-44.9289, 168.735, 1130)).toBe(Infinity);
      expect(included.traceLeg(-44.9289, 168.735, -45.02, 168.74).maxAltitudeM(0, 1, 1130)).toBe(Infinity);
      expect(createXcAirspaceIndex(tiles).maxAltitudeM(-44.9289, 168.735, 1130)).toBe(-Infinity);

      tiles.set(124 * 128 + 81, decodeAirspaceMvtTile(encodeMvtTile(124, 81, [{ ...ctr, k: 'nogo' }])));
      const mixed = createXcAirspaceIndex(tiles, 'include');
      expect(mixed.traceLeg(-44.9289, 168.735, -44.9289, 168.76).maxAltitudeM(0, 1, 1130)).toBe(-Infinity);
    });

    it('gives each step of a traced leg the limits found at points along it', () => {
      const stack: BoxZone[] = [
        ...zones,
        { k: 'nogo', c: 'P', n: 'P1', f: '0 ft GND', t: '4000 ft MSL', s: -45.24, nLat: -45.16, w: 168.4, e: 168.62 },
        { k: 'danger', c: 'D', n: 'D1', f: '0 ft GND', t: '6000 ft MSL', s: -44.88, nLat: -44.7, w: 168.5, e: 168.95 }
      ];
      const air = createXcAirspaceIndex(new Map([123, 124].map(x => [x * 128 + 81, decodeAirspaceMvtTile(encodeMvtTile(x, 81, stack))])));
      let seed = 1, equal = 0, steps = 0;
      const random = (lo: number, hi: number) => { seed = (seed * 48271) % 2147483647; return lo + (hi - lo) * seed / 2147483647; };
      const seen = new Set<string>();
      for (let i = 0; i < 60; i++) {
        const la0 = random(-45.4, -44.5), lo0 = random(168.2, 169.4), dLa = random(-45.4, -44.5) - la0, dLo = random(168.2, 169.4) - lo0;
        const leg = air.traceLeg(la0, lo0, la0 + dLa, lo0 + dLo), n = 40, samples = 24, ahead: [number, boolean][] = [];
        for (let k = 0; k < n; k++) {
          let cap = Infinity, danger = false;
          for (let j = 0; j <= samples; j++) {
            const t = (k + j / samples) / n;
            cap = Math.min(cap, air.maxAltitudeM(la0 + dLa * t, lo0 + dLo * t, 400));
            danger ||= air.touchesDanger!(la0 + dLa * t, lo0 + dLo * t, 400, 900, 1200);
          }
          const got = leg.maxAltitudeM(k / n, (k + 1) / n, 400), hit = leg.touchesDanger(k / n, (k + 1) / n, 400, 900, 1200);
          // Points can only miss a corner that the leg cuts.
          expect(got).toBeLessThanOrEqual(cap);
          expect(hit || !danger).toBe(true);
          seen.add(`${got === -Infinity ? 'blocked' : Math.round(got)}`).add(`danger ${hit}`);
          steps++;
          if (got === cap && hit === danger) equal++;
          ahead.push([got, hit]);
          // Up to the first edge every part of the step is the same.
          const edge = leg.edgeIn(k / n, (k + 1) / n);
          const part = (j: number) => [leg.maxAltitudeM((k + j / 8) / n, (k + (j + 1) / 8) / n, 400), leg.touchesDanger((k + j / 8) / n, (k + (j + 1) / 8) / n, 400, 900, 1200)];
          for (let j = 1; j < 8 && (k + (j + 1) / 8) / n < edge; j++) expect(part(j)).toEqual(part(0));
        }
        // Tracing follows the flight. Read from the end back, a leg is the same.
        const back = air.traceLeg(la0, lo0, la0 + dLa, lo0 + dLo);
        for (let k = n - 1; k >= 0; k--) expect([back.maxAltitudeM(k / n, (k + 1) / n, 400), back.touchesDanger(k / n, (k + 1) / n, 400, 900, 1200)]).toEqual(ahead[k]);
      }
      expect(equal / steps).toBeGreaterThan(0.99);
      expect(seen).toEqual(new Set(['Infinity', 'blocked', '1646', '2866', 'danger true', 'danger false']));
    });

    it('suggests the same routes when it repeats the steps at the top of the lift as when it flies each one', () => {
      const air = createXcAirspaceIndex(new Map([123, 124].map(x => [x * 128 + 81, decodeAirspaceMvtTile(encodeMvtTile(x, 81, [
        { ...zones[2]!, f: '7000 ft MSL' },
        { k: 'nogo', c: 'P', n: 'P1', f: '0 ft GND', t: '4000 ft MSL', s: -45.24, nLat: -45.16, w: 168.4, e: 168.62 },
        { k: 'danger', c: 'D', n: 'D1', f: '0 ft GND', t: '9000 ft MSL', s: -44.9, nLat: -44.6, w: 168.3, e: 169.2 }
      ]))])));
      // An edge at every step leaves nothing to repeat.
      const each: XcAirspaceIndex = { ...air, traceLeg: (...leg) => Object.assign(air.traceLeg(...leg), { edgeIn: (t0: number) => t0 }) };
      let seed = 7;
      const random = (lo: number, hi: number) => { seed = (seed * 48271) % 2147483647; return lo + (hi - lo) * seed / 2147483647; };
      const seen = new Set<string>();
      for (let day = 0; day < 8; day++) {
        const lattice = makeSyntheticLattice({ lat0: -45, lon0: 168.75, columns: 24, rows: 24, frameCount: 7, windU: random(-4, 4), windV: random(-4, 4) }), cells = 576;
        const gusty = new Uint8Array(lattice.hazard.length);
        for (let f = 0; f < 7; f++) {
          const ceiling = random(2000, 2800), climb = random(1, 2.8);
          for (let c = 0; c < cells; c++) {
            lattice.ceilingM[f * cells + c] = ceiling + random(-150, 150);
            lattice.climbMps[f * cells + c] = random(0, 1) < 0.06 ? 0 : climb * random(0.7, 1.2);
            if (random(0, 1) < 0.05) gusty[f * cells + c] = lattice.hazard[f * cells + c] = 1;
            if (f > 4 && random(0, 1) < 0.1 * (f - 4)) lattice.daylight[f * cells + c] = 0;
          }
        }
        const suggest = (airspace: XcAirspaceIndex) => suggestXcRoutes({ ...lattice, windOnlyHazard: gusty, airspace }, { lat: -45 + 0.02 * day, lon: 168.75 }, { mode: (['auto', 'flat', 'fai'] as const)[day % 3], maxEvaluations: 1500 });
        const repeated = suggest(air);
        expect(repeated).toEqual(suggest(each));
        for (const r of repeated.routes) seen.add(r.mode).add(r.dangerAirspace ? 'danger' : 'clear').add(r.windAdvisory ? 'wind' : 'calm');
      }
      expect(seen).toEqual(new Set(['fai', 'flat', 'oar', 'open', 'danger', 'clear', 'wind', 'calm']));
    });

    it('repeats no step past the last daylight frame of the launch', () => {
      const lattice = makeSyntheticLattice({ lat0: -45, lon0: 148, frameCount: 7, windU: -3 });
      // The launch is dark an hour before the west of its leg.
      for (let i = 5 * 1024; i < lattice.daylight.length; i++) if (i >= 6 * 1024 || i % 32 > 13) lattice.daylight[i] = 0;
      const vertices = ([[-45, 148], [-45.02, 147.5]] as const).map(([lat, lon]) => ({ ...locateLatticePoint(lattice, lat, lon), tp: { lat, lon, groundM: 600 }, clipped: false, distM: 0, azDeg: 0, score: 0 }));
      const far = farAir();
      const fly = (edgeIn: (t0: number) => number) => createChainEvaluator(
        { ...lattice, airspace: { ...far, traceLeg: (...leg) => ({ ...far.traceLeg(...leg), edgeIn }) } },
        XC_POLAR_PRESETS['pg-sport'], { vertices, ...linkVertices(vertices, 'open') }, vertices[0]!.cell, null, [0, 1, 2, 3, 4]
      ).evalChain([0, 1], 3, 'open', 29_067); // a step begins within 1 ms of frame 6
      expect(fly(t0 => t0)).not.toBeNull();
      expect(fly(() => Infinity)).toEqual(fly(t0 => t0));
    });

    describe('a leg through one odd-shaped no-go zone', () => {
      const tiles = decoded([{ ...ctr, k: 'nogo' }]), tile = [...tiles.values()][0]!;
      /** Limits over ten steps of a leg between two points of the tile. */
      const blocked = (rings: number[][], [ax, ay]: [number, number], [bx, by]: [number, number]) => {
        const xs = rings.flat().filter((_, i) => i % 2 === 0), ys = rings.flat().filter((_, i) => i % 2 === 1);
        const poly = {
          ...tile.polys[0]!, rings: rings.map(ring => airspaceRing(Int32Array.from(ring))),
          x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys)
        };
        const everyBin = { polys: [poly], offsets: Uint32Array.from({ length: 257 }, (_, i) => i), indices: new Uint16Array(256) };
        const air = createXcAirspaceIndex(new Map([[66 * 128 + 40, everyBin]]));
        const at = (x: number, y: number) => {
          const north = Math.PI * (1 - (2 * (40 + y / 8192)) / 128);
          return [Math.atan(Math.sinh(north)) * 180 / Math.PI, (66 + x / 8192) / 128 * 360 - 180] as const;
        };
        const leg = air.traceLeg(...at(ax, ay), ...at(bx, by));
        return Array.from({ length: 10 }, (_, k) => leg.maxAltitudeM(k / 10, (k + 1) / 10, 500) === -Infinity);
      };

      it('counts a leg that starts on its corner', () => {
        const ring = [5579, 4141, 5375, 4367, 5081, 4355, 4878, 4015, 4943, 3845, 5305, 3653, 5576, 3741];
        const corners = Array.from({ length: 7 }, (_, i) => [ring[2 * i]!, ring[2 * i + 1]!] as [number, number]);
        for (const corner of corners) expect(blocked([ring], corner, [5200, 4010])).toEqual(Array(10).fill(true));
      });

      it('keeps it shut past the end of an edge the leg runs along', () => {
        const ring = [2900, 2000, 4900, 2100, 5700, 1400, 7000, 2100, 7000, 7000, 2900, 7000];
        expect(blocked([ring], [3900, 2050], [5100, 2110])).toEqual(Array(10).fill(true));
      });

      it('leaves the leg open past an edge it runs almost along', () => {
        const ring = [3024, 3715, 3204, 3795, 3204, 3965, 3024, 3965];
        const steps = blocked([ring], [2904.6040124370224, 3661.9351166386764], [3333.368335754559, 3852.4970381131375]);
        expect(steps).toEqual([0, 0, 1, 1, 1, 1, 1, 0, 0, 0].map(Boolean));
      });

      it.each([40, 100])('ends at each edge of a zone with %i edges', n => {
        const at = (r: number, i: number): [number, number] => [4000 + r * Math.cos(i * 2 * Math.PI / n), 4000 + r * Math.sin(i * 2 * Math.PI / n)];
        const ring = Array.from({ length: n }, (_, i) => at(2000, i).map(Math.round)).flat();
        // From the centre through the middle of each edge, a little past half way and a little short of it.
        for (let i = 0; i < n; i++) {
          for (const [r, last] of [[3940, 6], [4070, 5]] as const) {
            expect(blocked([ring], [4000, 4000], at(r, i + 0.5)), `edge ${i}`).toEqual(Array.from({ length: 10 }, (_, k) => k < last));
          }
        }
      });

      it('keeps it shut across an edge that two of its parts share', () => {
        const parts = [[1000, 1000, 4200, 1000, 4200, 7000, 1000, 7000], [4200, 1000, 7000, 1000, 7000, 7000, 4200, 7000]];
        expect(blocked(parts, [3700, 4000], [5200, 4100])).toEqual(Array(10).fill(true));
      });
    });

    it('keeps a no-go zone shut where a gliding sector overlaps it', () => {
      const air = index([{ ...ctr, k: 'nogo' }, gliding]);
      expect(air.maxAltitudeM(-44.9289, 168.735, 1130)).toBe(-Infinity);
      expect(air.traceLeg(-44.9289, 168.735, -44.93, 168.74).maxAltitudeM(0, 1, 1130)).toBe(-Infinity);
    });

    it('includes controlled zones only on request, preserving danger and overlapping no-go limits', () => {
      const point = [-44.9289, 168.735, 1130] as const;
      const segment = [-44.9289, 168.735, -45.0211, 168.7392] as const;
      const stack = [ctr, gliding, { ...ctr, f: '1500 m MSL' }, { ...ctr, k: 'danger' }];
      const limits = (extra: BoxZone[], cap = 1470) => {
        const tiles = decoded([...stack, ...extra]);
        const included = createXcAirspaceIndex(tiles, 'include');
        expect(included.hasFreeCarveout!(...point)).toBe(false);
        expect(included.touchesDanger!(...point, 1200)).toBe(true);
        expect(included.traceLeg(...segment).touchesDanger(0, 1, 1130, 1200, 1200)).toBe(true);
        const strict = createXcAirspaceIndex(tiles);
        expect(strict.maxAltitudeM(...point)).toBe(cap);
        expect(strict.traceLeg(...segment).maxAltitudeM(0, 1, 1130)).toBe(-Infinity);
        return [included.maxAltitudeM(...point), included.traceLeg(...segment).maxAltitudeM(0, 1, 1130)];
      };
      expect(limits([])).toEqual([Infinity, Infinity]);
      expect(limits([{ ...ctr, k: 'nogo', f: '2000 m MSL' }])).toEqual([1970, 1970]);
      expect(limits([{ ...ctr, k: 'nogo' }], -Infinity)).toEqual([-Infinity, -Infinity]);
    });

    it('excludes MATZ by short or full name and matches a free sector to each controlled ceiling', () => {
      for (const name of [{ n: 'CONINGSBY', short: 'MATZ CONINGSBY' }, { n: 'CONINGSBY MATZ', short: 'CONINGSBY' }]) {
        expect(peak([ctr, { ...gliding, ...name, t: '3000 ft GND' }])).toBe(-Infinity);
      }
      const wave = { ...gliding, n: 'WAVE BOX', t: '12000 ft MSL' };
      expect(peak([ctr, wave, gliding])).toBeCloseTo(5500 * 0.3048 - 30, 1);
      expect(peak([wave, gliding, ctr, { ...ctr, t: '5000 ft MSL' }])).toBe(-Infinity);
      expect(peak([ctr, { ...gliding, t: '65 FL STD' }])).toBeCloseTo((6500 * 0.3048 - 460) * 0.92 - 30, 1);

      // Published blockingCeiling metadata: unbuffered MSL, FL without MSL height, AGL datum, carve-out ceiling, and surface blocks.
      expect(index([ctr]).blockingCeiling!(-44.9289, 168.735, 1130)).toEqual({ kind: 'surface' });
      expect(index([{ ...ctr, k: 'nogo' }]).blockingCeiling!(-44.9289, 168.735, 1130)).toEqual({ kind: 'surface' });
      expect(index([{ ...ctr, f: '6500 ft MSL', t: '9500 ft MSL' }]).blockingCeiling!(-44.9289, 168.735, 1130)).toEqual({
        kind: 'ceiling', floorM: 6500 * 0.3048, datum: 'MSL'
      });
      expect(index([{ ...ctr, f: '75 FL STD', t: '135 FL STD' }]).blockingCeiling!(-44.9289, 168.735, 1130)).toEqual({
        kind: 'ceiling', flightLevel: 75
      });
      expect(index([{ ...ctr, f: '500 ft GND', t: '6500 ft MSL' }]).blockingCeiling!(-44.9289, 168.735, 1130)).toEqual({
        kind: 'ceiling', floorM: 500 * 0.3048, datum: 'AGL'
      });
      expect(index([ctr, gliding]).blockingCeiling!(-44.9289, 168.735, 1130)).toEqual({
        kind: 'ceiling', floorM: 5500 * 0.3048, datum: 'MSL'
      });
      expect(index([ctr, { ...gliding, t: '65 FL STD' }]).blockingCeiling!(-44.9289, 168.735, 1130)).toEqual({
        kind: 'ceiling', flightLevel: 65
      });
      // FL75 estimated below 1,800 m ground holds the start and keeps its flight level; real surface airspace still wins (#2339).
      const lowFl = { ...ctr, f: '75 FL STD', t: '135 FL STD' };
      expect(index([lowFl]).maxAltitudeM(-44.9289, 168.735, 1800)).toBe(-Infinity);
      expect(index([lowFl]).blockingCeiling!(-44.9289, 168.735, 1800)).toEqual({ kind: 'ceiling', flightLevel: 75 });
      expect(index([lowFl, ctr]).blockingCeiling!(-44.9289, 168.735, 1800)).toEqual({ kind: 'surface' });
      expect(index([ctr, lowFl]).blockingCeiling!(-44.9289, 168.735, 1800)).toEqual({ kind: 'surface' });
      const fl95 = { ...lowFl, f: '95 FL STD' };
      expect(index([fl95, lowFl]).blockingCeiling!(-44.9289, 168.735, 3000)).toEqual({ kind: 'ceiling', flightLevel: 75 });
      expect(index([lowFl, fl95]).blockingCeiling!(-44.9289, 168.735, 3000)).toEqual({ kind: 'ceiling', flightLevel: 75 });
      expect(createXcAirspaceIndex(new Map()).blockingCeiling!(-44.9289, 168.735, 1130)).toBeNull();
      expect(index([ctr]).blockingCeiling!(-44.0, 168.0, 1130)).toBeNull();
      // With controlled = 'include' (#1812), blockingCeiling ignores ctl while still reporting nogo.
      const ctlTile = new Map([[123 * 128 + 81, decodeAirspaceMvtTile(encodeMvtTile(123, 81, [ctr, { ...ctr, k: 'nogo', f: '6500 ft MSL', t: '9500 ft MSL' }]))]]);
      expect(createXcAirspaceIndex(ctlTile, 'include').blockingCeiling!(-44.9289, 168.735, 1130)).toEqual({
        kind: 'ceiling', floorM: 6500 * 0.3048, datum: 'MSL'
      });
      const ctlOnlyTile = new Map([[123 * 128 + 81, decodeAirspaceMvtTile(encodeMvtTile(123, 81, [ctr]))]]);
      expect(createXcAirspaceIndex(ctlOnlyTile, 'include').blockingCeiling!(-44.9289, 168.735, 1130)).toBeNull();
    });

    it('blocks surface airspace below sea level, even for an empty floor or omitted MVT extent', () => {
      const airspace = index([{ ...ctr, k: 'nogo', f: '' }], true);
      expect(airspace.maxAltitudeM(-44.9289, 168.735, -400)).toBe(-Infinity);
      expect(peak([ctr], true)).toBe(-Infinity);
      const raw = makeSyntheticLattice({ lat0: -44.93, lon0: 168.74 });
      raw.groundM.fill(-400);
      raw.crestM.fill(-400);
      expect(suggestXcRoutes({ ...raw, airspace }, { lat: -44.9289, lon: 168.735, groundM: -400 }).routes).toHaveLength(0);
    });

    it('includes tiles at the poleward edge of the launch window', () => {
      const tiles = airspaceTilesAround(80, 0, 250_000);
      expect(tiles.some(tile => tile.x === 69)).toBe(true);
    });

    it('keeps conservative flight levels distinct from surface and rejects malformed limits', () => {
      const limits = (f: string, t: string) => decodeAirspaceMvtTile(encodeMvtTile(123, 81, [{ ...ctr, f, t }])).polys[0]!;
      for (const floor of ['0 m GND', '0 m MSL']) {
        expect(limits(floor, '95 FL STD')).toMatchObject({ floor: { mode: 0, m: 0 }, ceil: { mode: 1, m: expect.closeTo(3451.248, 5) } });
      }
      expect(limits('95 FL STD', 'UNL').floor).toEqual({ mode: 1, m: expect.closeTo(2240.752, 5), fl: 95 });
      expect(limits('0 FL STD', 'UNL').floor).toEqual({ mode: 1, m: 0, fl: 0 });
      const { f: _floor, ...missingFloor } = ctr;
      expect(() => decodeAirspaceMvtTile(encodeMvtTile(123, 81, [missingFloor]))).toThrow('Invalid airspace tile');
      for (const bad of [{ f: '95 FL MSL' }, { f: '10 m GND extra' }, { f: 'UNL' }, { t: '-1 ft MSL' }, { t: '0 ft GND' }, { t: '7500 ft' }, { f: 'bad' }, { n: '' }, { k: 'unknown' }]) {
        const tile = encodeMvtTile(123, 81, [{ ...zones[0]!, ...bad }]);
        expect(() => decodeAirspaceMvtTile(tile)).toThrow('Invalid airspace tile');
      }
    });

    it('routes Coronet Peak around Queenstown Airport CTR through NZG755', () => {
      const tiles = new Map<number, DecodedAirspaceTile>();
      for (const t of airspaceTilesForBox(-45.4, -44.5, 168.2, 169.4)) {
        tiles.set(t.key, decodeAirspaceMvtTile(encodeMvtTile(t.x, t.y, zones)));
      }
      const airspace = createXcAirspaceIndex(tiles);

      // Queenstown Airport (NZQN) is blocked from the surface; Coronet Peak launch is permitted up to 5500 ft MSL minus 30 m buffer
      expect(airspace.maxAltitudeM(-45.0211, 168.7392, 357)).toBe(-Infinity);
      expect(airspace.maxAltitudeM(-44.9289, 168.735, 1130)).toBeCloseTo(5500 * 0.3048 - 30, 1);

      // Build a Queenstown regional lattice with northerly wind (`windV = -4.0 m/s`) pushing straight toward NZQN CTR
      const qtRaw = makeSyntheticLattice({ lat0: -44.93, lon0: 168.74, windU: 0.5, windV: -4.0, climbMps: 2.3, ceilingM: 2550 });
      for (let i = 0; i < qtRaw.groundM.length; i++) {
        if (qtRaw.land[i]) { qtRaw.groundM[i] = 950; qtRaw.crestM[i] = 1150; }
      }
      const qt: XcLattice = { ...qtRaw, airspace };

      // 1. Launching on Queenstown Airport runway returns 0 routes (`'hazard'`)
      const atAirport = suggestXcRoutes(qt, { lat: -45.0211, lon: 168.7392, name: 'NZQN', groundM: 357 });
      expect(atAirport.routes).toHaveLength(0);
      expect(atAirport.summary.unflyableReason).toBe('hazard');

      // 2. Launching at Coronet Peak produces valid XC tasks that route north/east/west around NZA756 CTR with zero CTR violations
      const fromCoronet = suggestXcRoutes(qt, { lat: -44.9289, lon: 168.735, name: 'Coronet Peak', groundM: 1130 });
      expect(fromCoronet.routes.length).toBeGreaterThan(0);
      for (const r of fromCoronet.routes) {
        for (let i = 0; i < r.turnpoints.length - 1; i++) {
          const a = r.turnpoints[i]!, b = r.turnpoints[i + 1]!;
          const steps = Math.max(4, Math.ceil(distanceM(a, b) / 250));
          for (let s = 0; s <= steps; s++) {
            const frac = s / steps;
            const lat = a.lat + (b.lat - a.lat) * frac, lon = a.lon + (b.lon - a.lon) * frac;
            expect(airspace.maxAltitudeM(lat, lon, 1130)).toBeGreaterThan(0);
          }
        }
      }
    });
  });

  it('scopes convective dilation to storms/rain, gates CLOUD_HILLS on cumulus/cloud-capped, and keeps fringe/missing/severe hazards hard', async () => {
    const nativeGrid: RegularLatLonGrid = { kind: 'regular-latlon', width: 9, height: 9, lat0: 45, lon0: 6, dx: 0.06, dy: 0.06, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const fineGrid: RegularLatLonGrid = { kind: 'regular-latlon', width: 18, height: 18, lat0: 45, lon0: 6, dx: 0.03, dy: 0.03, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const frameMeta: XcFrameMeta[] = [{ id: 'f001', validTime: '2026-07-15T12:00:00.000Z', validMs: Date.UTC(2026, 6, 15, 12) }];
    type Scenario = 'blue-hills' | 'cu-shroud-next-to-gust' | 'storm-next-to-gust' | 'fringe-storm'
      | 'fringe-gust' | 'missing-input-gust' | 'cold-pool-shower' | 'severe-bl-wind';
    const buildScenario = (scenario: Scenario) => {
      const fields = [
        { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING, value: 600 },
        { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']!, value: 2.2 },
        { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']!, value: 2400 },
        { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']!, value: 3.5 },
        { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']!, value: 0 },
        { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']!, value: 8 },
        { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']!, value: 100 }
      ];
      const provider: MapDataChunkProvider = {
        async readFrame(frameId) {
          return {
            version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const,
            wind: [], fine: [],
            overview: [{ stride: 1, shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }],
            lift: [{ stride: scenario === 'fringe-storm' || scenario === 'fringe-gust' ? 1 : 2, shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }],
            fields: fields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }))
          };
        },
        async readSpans(_fr, kind, _s, chunkBytes, spans) {
          const map = new Map<number, Uint8Array>();
          for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
            if (kind === 'lift-2' || kind === 'lift-1') {
              const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
              const nLift = chunkBytes / 6, side = Math.round(Math.sqrt(nLift));
              for (let i = 0; i < nLift; i++) {
                const x = i % side, y = (i / side) | 0;
                const isFringe = (scenario === 'fringe-storm' || scenario === 'fringe-gust') && x === 0 && y === 0;
                dv.setUint16(i * 6, encodeLift(isFringe ? 0 : 2600), true);
                dv.setUint16(i * 6 + 2, encodeLift(isFringe ? 0 : 2000), true);
                dv.setUint8(i * 6 + 4, isFringe ? STATUS_OUTSIDE : STATUS_VALID);
              }
              map.set(id, toBytePlanes(raw, 6));
            } else if (kind === 'overview-1') {
              const u = new Float32Array(1024).fill(3);
              if (scenario === 'severe-bl-wind') {
                u[2 * 32 + 2] = 22; // 79.2 km/h (> 75 km/h max polar ceiling) -> hard XC_SEVERE_ROUTE
                u[2 * 32 + 4] = 18; // 64.8 km/h (60..75 km/h) -> windOnlyHazard (hard-blocked for PG, flyable for HG)
                u[2 * 32 + 5] = id === 4 ? 10 : -18; // sheared +36 / -64.8 km/h (vector mean -14.4 km/h, maxLayer 64.8 km/h)
                u[2 * 32 + 6] = id === 4 ? 10 : -22; // sheared +36 / -79.2 km/h (vector mean -21.6 km/h, maxLayer 79.2 km/h > 75 km/h)
              }
              map.set(id, encodeOverviewMode(u, new Float32Array(1024), new Uint8Array(1024).fill(STATUS_VALID)));
            } else {
              const fd = fields.find(f => `field-${f.layer}` === kind)!;
              const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
              for (let i = 0; i < 4096; i++) {
                const x = i % 64, y = (i / 64) | 0;
                let val = fd.value, fl = STATUS_VALID;
                if (scenario === 'blue-hills') {
                  // Cell (0,0): CLOUD_HILLS on blue sky (tier=0) -> no clouds, must NOT be hazard.
                  // Cell (1,0): CLOUD_HILLS with cumulus and 420 m clearance (>= 350 m) -> flyable.
                  // Cell (2,0): CLOUD_HILLS with cumulus and 250 m clearance (< 350 m) -> shrouded hazard.
                  // Cell (3,0): CLOUD_HILLS with tier=0 but SUPPORT_CLOUD_CAPPED on wStar and 250 m clearance -> shrouded hazard.
                  if (fd.layer === 'surface-lcl-msl' && x === 0 && y === 0) { val = 750; fl = STATUS_VALID | CLOUD_HILLS; }
                  if (fd.layer === 'surface-lcl-msl' && x === 1 && y === 0) { val = 1020; fl = STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                  if (fd.layer === 'surface-lcl-msl' && x === 2 && y === 0) { val = 850; fl = STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                  if (fd.layer === 'surface-lcl-msl' && x === 3 && y === 0) { val = 850; fl = STATUS_VALID | CLOUD_HILLS; }
                  if (fd.layer === 'thermal-velocity' && x === 3 && y === 0) { fl = STATUS_VALID | SUPPORT_CLOUD_CAPPED; }
                }
                if (scenario === 'cu-shroud-next-to-gust') {
                  // Cell (2,2): shrouded cumulus peak (`localHard`, NOT convective). Cell (3,2): 55 km/h wind gust.
                  if (fd.layer === 'surface-lcl-msl' && x === 2 && y === 2) { val = 800; fl = STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                  if (fd.layer === 'wind-gust-10m' && x === 3 && y === 2) { val = 15.3; }
                  // Cell (6,2): extreme 80 km/h gust (`localHard`, NOT convective). Cell (7,2): 55 km/h wind gust.
                  if (fd.layer === 'wind-gust-10m' && x === 6 && y === 2) { val = 22.5; }
                  if (fd.layer === 'wind-gust-10m' && x === 7 && y === 2) { val = 15.3; }
                }
                if (scenario === 'storm-next-to-gust') {
                  // Storm at (2,2); cell (6,2) is ~18.9 km east (dx=0.06 deg @ 45N ~= 4.72 km -> 4 cells = 18.9 km < 21 km)
                  if (fd.layer === 'precip-rate' && x === 2 && y === 2) { val = 5; fl = STATUS_VALID | (1 << PRECIP_STORM_SHIFT); }
                  if (fd.layer === 'wind-gust-10m' && (x === 3 || x === 6) && y === 2) { val = 15.3; }
                }
                if (scenario === 'fringe-storm' && fd.layer === 'precip-rate' && x === 0 && y === 0) {
                  val = 6; fl = STATUS_VALID | (1 << PRECIP_STORM_SHIFT);
                }
                if (scenario === 'fringe-gust' && fd.layer === 'wind-gust-10m' && x === 0 && y === 0) {
                  val = 15.3; // 55 km/h gust on STATUS_OUTSIDE fringe must stay hard (wind=0, lift=0)
                }
                if (scenario === 'missing-input-gust') {
                  // Cell (2,2): 55 km/h gust + unavailable precip -> must stay hard (not windOnlyHazard)
                  if (fd.layer === 'wind-gust-10m' && x === 2 && y === 2) { val = 15.3; }
                  if (fd.layer === 'precip-rate' && x === 2 && y === 2) { fl = STATUS_UNAVAILABLE; }
                  // Cell (5,2): 0.2 mm/h moist rain + unavailable CAPE -> fails safe as convPrecip, keeping neighbor (6,2) hard
                  if (fd.layer === 'precip-rate' && x === 5 && y === 2) { val = 0.2; }
                  if (fd.layer === 'cape-jkg' && x === 5 && y === 2) { fl = STATUS_UNAVAILABLE; }
                  if (fd.layer === 'wind-gust-10m' && x === 6 && y === 2) { val = 15.3; }
                }
                if (scenario === 'cold-pool-shower') {
                  // Cell (2,2): 0.2 mm/h moist-top shower + star hazard + low CAPE (50 J/kg) -> convPrecip dilates to (3,2)
                  if (fd.layer === 'precip-rate' && x === 2 && y === 2) { val = 0.2; }
                  if (fd.layer === 'star-rating' && x === 2 && y === 2) { fl = STATUS_NO_LIFT; }
                  if (fd.layer === 'cape-jkg' && x === 2 && y === 2) { val = 50; }
                  if (fd.layer === 'wind-gust-10m' && x === 3 && y === 2) { val = 15.3; }
                }
                if (scenario === 'severe-bl-wind') {
                  // No star hazard: > 75 km/h BL wind sets XC_SEVERE_ROUTE + windOnlyHazard=0; 64.8 km/h sets windOnlyHazard=1 for per-polar gating
                }
                dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
                dv.setUint8(i * 3 + 2, fl);
              }
              map.set(id, toBytePlanes(raw, 3));
            }
          }
          return map;
        }
      };
      return buildMapDataXcLattice({ model: 'test', buildId: scenario, localSolarDate: '2026-07-15', nativeGrid, fineGrid, frames: frameMeta, provider });
    };

    const blue = await buildScenario('blue-hills');
    expect(blue.hazard[0]).toBe(0); // CLOUD_BLUE + CLOUD_HILLS -> not shrouded
    expect(blue.hazard[1]).toBe(0); // CLOUD_CUMULUS + 420 m clearance -> above 350 m floor
    expect(blue.hazard[2]).toBe(1); // CLOUD_CUMULUS + 250 m clearance -> shrouded hazard
    expect(blue.hazard[3]).toBe(1); // SUPPORT_CLOUD_CAPPED + CLOUD_HILLS + 250 m clearance -> shrouded hazard
    expect(blue.windOnlyHazard?.[3]).toBe(0);

    const shroud = await buildScenario('cu-shroud-next-to-gust');
    const c22 = 2 * shroud.columns + 2, c32 = 2 * shroud.columns + 3;
    const c62 = 2 * shroud.columns + 6, c72 = 2 * shroud.columns + 7;
    expect(shroud.hazard[c22]).toBe(1);
    expect(shroud.windOnlyHazard?.[c22]).toBe(0); // peak itself stays hard
    expect(shroud.hazard[c32]).toBe(1);
    expect(shroud.windOnlyHazard?.[c32]).toBe(1); // neighbor gust stays relaxed!
    expect(shroud.hazard[c62]).toBe(1);
    expect(shroud.windOnlyHazard?.[c62]).toBe(0); // 80 km/h gust stays hard
    expect(shroud.hazard[c72]).toBe(1);
    expect(shroud.windOnlyHazard?.[c72]).toBe(1); // neighbor gust stays relaxed!

    const storm = await buildScenario('storm-next-to-gust');
    expect(storm.hazard[c32]).toBe(1);
    expect(storm.windOnlyHazard?.[c32]).toBe(0); // storm outflow within 21 km stays hard!
    expect(storm.hazard[c62]).toBe(1);
    expect(storm.windOnlyHazard?.[c62]).toBe(0); // ~18.9 km from storm (covers 20 km storm-nearby radius) stays hard!

    const fringe = await buildScenario('fringe-storm');
    expect(fringe.hazard[0]).toBe(1);
    expect(fringe.windOnlyHazard?.[0]).toBe(0); // fringe storm must NEVER be relaxed to windOnlyHazard!

    const fringeGust = await buildScenario('fringe-gust');
    expect(fringeGust.hazard[0]).toBe(1);
    expect(fringeGust.windOnlyHazard?.[0]).toBe(0); // non-storm fringe cell has no wind/lift so must NEVER relax!

    const missingGust = await buildScenario('missing-input-gust');
    expect(missingGust.hazard[c22]).toBe(1);
    expect(missingGust.windOnlyHazard?.[c22]).toBe(0); // missing precip + gust stays hard
    expect(missingGust.hazard[c62]).toBe(1);
    expect(missingGust.windOnlyHazard?.[c62]).toBe(0); // moist rain + missing CAPE fails safe as convPrecip

    const coldPool = await buildScenario('cold-pool-shower');
    expect(coldPool.hazard[c32]).toBe(1);
    expect(coldPool.windOnlyHazard?.[c32]).toBe(0); // cold-pool shower (0.6 mm/h + star hazard) keeps neighbor gust hard

    const severeBl = await buildScenario('severe-bl-wind');
    const c42 = 2 * severeBl.columns + 4, c52 = 2 * severeBl.columns + 5;
    expect(severeBl.hazard[c22]).toBe(1);
    expect(severeBl.severeHazard?.[c22]).toBe(XC_SEVERE_ROUTE);
    expect(severeBl.windOnlyHazard?.[c22]).toBe(0); // > 75 km/h BL gale (XC_SEVERE_ROUTE) stays hard for all polars
    expect(severeBl.hazard[c42]).toBe(1);
    expect(severeBl.severeHazard?.[c42]).toBe(0);
    expect(severeBl.windOnlyHazard?.[c42]).toBe(1); // 64.8 km/h BL wind delegates to per-polar 1.5x trim ceiling
    expect(isHardHazard(severeBl, c42, XC_POLAR_PRESETS['pg-comp'], true)).toBe(true);
    expect(isHardHazard(severeBl, c42, XC_POLAR_PRESETS['hang-glider'], true)).toBe(false);
    // Directional wind shear cannot hide behind vector-mean cancellation
    expect(severeBl.windU[c52]).toBeCloseTo(-4, 2);
    expect(severeBl.hazard[c52]).toBe(1);
    expect(severeBl.windOnlyHazard?.[c52]).toBe(1);
    expect(isHardHazard(severeBl, c52, XC_POLAR_PRESETS['pg-comp'], true)).toBe(true);
    expect(isHardHazard(severeBl, c52, XC_POLAR_PRESETS['hang-glider'], true)).toBe(false);
    expect(severeBl.windU[c62]).toBeCloseTo(-6, 2);
    expect(severeBl.severeHazard?.[c62]).toBe(XC_SEVERE_ROUTE);
    expect(severeBl.windOnlyHazard?.[c62]).toBe(0);
    expect(shroud.windLayerQ?.[c32]).toBe(12); // 3.0 m/s aloft cruise
    expect(shroud.windTermQ?.[c32]).toBe(62); // ceil(55 / 3.6 * 4) = 62 (15.5 m/s > 54 km/h pg-club ceiling)
  });

  it('solves closed triangles on coarse GFS-like corridors safely over land and diagnoses core-day hazards/outages/airspace', () => {
    // Coarse 22 km grid where only 2 adjacent cells (origin + east neighbor) are flyable — all other neighbors have alpine crests above ceiling
    const cols = 7, rows = 7, cells = cols * rows, F = 15;
    const dxM = 22_000, dyM = 24_000;
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = Date.UTC(2026, 6, 15, 6 + i);
      return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lats = Float64Array.from({ length: cells }, (_, i) => -44.85 + (3 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => 168.75 + ((i % cols) - 3) * (dxM / (111_195 * Math.cos(-44.85 * Math.PI / 180))));
    const groundM = new Float32Array(cells).fill(900);
    const crestM = new Float32Array(cells).fill(2600);
    const covered = new Uint8Array(cells).fill(1);
    const land = new Uint8Array(cells).fill(1);
    const climbMps = new Float32Array(F * cells);
    const ceilingM = new Float32Array(F * cells).fill(2550);
    const windU = new Float32Array(F * cells).fill(1.5);
    const windV = new Float32Array(F * cells).fill(0.5);
    const hazard = new Uint8Array(F * cells);
    const unavailable = new Uint8Array(F * cells);
    const daylight = new Uint8Array(F * cells).fill(1);

    const oCell = 3 * cols + 3, eCell = 3 * cols + 4;
    crestM[oCell] = 1700;
    crestM[eCell] = 1600;
    for (let f = 4; f <= 10; f++) {
      climbMps[f * cells + oCell] = 2.4;
      climbMps[f * cells + eCell] = 2.6;
    }

    const coarseLat: XcLattice = {
      model: 'gfs', buildId: 'coarse-tri', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons, groundM, crestM, covered, land,
      ceilingM, climbMps, windU, windV, hazard, unavailable, daylight
    };
    const res = suggestXcRoutes(coarseLat, { lat: -44.85, lon: 168.75, groundM: 1700 }, { polar: 'pg-sport' });
    expect(res.summary.unflyableReason).toBeNull();
    expect(res.summary.maxFaiTriangleKm + res.summary.maxFlatTriangleKm).toBeGreaterThan(20);

    // Coastal guard: ocean cells west of origin (`c < 3`) must never get offshore sub-cell turnpoints
    const coastalLand = land.slice();
    for (let r = 0; r < rows; r++) for (let c = 0; c < 3; c++) coastalLand[r * cols + c] = 0;
    const coastalLat: XcLattice = { ...coarseLat, land: coastalLand };
    const coastalRes = suggestXcRoutes(coastalLat, { lat: -44.85, lon: 168.75, groundM: 1700 }, { polar: 'pg-sport' });
    expect(coastalRes.routes.length).toBeGreaterThan(0);
    for (const r of coastalRes.routes) {
      for (const tp of r.turnpoints) {
        const loc = locateLatticePoint(coastalLat, tp.lat, tp.lon);
        expect(loc.fx).toBeGreaterThanOrEqual(3 - 0.16);
      }
    }

    // Isolated coarse cell surrounded by thunderstorm/unavailable walls must NOT fabricate sub-cell triangles
    const eyeHaz = new Uint8Array(F * cells).fill(1);
    const eyeClimb = new Float32Array(F * cells);
    for (let f = 4; f <= 10; f++) {
      eyeHaz[f * cells + oCell] = 0;
      eyeClimb[f * cells + oCell] = 2.4;
    }
    const eyeRes = suggestXcRoutes({ ...coarseLat, climbMps: eyeClimb, hazard: eyeHaz }, { lat: -44.85, lon: 168.75, groundM: 1700 });
    expect(eyeRes.routes).toHaveLength(0);
    expect(eyeRes.summary.unflyableReason).toBe('hazard');

    // Adjacent storm wall on a 2-cell coarse corridor must block sub-cell turnpoints near the storm boundary
    const stormWest = new Uint8Array(F * cells);
    for (let f = 0; f < F; f++) for (let r = 0; r < rows; r++) for (let c = 0; c < 3; c++) stormWest[f * cells + r * cols + c] = 1;
    const stormWallRes = suggestXcRoutes({ ...coarseLat, hazard: stormWest }, { lat: -44.85, lon: 168.75, groundM: 1700 }, { polar: 'pg-sport' });
    expect(stormWallRes.routes.length).toBeGreaterThan(0);
    for (const r of stormWallRes.routes) {
      for (const tp of r.turnpoints) {
        const loc = locateLatticePoint(coarseLat, tp.lat, tp.lon);
        expect(loc.fx).toBeGreaterThanOrEqual(3 - 0.16);
      }
    }

    // Morning hazard (f0 only) with hazard-free midday that lacks sufficient ceiling must diagnose `'no-lift'`, not `'hazard'`
    const weakCeil = ceilingM.slice().fill(1800);
    const morningHaz = new Uint8Array(F * cells);
    morningHaz[0 * cells + oCell] = 1;
    const noLiftRes = suggestXcRoutes({ ...coarseLat, ceilingM: weakCeil, hazard: morningHaz }, { lat: -44.85, lon: 168.75, groundM: 1700 });
    expect(noLiftRes.routes).toHaveLength(0);
    expect(noLiftRes.summary.unflyableReason).toBe('no-lift');

    // Midday 4 h storm (f5..f8 on 15 h summer day) with zero climb must diagnose `'hazard'`, not `'no-lift'`
    const zeroClimb = new Float32Array(F * cells);
    const middayStorm = new Uint8Array(F * cells);
    for (let f = 5; f <= 8; f++) middayStorm[f * cells + oCell] = 1;
    const stormRes = suggestXcRoutes({ ...coarseLat, climbMps: zeroClimb, hazard: middayStorm }, { lat: -44.85, lon: 168.75, groundM: 1700 });
    expect(stormRes.routes).toHaveLength(0);
    expect(stormRes.summary.unflyableReason).toBe('hazard');

    // Midday 4 h data outage (f5..f8 on 15 h summer day) must diagnose `'unavailable'`, not `'no-lift'`
    const middayUnav = new Uint8Array(F * cells);
    for (let f = 5; f <= 8; f++) middayUnav[f * cells + oCell] = 1;
    const unavRes = suggestXcRoutes({ ...coarseLat, climbMps: zeroClimb, unavailable: middayUnav }, { lat: -44.85, lon: 168.75, groundM: 1700 });
    expect(unavRes.routes).toHaveLength(0);
    expect(unavRes.summary.unflyableReason).toBe('unavailable');

    // Trailing-interval thunderstorm arriving 1 h after the sole valid launch hour must diagnose `'hazard'`, not `'no-lift'`
    const singleLaunchClimb = new Float32Array(F * cells);
    singleLaunchClimb[5 * cells + oCell] = 2.4;
    singleLaunchClimb[5 * cells + eCell] = 2.6;
    const trailStorm = new Uint8Array(F * cells);
    for (let f = 6; f <= 7; f++) for (let i = 0; i < cells; i++) trailStorm[f * cells + i] = 1;
    const trailRes = suggestXcRoutes({ ...coarseLat, climbMps: singleLaunchClimb, hazard: trailStorm }, { lat: -44.85, lon: 168.75, groundM: 1700 });
    expect(trailRes.routes).toHaveLength(0);
    expect(trailRes.summary.unflyableReason).toBe('hazard');

    // Late `preferredStartMs` (`f11..f14`) with 3/4 trailing hours stormy must not collapse `core` to `f11` and return `'no-lift'`
    const lateStorm = new Uint8Array(F * cells);
    for (let f = 12; f <= 14; f++) lateStorm[f * cells + oCell] = 1;
    const lateRes = suggestXcRoutes({ ...coarseLat, climbMps: zeroClimb, hazard: lateStorm }, { lat: -44.85, lon: 168.75, groundM: 1700 }, {
      preferredStartMs: frames[11]!.validMs
    });
    expect(lateRes.routes).toHaveLength(0);
    expect(lateRes.summary.unflyableReason).toBe('hazard');

    // Launch airspace ceiling between `lGnd + 200` and `reqAlt` (`lGnd + 350`) must diagnose `'hazard'`
    const lowAirRes = suggestXcRoutes({ ...coarseLat, airspace: boxAir([limitBox(-47, -43, 166, 171, '1980 m MSL')]) }, { lat: -44.85, lon: 168.75, groundM: 1700 });
    expect(lowAirRes.routes).toHaveLength(0);
    expect(lowAirRes.summary.unflyableReason).toBe('hazard');
  });

  it('preserves pure-glide reach, in-cell final-glide bonuses, dead-air DP continuation, and blocked-ray truncation', () => {
    const polar = XC_POLAR_PRESETS['pg-sport'];
    const eastM = 4, westM = 12;
    const uniformBasis = (cells: number, spacing: number) => ({
      dFxEast: new Float32Array(cells).fill(1 / spacing),
      dFyNorth: new Float32Array(cells).fill(1 / spacing),
      dFyEast: new Float32Array(cells),
      dFxNorth: new Float32Array(cells)
    });
    /** The first `count` flying hours and a night frame after them (#2323). */
    const sliceFrames = (lat: XcLattice, count: number): XcLattice => {
      const cells = lat.columns * lat.rows, n = (count + 1) * cells;
      return {
        ...lat,
        frames: lat.frames.slice(0, count + 1),
        ceilingM: lat.ceilingM.slice(0, n),
        climbMps: lat.climbMps.slice(0, n),
        windU: lat.windU.slice(0, n),
        windV: lat.windV.slice(0, n),
        hazard: lat.hazard.slice(0, n),
        unavailable: lat.unavailable.slice(0, n),
        daylight: lat.daylight.slice(0, n).fill(0, count * cells)
      };
    };

    // 1. Pure-glide (`glideOnly`) reach from dead-air high ground executes standalone glide and next-frame thermal continuation
    const glideBase = sliceFrames(makeSyntheticLattice({ columns: 20, rows: 14, windU: 0, windV: 0, climbMps: 0, ceilingM: 2000 }), 2);
    const gCols = glideBase.columns, gCells = gCols * glideBase.rows, gCenter = 7 * gCols + 4;
    glideBase.covered.fill(1);
    glideBase.land.fill(1);
    glideBase.groundM.fill(600);
    glideBase.crestM.fill(750);
    const gSpacing = 4300;
    const pureGlideLat: XcLattice = { ...glideBase, dxM: gSpacing, dyM: gSpacing, metricBasis: uniformBasis(gCells, gSpacing) };
    const expectedPureGlideM = (1100 / polar.trimSinkMps) * (polar.trimSpeedKmh / 3.6);
    // From cloud base the DP glides; a launch there has no lift to reach base, so the map reads no reach (#2322).
    let pureGlideM = 0;
    const pureSolved = solveXcOpenGrid(pureGlideLat, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === gCenter) pureGlideM = Math.max(...dpNext.subarray(cell * DIRS, (cell + 1) * DIRS));
      return 0;
    });
    expect(pureGlideM).toBeCloseTo(expectedPureGlideM, -1);
    expect(pureSolved.openM[gCenter]).toBe(0);

    // Dead-air high launch gliding east into lower-valley thermals on frame 1 picks up DP continuation
    const glideToThermal: XcLattice = {
      ...pureGlideLat,
      groundM: pureGlideLat.groundM.slice(),
      crestM: pureGlideLat.crestM.slice(),
      ceilingM: pureGlideLat.ceilingM.slice().fill(2400),
      climbMps: pureGlideLat.climbMps.slice()
    };
    for (let r = 0; r < glideBase.rows; r++) {
      for (let c = 5; c < gCols; c++) {
        const idx = r * gCols + c;
        glideToThermal.groundM[idx] = 200;
        glideToThermal.crestM[idx] = 250;
        glideToThermal.climbMps[gCells + idx] = 2.0;
      }
    }
    const launchGlideM = (1500 / polar.trimSinkMps) * (polar.trimSpeedKmh / 3.6);
    let glideEastContM = 0;
    solveXcOpenGrid(glideToThermal, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === gCenter) glideEastContM = dpNext[cell * DIRS + eastM]!;
      return 0;
    });
    expect(glideEastContM).toBeGreaterThan(launchGlideM + 15_000);

    // 2. In-cell final-glide bonus returns `rawBonusM` (not `0`) when clear and stays strictly inside `dest`
    // A second daylight hour with too low a base to go on: the final glide ends before sunset (#2322), so it needs one.
    const bonusBase = sliceFrames(makeSyntheticLattice({ columns: 8, rows: 8, windU: 0, windV: 0, climbMps: 1.8, ceilingM: 2600 }), 2);
    bonusBase.ceilingM.fill(1000, 64, 128);
    const bCols = bonusBase.columns, bCells = bCols * bonusBase.rows, bCenter = 4 * bCols + 4;
    bonusBase.covered.fill(1);
    bonusBase.land.fill(1);
    bonusBase.groundM.fill(600);
    bonusBase.crestM.fill(750);
    const bSpacing = 80_000;
    const bonusLat: XcLattice = { ...bonusBase, dxM: bSpacing, dyM: bSpacing, metricBasis: uniformBasis(bCells, bSpacing) };
    const stepGainM = Math.fround(effectiveXcAirspeedMps(polar, 1.8) * 3600);
    const expectedBonusM = Math.min(8000, (2600 - 750 - 150 - 350) * polar.glideRatio * 0.45);
    let bonusReachM = 0;
    solveXcOpenGrid(bonusLat, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === bCenter) bonusReachM = Math.max(...dpNext.subarray(cell * DIRS, (cell + 1) * DIRS));
      return 0;
    });
    expect(bonusReachM - stepGainM).toBeCloseTo(expectedBonusM, 0);
    // With no daylight hour after it the step flies to sunset, which leaves no time for the final glide (#2322).
    let lastReachM = 0;
    solveXcOpenGrid(sliceFrames(bonusLat, 1), polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === bCenter) lastReachM = Math.max(...dpNext.subarray(cell * DIRS, (cell + 1) * DIRS));
      return 0;
    });
    expect(lastReachM).toBeCloseTo(stepGainM, 0);

    // 3. Terrain-blocked (mid-cell clearance loss) and hazard-blocked rays still return `lastLandOtherM` (never `null`)
    const terrainGlide: XcLattice = { ...pureGlideLat, crestM: pureGlideLat.crestM.slice() };
    terrainGlide.crestM[7 * gCols + 5] = 1500;
    let terrainEastM = -1, terrainWestM = -1;
    solveXcOpenGrid(terrainGlide, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === gCenter) {
        terrainEastM = dpNext[cell * DIRS + eastM]!;
        terrainWestM = dpNext[cell * DIRS + westM]!;
      }
      return 0;
    });
    expect(terrainEastM).toBe(0);
    expect(terrainWestM).toBeCloseTo(expectedPureGlideM, -1);

    const hazardGlide: XcLattice = { ...pureGlideLat, hazard: pureGlideLat.hazard.slice() };
    for (let f = 0; f < 2; f++) hazardGlide.hazard[f * gCells + 7 * gCols + 5] = 1;
    let hazardEastM = -1, hazardWestM = -1;
    solveXcOpenGrid(hazardGlide, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === gCenter) {
        hazardEastM = dpNext[cell * DIRS + eastM]!;
        hazardWestM = dpNext[cell * DIRS + westM]!;
      }
      return 0;
    });
    expect(hazardEastM).toBe(0);
    expect(hazardWestM).toBeCloseTo(expectedPureGlideM, -1);

    // Thermal ray crossing dead-air column 5 into hazard/terrain wall along column 6 truncates to `lastLandOtherM` (~1.5 cells)
    for (const blocker of ['terrain', 'hazard'] as const) {
      const truncLat = sliceFrames(makeSyntheticLattice({ columns: 20, rows: 14, windU: 0, windV: 0, climbMps: 1.8, ceilingM: 2600 }), 1);
      truncLat.covered.fill(1);
      truncLat.land.fill(1);
      truncLat.groundM.fill(600);
      truncLat.crestM.fill(750);
      for (let r = 0; r < truncLat.rows; r++) {
        for (let c = 5; c <= 7; c++) truncLat.climbMps[r * gCols + c] = 0;
        if (blocker === 'terrain') truncLat.crestM[r * gCols + 6] = 3000;
        else truncLat.hazard[r * gCols + 6] = 1;
      }
      const metricTrunc: XcLattice = { ...truncLat, dxM: gSpacing, dyM: gSpacing, metricBasis: uniformBasis(gCells, gSpacing) };
      let truncEastM = -1;
      solveXcOpenGrid(metricTrunc, polar, undefined, ({ dpNext }, f, cell) => {
        if (f === 0 && cell === gCenter) truncEastM = dpNext[cell * DIRS + eastM]!;
        return 0;
      });
      expect(truncEastM).toBeGreaterThan(gSpacing);
      expect(truncEastM).toBeLessThan(gSpacing * 2);
    }

    // 4. Thermal ray ending in a non-thermal cell on frame 0 retains `canContinue` DP continuation into frame 1
    const contBase = sliceFrames(makeSyntheticLattice({ columns: 20, rows: 12, windU: 0, windV: 0, climbMps: 1.8, ceilingM: 2800 }), 2);
    const cCols = contBase.columns, cCells = cCols * contBase.rows, cCenter = 6 * cCols + 4;
    contBase.covered.fill(1);
    contBase.land.fill(1);
    contBase.groundM.fill(600);
    contBase.crestM.fill(750);
    // Frame 0 has dead air from col 8 onward (ray from col 4 glides ~5.7 cells and terminates in non-thermal col 10);
    // Frame 1 turns thermals on across the entire grid.
    for (let r = 0; r < contBase.rows; r++) {
      for (let c = 8; c < cCols; c++) contBase.climbMps[r * cCols + c] = 0;
    }
    const contLat: XcLattice = { ...contBase, dxM: gSpacing, dyM: gSpacing, metricBasis: uniformBasis(cCells, gSpacing) };
    let contEastM = 0;
    solveXcOpenGrid(contLat, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === cCenter) contEastM = dpNext[cell * DIRS + eastM]!;
      return 0;
    });
    expect(contEastM).toBeGreaterThan(stepGainM + 20_000);

    // 5. Final-glide bonus terminating over covered coastal ocean credits 0 m past the coastline
    const coastBase = sliceFrames(makeSyntheticLattice({ columns: 14, rows: 20, windU: 0, windV: 0, climbMps: 1.8, ceilingM: 2600 }), 2);
    const kCols = coastBase.columns, kCells = kCols * coastBase.rows, kCenter = 10 * kCols + 3;
    coastBase.ceilingM.fill(1000, kCells, 2 * kCells);
    coastBase.covered.fill(1);
    coastBase.land.fill(1);
    coastBase.groundM.fill(600);
    coastBase.crestM.fill(750);
    // Columns 10..13 are covered coastal ocean; east step from col 3 reaches coastal land col 9 (~8.67),
    // and its +5.89 km bonus ray extends seaward into col 10 (ocean).
    for (let r = 0; r < coastBase.rows; r++) {
      for (let c = 10; c < kCols; c++) {
        const idx = r * kCols + c;
        coastBase.land[idx] = 0;
        coastBase.groundM[idx] = 0;
        coastBase.crestM[idx] = 0;
      }
    }
    const coastLat: XcLattice = { ...coastBase, dxM: gSpacing, dyM: gSpacing, metricBasis: uniformBasis(kCells, gSpacing) };
    let coastEastM = -1, coastSouthM = -1;
    solveXcOpenGrid(coastLat, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === kCenter) {
        coastEastM = dpNext[cell * DIRS + eastM]!;
        coastSouthM = dpNext[cell * DIRS + 8]!;
      }
      return 0;
    });
    expect(coastEastM).toBeCloseTo(stepGainM, 0);
    expect(coastSouthM - stepGainM).toBeCloseTo(expectedBonusM, 0);

    // 6. 3-hourly (`dtSec = 10_800`, `subSteps = 2`) dead-air frame 0 -> thermal frame 1 does not chain phantom double-glides
    const baseMs = glideToThermal.frames[0]!.validMs;
    const threeHourFrames: XcFrameMeta[] = [
      { id: 'f000', validTime: new Date(baseMs).toISOString(), validMs: baseMs },
      { id: 'f003', validTime: new Date(baseMs + 10_800_000).toISOString(), validMs: baseMs + 10_800_000 },
      { id: 'f004', validTime: new Date(baseMs + 14_400_000).toISOString(), validMs: baseMs + 14_400_000 }
    ];
    const threeHourLat: XcLattice = { ...glideToThermal, frames: threeHourFrames };
    let threeHourF0EastM = -1, thermalF1M = 0;
    const thermalCell = 7 * gCols + 5;
    const threeHourSolved = solveXcOpenGrid(threeHourLat, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === gCenter) threeHourF0EastM = dpNext[cell * DIRS + eastM]!;
      if (f === 1 && cell === thermalCell) thermalF1M = Math.max(...dpNext.subarray(cell * DIRS, (cell + 1) * DIRS));
      return 0;
    });
    expect(threeHourF0EastM).toBeCloseTo(launchGlideM, -1);
    expect(threeHourSolved.openM[gCenter]).toBe(0); // no lift to climb to base from launch (#2322)
    expect(thermalF1M).toBeGreaterThan(25_000);
  });

  it('preserves SUPPORT_CLOUD_CAPPED in wSup to cap ceiling and climb while keeping #1605 lowHills gating', async () => {
    const nativeGrid: RegularLatLonGrid = { kind: 'regular-latlon', width: 6, height: 4, lat0: 45, lon0: 6, dx: 0.06, dy: 0.06, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const fineGrid: RegularLatLonGrid = { kind: 'regular-latlon', width: 12, height: 8, lat0: 45, lon0: 6, dx: 0.03, dy: 0.03, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const frameMeta: XcFrameMeta[] = [{ id: 'f001', validTime: '2026-07-15T12:00:00.000Z', validMs: Date.UTC(2026, 6, 15, 12) }];
    const fields = [
      { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING, value: 600 },
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']!, value: 2.5 },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']!, value: 1200 },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']!, value: 3.5 },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']!, value: 0 },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']!, value: 5 },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']!, value: 100 }
    ];
    const provider: MapDataChunkProvider = {
      async readFrame(frameId) {
        return {
          version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const,
          wind: [], fine: [],
          overview: [{ stride: 1, shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }],
          lift: [{ stride: 2, shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }],
          fields: fields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }))
        };
      },
      async readSpans(_fr, kind, _s, chunkBytes, spans) {
        const map = new Map<number, Uint8Array>();
        for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
          if (kind === 'lift-2') {
            const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
            for (let i = 0; i < chunkBytes / 6; i++) {
              dv.setUint16(i * 6, encodeLift(2600), true);
              dv.setUint16(i * 6 + 2, encodeLift(2000), true);
              dv.setUint8(i * 6 + 4, STATUS_VALID);
            }
            map.set(id, toBytePlanes(raw, 6));
          } else if (kind === 'overview-1') {
            map.set(id, encodeOverviewMode(new Float32Array(1024).fill(2), new Float32Array(1024), new Uint8Array(1024).fill(STATUS_VALID)));
          } else {
            const fd = fields.find(f => `field-${f.layer}` === kind)!;
            const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
            for (let i = 0; i < 4096; i++) {
              const x = i % 64, y = (i / 64) | 0;
              let val = fd.value, fl = STATUS_VALID;
              // (0,0): blue sky (no cloud support) -> dry ceiling 2600 m, uncapped climb
              // (1,0): SUPPORT_CLOUD_CAPPED only (tier=0) -> ceiling capped at 1200 m, climb capped by Lenschow subcloud depth
              // (2,0): SUPPORT_CLOUD_CAPPED + CLOUD_HILLS with 600 m clearance -> capped at 1200 m, NOT hazard
              // (3,0): SUPPORT_CLOUD_CAPPED + CLOUD_HILLS with 250 m clearance (LCL 850 m) -> capped at 850 m, shrouded hazard
              if (y === 0 && fd.layer === 'thermal-velocity' && (x === 1 || x === 2 || x === 3)) fl = STATUS_VALID | SUPPORT_CLOUD_CAPPED;
              if (y === 0 && fd.layer === 'surface-lcl-msl' && x === 2) fl = STATUS_VALID | CLOUD_HILLS;
              if (y === 0 && fd.layer === 'surface-lcl-msl' && x === 3) { val = 850; fl = STATUS_VALID | CLOUD_HILLS; }
              dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
              dv.setUint8(i * 3 + 2, fl);
            }
            map.set(id, toBytePlanes(raw, 3));
          }
        }
        return map;
      }
    };

    const lat = await buildMapDataXcLattice({ model: 'test', buildId: 'cloud-capped', localSolarDate: '2026-07-15', nativeGrid, fineGrid, frames: frameMeta, provider });
    expect(lat.ceilingM[0]).toBe(2600);
    expect(lat.ceilingM[1]).toBe(1200);
    expect(lat.ceilingM[2]).toBe(1200);
    expect(lat.ceilingM[3]).toBe(850);
    expect(lat.hazard[1]).toBe(0);
    expect(lat.hazard[2]).toBe(0);
    expect(lat.hazard[3]).toBe(1);
    expect(lat.windOnlyHazard?.[3]).toBe(0);
    // Capped climb at (1,0) matches cappedPeakNetClimbMps(2.5, 2600, 2000, 1200) and is strictly less than dry (0,0)
    const expectedCappedPeak = cappedPeakNetClimbMps(2.5, 2600, 2000, 1200)!;
    const expectedDryPeak = cappedPeakNetClimbMps(2.5, 2600, 2000, null)!;
    expect(expectedCappedPeak).toBeLessThan(expectedDryPeak);
    const workFactor = Math.min(1, Math.max(0, (1200 - 600 - 200) / 550));
    expect(lat.climbMps[1]).toBeCloseTo(expectedCappedPeak * 0.72 * workFactor, 3);
    expect(lat.climbMps[1]!).toBeLessThan(lat.climbMps[0]!);
  });

  it('computes exact daylight on regular-latlon grids (including GFS 1440-col and clipped edges) and <0.01 deg terminator accuracy on wide projected grids', async () => {
    const validMs = Date.UTC(2026, 2, 20, 6, 0, 0); // Equinox 06:00 UTC: sunrise ~0°E, sunset ~180°E
    const frameMeta: XcFrameMeta[] = [{ id: 'f001', validTime: new Date(validMs).toISOString(), validMs }];
    const emptyProvider: MapDataChunkProvider = {
      async readFrame(frameId) {
        return {
          version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const,
          wind: [], fine: [], overview: [], lift: [{ stride: 2, shards: [] }], fields: []
        };
      },
      async readSpans() { return new Map(); }
    };

    // 1. Global GFS-resolution regular-latlon strip (1440 x 5, xcStride=1): 0.000° error at every cell
    const gfsGrid: RegularLatLonGrid = {
      kind: 'regular-latlon', width: 1440, height: 5, lon0: -180, lat0: 46, dx: 0.25, dy: -0.25,
      wrapLongitude: true, earthRadiusM: 6_371_229
    };
    const gfsLat = await buildMapDataXcLattice({
      model: 'gfs', buildId: 'sun-gfs', localSolarDate: '2026-03-20',
      nativeGrid: gfsGrid, fineGrid: gfsGrid, frames: frameMeta, provider: emptyProvider
    });
    expect(gfsLat.columns).toBe(1440);
    let gfsDay = 0, gfsNight = 0, gfsMismatches = 0;
    for (let i = 0; i < gfsLat.daylight.length; i++) {
      const exact = solarPosition(gfsLat.lats[i]!, lonNear(gfsLat.lons[i]!, 0), validMs).isDaylight ? 1 : 0;
      if (exact) gfsDay++; else gfsNight++;
      if (gfsLat.daylight[i] !== exact) gfsMismatches++;
    }
    expect(gfsDay).toBeGreaterThan(3000);
    expect(gfsNight).toBeGreaterThan(3000);
    expect(gfsMismatches).toBe(0);

    // 2. Pooled regular-latlon grid with non-divisible dimensions (clipped last column and last row crossing sunrise terminator)
    const clippedGrid: RegularLatLonGrid = {
      kind: 'regular-latlon', width: 85, height: 21, lon0: -0.5, lat0: 45.4, dx: 0.03, dy: -0.03,
      wrapLongitude: false, earthRadiusM: 6_371_229
    };
    const clippedLat = await buildMapDataXcLattice({
      model: 'reg', buildId: 'sun-clipped', localSolarDate: '2026-03-20',
      nativeGrid: clippedGrid, fineGrid: clippedGrid, frames: frameMeta, provider: emptyProvider
    });
    let clippedDay = 0, clippedNight = 0, clippedMismatches = 0;
    for (let i = 0; i < clippedLat.daylight.length; i++) {
      const exact = solarPosition(clippedLat.lats[i]!, lonNear(clippedLat.lons[i]!, 0), validMs).isDaylight ? 1 : 0;
      if (exact) clippedDay++; else clippedNight++;
      if (clippedLat.daylight[i] !== exact) clippedMismatches++;
    }
    expect(clippedDay).toBeGreaterThan(0);
    expect(clippedNight).toBeGreaterThan(0);
    expect(clippedMismatches).toBe(0);

    // 3. Wide Lambert conformal projected grid (240 x 8, > 120 sunCols) spanning the sunrise terminator
    const lambertGrid: LambertConformalGrid = {
      kind: 'lambert-conformal', width: 240, height: 8, earthRadiusM: 6_370_000,
      centralMeridianDeg: 0, latitudeOfOriginDeg: 45, standardParallel1Deg: 35, standardParallel2Deg: 55,
      x0M: -1_200_000, y0M: -40_000, dxM: 10_000, dyM: 10_000, wrapLongitude: false
    };
    const lambertLat = await buildMapDataXcLattice({
      model: 'lam', buildId: 'sun-lambert', localSolarDate: '2026-03-20',
      nativeGrid: lambertGrid, fineGrid: lambertGrid, frames: frameMeta, provider: emptyProvider
    });
    expect(lambertLat.columns).toBe(240);
    let lamDay = 0, lamNight = 0, lamMismatches = 0;
    for (let i = 0; i < lambertLat.daylight.length; i++) {
      const pos = solarPosition(lambertLat.lats[i]!, lonNear(lambertLat.lons[i]!, 0), validMs);
      const exact = pos.isDaylight ? 1 : 0;
      if (exact) lamDay++; else lamNight++;
      if (Math.abs(pos.elevationDeg - DEFAULT_HORIZON_DEG) > 0.01 && lambertLat.daylight[i] !== exact) lamMismatches++;
    }
    expect(lamDay).toBeGreaterThan(500);
    expect(lamNight).toBeGreaterThan(500);
    expect(lamMismatches).toBe(0);

    // 4. Wide rotated-latlon projected grid (240 x 8, > 120 sunCols) spanning the sunrise terminator
    const rotGrid: RotatedLatLonGrid = {
      kind: 'rotated-latlon', width: 240, height: 8, earthRadiusM: 6_371_229,
      lon0: -12, lat0: -0.4, dx: 0.1, dy: 0.1, southPoleLatDeg: -45, southPoleLonDeg: 0, wrapLongitude: false
    };
    const rotLat = await buildMapDataXcLattice({
      model: 'rot', buildId: 'sun-rot', localSolarDate: '2026-03-20',
      nativeGrid: rotGrid, fineGrid: rotGrid, frames: frameMeta, provider: emptyProvider
    });
    expect(rotLat.columns).toBe(240);
    let rotDay = 0, rotNight = 0, rotMismatches = 0;
    for (let i = 0; i < rotLat.daylight.length; i++) {
      const pos = solarPosition(rotLat.lats[i]!, lonNear(rotLat.lons[i]!, 0), validMs);
      const exact = pos.isDaylight ? 1 : 0;
      if (exact) rotDay++; else rotNight++;
      if (Math.abs(pos.elevationDeg - DEFAULT_HORIZON_DEG) > 0.01 && rotLat.daylight[i] !== exact) rotMismatches++;
    }
    expect(rotDay).toBeGreaterThan(500);
    expect(rotNight).toBeGreaterThan(500);
    expect(rotMismatches).toBe(0);
  });

  it('recovers sea-level lclLandHint and firstLiftGroundM from later frames when frame 0 is unavailable', async () => {
    const nativeGrid: RegularLatLonGrid = { kind: 'regular-latlon', width: 4, height: 2, lat0: 45, lon0: 6, dx: 0.06, dy: 0.06, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const fineGrid: RegularLatLonGrid = { kind: 'regular-latlon', width: 8, height: 4, lat0: 45, lon0: 6, dx: 0.03, dy: 0.03, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const frameMeta: XcFrameMeta[] = [
      { id: 'f000', validTime: '2026-07-15T11:00:00.000Z', validMs: Date.UTC(2026, 6, 15, 11) },
      { id: 'f001', validTime: '2026-07-15T12:00:00.000Z', validMs: Date.UTC(2026, 6, 15, 12) }
    ];
    // Deliberately omit overview-terrain-m so groundM relies on firstLiftGroundM.
    const fields = [
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']!, value: 2.0 },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']!, value: 1800 },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']!, value: 3.5 },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']!, value: 0 },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']!, value: 4 },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']!, value: 100 }
    ];
    const provider: MapDataChunkProvider = {
      async readFrame(frameId) {
        return {
          version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const,
          wind: [], fine: [],
          overview: [{ stride: 1, shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }],
          lift: [{ stride: 2, shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }],
          fields: fields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }))
        };
      },
      async readSpans(fr, kind, _s, chunkBytes, spans) {
        const isF0 = fr.frame === 'f000';
        const map = new Map<number, Uint8Array>();
        for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
          if (kind === 'lift-2') {
            const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
            const side = Math.round(Math.sqrt(chunkBytes / 6));
            for (let i = 0; i < chunkBytes / 6; i++) {
              const x = i % side;
              // x=0: sea-level coastal land (ground=0); unavailable at f0, valid at f1
              // x=1: inland plateau (ground=800); unavailable at f0, valid at f1
              // x=2: ocean (ground=0); valid at both frames, no CLOUD_LAND
              // x=3: valid at f0 (ground=500) and f1 (ground=600) -> keeps first valid (500)
              let msl = 1200, agl = 1200, st = STATUS_VALID;
              if (x === 0) { if (isF0) { msl = 0; agl = 0; st = STATUS_UNAVAILABLE; } }
              else if (x === 1) { if (isF0) { msl = 0; agl = 0; st = STATUS_UNAVAILABLE; } else { msl = 2400; agl = 1600; } }
              else if (x === 3) { msl = isF0 ? 2000 : 2100; agl = 1500; }
              dv.setUint16(i * 6, encodeLift(msl), true);
              dv.setUint16(i * 6 + 2, encodeLift(agl), true);
              dv.setUint8(i * 6 + 4, st);
            }
            map.set(id, toBytePlanes(raw, 6));
          } else if (kind === 'overview-1') {
            map.set(id, encodeOverviewMode(new Float32Array(1024).fill(2), new Float32Array(1024), new Uint8Array(1024).fill(STATUS_VALID)));
          } else {
            const fd = fields.find(f => `field-${f.layer}` === kind)!;
            const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
            for (let i = 0; i < 4096; i++) {
              const x = i % 64;
              let fl = STATUS_VALID;
              if (fd.layer === 'surface-lcl-msl' && x === 0) {
                fl = isF0 ? STATUS_UNAVAILABLE : STATUS_VALID | CLOUD_LAND;
              }
              dv.setUint16(i * 3, Math.round(fd.value * fd.scale) + fd.offset, true);
              dv.setUint8(i * 3 + 2, fl);
            }
            map.set(id, toBytePlanes(raw, 3));
          }
        }
        return map;
      }
    };

    const lat = await buildMapDataXcLattice({ model: 'test', buildId: 'f0-unavail', localSolarDate: '2026-07-15', nativeGrid, fineGrid, frames: frameMeta, provider });
    expect(lat.land[0]).toBe(1);      // sea-level coastal land recovered via frame-1 CLOUD_LAND
    expect(lat.groundM[0]).toBe(0);
    expect(lat.groundM[1]).toBe(800); // groundM recovered from frame-1 lift when frame-0 lift was unavailable
    expect(lat.land[1]).toBe(1);
    expect(lat.land[2]).toBe(0);      // ocean stays non-land
    expect(lat.groundM[3]).toBe(500); // first valid frame (frame 0) preserved
  });

  it('unlocks short 28 km coarse-grid triangles via flyable adjacent cell while keeping storm-eye guard and wrapping peakM (#1672)', () => {
    const cols = 7, rows = 7, cells = cols * rows, F = 10;
    const dxM = 28_000, dyM = 28_000;
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = Date.UTC(2026, 6, 15, 8 + i);
      return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lats = Float64Array.from({ length: cells }, (_, i) => 45.0 + (3 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => 6.0 + ((i % cols) - 3) * (dxM / (111_195 * Math.cos(45.0 * Math.PI / 180))));
    const groundM = new Float32Array(cells).fill(800);
    const crestM = new Float32Array(cells).fill(2600);
    const covered = new Uint8Array(cells).fill(1);
    const land = new Uint8Array(cells).fill(1);
    const climbMps = new Float32Array(F * cells);
    const ceilingM = new Float32Array(F * cells).fill(2400);
    const windU = new Float32Array(F * cells);
    const windV = new Float32Array(F * cells);
    const hazard = new Uint8Array(F * cells);
    const unavailable = new Uint8Array(F * cells);
    const daylight = new Uint8Array(F * cells).fill(1);

    const oCell = 3 * cols + 3, eCell = 3 * cols + 4;
    crestM[oCell] = 1000;
    crestM[eCell] = 1000;
    for (let f = 2; f <= 5; f++) {
      climbMps[f * cells + oCell] = 1.6;
      climbMps[f * cells + eCell] = 1.6;
    }
    const gfsLat: XcLattice = {
      model: 'gfs', buildId: 'coarse-28km', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons, groundM, crestM, covered, land,
      ceilingM, climbMps, windU, windV, hazard, unavailable, daylight
    };
    const origin = { lat: 45.0, lon: 6.0, groundM: 800 };
    const origLoc = locateLatticePoint(gfsLat, origin.lat, origin.lon);
    const allFrames = frames.map((_, i) => i);
    // Force weak-day triMaxM = 24 km < 28 km cell spacing so zero neighbor centers fit inside triMaxM (picked.length === 0)
    const weakSolved = solveXcOpenGrid(gfsLat, XC_POLAR_PRESETS['pg-sport'], { allowWindHazard: true });
    weakSolved.dayPeakOpenM.fill(15_000);
    const graph = buildCandidateGraph(gfsLat, weakSolved, origin, origLoc, allFrames);
    expect(graph.triVertexLimit).toBeGreaterThan(1);

    const res = suggestXcRoutes(gfsLat, origin, { polar: 'pg-sport' });
    expect(res.summary.unflyableReason).toBeNull();
    expect(res.summary.maxFaiTriangleKm + res.summary.maxFlatTriangleKm).toBeGreaterThan(15);
    expect(res.summary.maxOutAndReturnKm).toBeGreaterThan(15);

    // Storm-eye guard on 28 km GFS: origin has lift, all 8-neighbors hazardous -> MUST NOT generate sub-cell triangles
    const eyeHaz = new Uint8Array(F * cells).fill(1);
    const eyeClimb = new Float32Array(F * cells);
    for (let f = 2; f <= 5; f++) {
      eyeHaz[f * cells + oCell] = 0;
      eyeClimb[f * cells + oCell] = 2.0;
    }
    const eyeLat: XcLattice = { ...gfsLat, climbMps: eyeClimb, hazard: eyeHaz };
    const eyeGraph = buildCandidateGraph(eyeLat, weakSolved, origin, origLoc, allFrames);
    expect(eyeGraph.triVertexLimit).toBe(1);
    const eyeRes = suggestXcRoutes(eyeLat, origin, { polar: 'pg-sport' });
    expect(eyeRes.routes).toHaveLength(0);
    expect(eyeRes.summary.unflyableReason).toBe('hazard');

    // peakM wraps longitude across antimeridian when wrapLongitude is true
    const wCols = 248, wRows = 5, wCells = wCols * wRows;
    const wLat0 = 80.0, wDxM = (360 / wCols) * 111_195 * Math.cos(wLat0 * Math.PI / 180), wDyM = 28_000;
    const wLats = Float64Array.from({ length: wCells }, (_, i) => wLat0 + (2 - Math.floor(i / wCols)) * (wDyM / 111_195));
    const wLons = Float64Array.from({ length: wCells }, (_, i) => -180 + (i % wCols) * (360 / wCols));
    const wLat: XcLattice = {
      model: 'gfs', buildId: 'wrap-peak', localSolarDate: '2026-07-15',
      columns: wCols, rows: wRows, dxM: wDxM, dyM: wDyM, rowInvDx: computeRowInvDx(wCols, wRows, wLats, wLons, wDxM),
      wrapLongitude: true, frames: frames.slice(0, 4), lats: wLats, lons: wLons,
      groundM: new Float32Array(wCells).fill(500), crestM: new Float32Array(wCells).fill(700),
      covered: new Uint8Array(wCells).fill(1), land: new Uint8Array(wCells).fill(1),
      ceilingM: new Float32Array(4 * wCells).fill(2400), climbMps: new Float32Array(4 * wCells).fill(2.0),
      windU: new Float32Array(4 * wCells), windV: new Float32Array(4 * wCells),
      hazard: new Uint8Array(4 * wCells), unavailable: new Uint8Array(4 * wCells),
      daylight: new Uint8Array(4 * wCells).fill(1)
    };
    const wSolved = solveXcOpenGrid(wLat, XC_POLAR_PRESETS['pg-sport'], { allowWindHazard: true });
    wSolved.dayPeakOpenM.fill(10_000);
    wSolved.dayPeakOpenM[2 * wCols + (wCols - 1)] = 80_000; // neighbor across antimeridian
    const wOrig = { lat: wLats[2 * wCols]!, lon: wLons[2 * wCols]!, groundM: 500 };
    const wGraph = buildCandidateGraph(wLat, wSolved, wOrig, locateLatticePoint(wLat, wOrig.lat, wOrig.lon), [0, 1, 2, 3]);
    expect(Math.max(...wGraph.vertices.map(v => v.distM))).toBeGreaterThan(45_000);
  });

  it('allows final-glide entry inside last 12 km of coarse GFS goal cell and keeps trajectories invariant to empty airspace (#1672)', () => {
    // 1. GFS final-glide entry: 28 km cells, Voronoi boundary at 14 km from goal (> 12 km MAX_FINAL_GLIDE_M)
    const cols = 5, rows = 3, cells = cols * rows, F = 6;
    const dxM = 28_000, dyM = 28_000;
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = Date.UTC(2026, 6, 15, 10 + i);
      return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lats = Float64Array.from({ length: cells }, (_, i) => 45.0 + (1 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => 6.0 + ((i % cols) - 1) * (dxM / (111_195 * Math.cos(45.0 * Math.PI / 180))));
    const groundM = new Float32Array(cells).fill(800);
    const crestM = new Float32Array(cells).fill(1000);
    const covered = new Uint8Array(cells).fill(1);
    const land = new Uint8Array(cells).fill(1);
    const climbMps = new Float32Array(F * cells);
    const ceilingM = new Float32Array(F * cells).fill(1000);
    const windU = new Float32Array(F * cells).fill(5.0); // tailwind helps reach goal cleanly
    const windV = new Float32Array(F * cells);
    const hazard = new Uint8Array(F * cells);
    const unavailable = new Uint8Array(F * cells);
    const daylight = new Uint8Array(F * cells).fill(1);
    const launchCell = 1 * cols + 1, goalCell = 1 * cols + 2;
    for (let f = 0; f < F; f++) {
      climbMps[f * cells + launchCell] = 2.0;
      ceilingM[f * cells + launchCell] = 2250; // enters dead-air goal cell at +1250 m above crest, arrives at ~+260 m (< 550 m, >= 120 m)
    }
    const fgLat: XcLattice = {
      model: 'gfs', buildId: 'fg-28km', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons, groundM, crestM, covered, land,
      ceilingM, climbMps, windU, windV, hazard, unavailable, daylight
    };
    const uTp = { lat: lats[launchCell]!, lon: lons[launchCell]!, groundM: 800 };
    const vTp = { lat: lats[goalCell]!, lon: lons[goalCell]!, groundM: 800 };
    const dM = distanceM(uTp, vTp);
    const fgGraph = {
      vertices: [
        { tp: uTp, fx: 1, fy: 1, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: vTp, fx: 2, fy: 1, clipped: false, distM: dM, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.of(0, dM, dM, 0),
      pairUx: Float32Array.of(0, 1, -1, 0),
      pairUy: Float32Array.of(0, 0, 0, 0)
    };
    const fgEval = createChainEvaluator(fgLat, XC_POLAR_PRESETS['pg-sport'], fgGraph, launchCell, 800, [0, 1, 2, 3, 4, 5]);
    const fgRoute = fgEval.evalChain([0, 1], 0, 'open');
    expect(fgRoute).not.toBeNull();
    expect(fgRoute!.cruxClearanceM).toBeLessThan(550);
    expect(fgRoute!.cruxClearanceM).toBeGreaterThanOrEqual(100);

    // Entering dead-air goal cell with < 550 m clearance while still > 12 km from goal MUST still be rejected
    const lowCeil = ceilingM.slice();
    for (let f = 0; f < F; f++) lowCeil[f * cells + launchCell] = 1500;
    const lowEval = createChainEvaluator({ ...fgLat, ceilingM: lowCeil }, XC_POLAR_PRESETS['pg-sport'], fgGraph, launchCell, 800, [0, 1, 2, 3, 4, 5]);
    expect(lowEval.evalChain([0, 1], 0, 'open')).toBeNull();

    // 2. Empty airspace index (500 m substeps) must produce identical trajectory to no airspace (2500 m substeps)
    const base = makeSyntheticLattice({ columns: 16, rows: 16, climbMps: 2.4, ceilingM: 2800, windU: 1.5, windV: 0 });
    const bCells = base.columns * base.rows;
    const bOrig = { lat: base.lats[8 * 16 + 8]!, lon: base.lons[8 * 16 + 8]!, groundM: 600 };
    const bLoc = locateLatticePoint(base, bOrig.lat, bOrig.lon);
    // Lower launch ceiling so glider climbs mid-leg and exercises the scaled 90 s climb budget across substeps
    for (let f = 0; f < base.frames.length; f++) base.ceilingM[f * bCells + bLoc.cell] = 1500;
    const emptyAir = { ...base, airspace: farAir() };
    const bSolved = solveXcOpenGrid(base, XC_POLAR_PRESETS['hang-glider'], { allowWindHazard: true });
    const bFrames = base.frames.map((_, i) => i);
    const bGraph = buildCandidateGraph(base, bSolved, bOrig, bLoc, bFrames);
    const evNoAir = createChainEvaluator(base, XC_POLAR_PRESETS['hang-glider'], bGraph, bLoc.cell, 600, bFrames);
    const evEmptyAir = createChainEvaluator(emptyAir, XC_POLAR_PRESETS['hang-glider'], bGraph, bLoc.cell, 600, bFrames);
    let compared = 0;
    for (let v = 1; v < Math.min(12, bGraph.vertices.length); v++) {
      const r1 = evNoAir.evalChain([0, v], 0, 'open');
      const r2 = evEmptyAir.evalChain([0, v], 0, 'open');
      if (r1) {
        compared++;
        expect(r2).toEqual(r1);
      }
    }
    expect(compared).toBeGreaterThan(3);
  });

  it('diagnoses coastal/combined/wrapped ring hazards, finds dogleg open routes, and extrapolates wingFromSpeedKmh > 50 km/h (#1672)', () => {
    // 1. Coastal hazard diagnosis (only land && covered neighbors counted) + combined rHaz + rUnav >= 60%
    const cols = 7, rows = 7, cells = cols * rows, F = 8;
    const dxM = 22_000, dyM = 22_000;
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = Date.UTC(2026, 6, 15, 9 + i);
      return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lats = Float64Array.from({ length: cells }, (_, i) => 45.0 + (3 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => 6.0 + ((i % cols) - 3) * (dxM / (111_195 * Math.cos(45.0 * Math.PI / 180))));
    const land = new Uint8Array(cells).fill(1);
    for (let r = 0; r < rows; r++) for (let c = 0; c < 3; c++) land[r * cols + c] = 0; // western 50% ocean
    const oCell = 3 * cols + 3;
    const climbMps = new Float32Array(F * cells);
    for (let f = 2; f <= 5; f++) climbMps[f * cells + oCell] = 2.0; // origin flyable, neighbors blocked
    const coastalBase: XcLattice = {
      model: 'gfs', buildId: 'coast-diag', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(500), crestM: new Float32Array(cells).fill(700),
      covered: new Uint8Array(cells).fill(1), land,
      ceilingM: new Float32Array(F * cells).fill(2200), climbMps,
      windU: new Float32Array(F * cells), windV: new Float32Array(F * cells),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      daylight: new Uint8Array(F * cells).fill(1)
    };
    const coastHaz = new Uint8Array(F * cells);
    for (let f = 0; f < F; f++) {
      for (let r = 1; r <= 5; r++) for (let c = 3; c <= 5; c++) {
        const idx = r * cols + c;
        if (idx !== oCell) coastHaz[f * cells + idx] = 1; // 14/14 land neighbors hazardous, but 14/24 = 58.3% < 60% of all cells
      }
    }
    const coastRes = suggestXcRoutes({ ...coastalBase, hazard: coastHaz }, { lat: 45.0, lon: 6.0, groundM: 500 });
    expect(coastRes.routes).toHaveLength(0);
    expect(coastRes.summary.unflyableReason).toBe('hazard');

    // Combined rHaz (6/14 = 43%) + rUnav (5/14 = 36%) = 79% >= 60% -> 'hazard'
    const mixHaz = new Uint8Array(F * cells), mixUnav = new Uint8Array(F * cells);
    let landSeen = 0;
    for (let r = 1; r <= 5; r++) for (let c = 3; c <= 5; c++) {
      const idx = r * cols + c;
      if (idx === oCell) continue;
      for (let f = 0; f < F; f++) {
        if (landSeen < 6) mixHaz[f * cells + idx] = 1;
        else if (landSeen < 11) mixUnav[f * cells + idx] = 1;
      }
      landSeen++;
    }
    const mixRes = suggestXcRoutes({ ...coastalBase, hazard: mixHaz, unavailable: mixUnav }, { lat: 45.0, lon: 6.0, groundM: 500 });
    expect(mixRes.routes).toHaveLength(0);
    expect(mixRes.summary.unflyableReason).toBe('hazard');

    // Wrapped longitude diagnose(): origin at col 0, east ocean, hazardous land wrapped across antimeridian at cols C-2, C-1
    const wCols = 10, wRows = 5, wCells = wCols * wRows;
    const wLats = Float64Array.from({ length: wCells }, (_, i) => 45.0 + (2 - Math.floor(i / wCols)) * 0.2);
    const wLons = Float64Array.from({ length: wCells }, (_, i) => -180 + (i % wCols) * (360 / wCols));
    const wLand = new Uint8Array(wCells).fill(1);
    for (let r = 0; r < wRows; r++) { wLand[r * wCols + 1] = 0; wLand[r * wCols + 2] = 0; } // ocean east of col 0
    const wHaz = new Uint8Array(F * wCells);
    for (let f = 0; f < F; f++) {
      for (let r = 0; r < wRows; r++) {
        wHaz[f * wCells + r * wCols + (wCols - 1)] = 1;
        wHaz[f * wCells + r * wCols + (wCols - 2)] = 1;
      }
    }
    const wClimb = new Float32Array(F * wCells);
    for (let f = 2; f <= 5; f++) wClimb[f * wCells + 2 * wCols] = 2.0;
    const wDiagLat: XcLattice = {
      model: 'gfs', buildId: 'wrap-diag', localSolarDate: '2026-07-15',
      columns: wCols, rows: wRows, dxM: 22_000, dyM: 22_000,
      rowInvDx: computeRowInvDx(wCols, wRows, wLats, wLons, 22_000),
      wrapLongitude: true, frames, lats: wLats, lons: wLons,
      groundM: new Float32Array(wCells).fill(500), crestM: new Float32Array(wCells).fill(700),
      covered: new Uint8Array(wCells).fill(1), land: wLand,
      ceilingM: new Float32Array(F * wCells).fill(2200), climbMps: wClimb,
      windU: new Float32Array(F * wCells), windV: new Float32Array(F * wCells),
      hazard: wHaz, unavailable: new Uint8Array(F * wCells),
      daylight: new Uint8Array(F * wCells).fill(1)
    };
    const wDiagRes = suggestXcRoutes(wDiagLat, { lat: wLats[2 * wCols]!, lon: wLons[2 * wCols]!, groundM: 500 });
    expect(wDiagRes.routes).toHaveLength(0);
    expect(wDiagRes.summary.unflyableReason).toBe('hazard');

    // 2. Dogleg 2-leg open route around an obstacle where farD <= best1LegKm * 0.88 but midD + leg2 > best1LegKm
    const dLat = makeSyntheticLattice({ columns: 25, rows: 25, climbMps: 2.2, ceilingM: 2800, windU: 0, windV: 0 });
    const dCols = dLat.columns, dRows = dLat.rows, dCells = dCols * dRows;
    const oR = 12, oC = 12;
    // Block everything outside two corridors:
    // (a) North 1-leg corridor up to ~49 km (rows 12..23, col 12) -> old prune threshold 49 * 880 = 43.1 km
    // (b) Dogleg corridor: (12,12) -> NE mid (17,15) [~25.7 km, ~30°] -> E far (13,21) [~39 km from origin, ~83°, dAz ~53°]
    //     Total 2-leg distance ~57 km > 49 km, while farD (~39 km) < 49 * 880 (43.1 km)!
    //     Direct (12,12) -> (13,21) is blocked by a hazard wall at cols 15..17, rows 10..14.
    dLat.crestM.fill(3200);
    const openCell = (r: number, c: number) => {
      if (r >= 0 && r < dRows && c >= 0 && c < dCols) dLat.crestM[r * dCols + c] = 700;
    };
    for (let r = oR; r <= 23; r++) { openCell(r, oC); openCell(r, oC - 1); } // ~49 km north 1-leg
    // Leg 1 of dogleg: (12,12) -> (17,15)
    for (let t = 0; t <= 10; t++) {
      const r = Math.round(oR + (17 - oR) * (t / 10)), c = Math.round(oC + (15 - oC) * (t / 10));
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) openCell(r + dr, c + dc);
    }
    // Leg 2 of dogleg: (17,15) -> (13,21), capped at col 21 so farD stays < 43 km
    for (let t = 0; t <= 12; t++) {
      const r = Math.round(17 + (13 - 17) * (t / 12)), c = Math.round(15 + (21 - 15) * (t / 12));
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (c + dc <= 21) openCell(r + dr, c + dc);
    }
    // Re-impose hazard wall blocking direct east flight from (12,12) to (13,21)
    for (let f = 0; f < dLat.frames.length; f++) {
      for (let r = 10; r <= 14; r++) for (let c = 15; c <= 17; c++) {
        dLat.hazard[f * dCells + r * dCols + c] = 1;
      }
    }
    const dOrig = { lat: dLat.lats[oR * dCols + oC]!, lon: dLat.lons[oR * dCols + oC]!, groundM: 600 };
    const dogRes = suggestXcRoutes(dLat, dOrig, { mode: 'open', polar: 'pg-sport' });
    const bestOpen = dogRes.routes.find(r => r.mode === 'open');
    expect(bestOpen).toBeDefined();
    expect(bestOpen!.turnpoints).toHaveLength(3);
    expect(bestOpen!.distanceKm).toBeGreaterThan(51);
    // Confirm straight-line distance to `far` is below the old 1-leg prune threshold (49 * 880 = 43.1 km)
    expect(distanceM(bestOpen!.turnpoints[0]!, bestOpen!.turnpoints[2]!)).toBeLessThan(49 * 880);

    // 3. wingFromSpeedKmh > 50 km/h smooth glideRatio -> trimSinkMps consistency (and Bullet 6b unchanged)
    const speeds = [50, 52, 55, 60, 65, 70, 75, 85];
    let prevGr = 0, prevSink = 0, prevEff = 0;
    for (const spd of speeds) {
      const w = wingFromSpeedKmh(spd);
      expect(w.trimSpeedKmh).toBe(spd);
      expect(w.glideRatio).toBeGreaterThan(prevGr);
      expect(w.glideRatio).toBeLessThanOrEqual(14.5);
      if (spd > 50) {
        expect(w.trimSinkMps).toBeCloseTo((w.trimSpeedKmh / 3.6) / w.glideRatio, 6);
      }
      expect(w.trimSinkMps).toBeGreaterThan(prevSink);
      const eff = effectiveXcAirspeedMps(w, 2.0);
      expect(eff).toBeGreaterThan(prevEff);
      prevGr = w.glideRatio;
      prevSink = w.trimSinkMps;
      prevEff = eff;
    }
    expect(wingFromSpeedKmh(65).glideRatio).toBeGreaterThan(wingFromSpeedKmh(55).glideRatio);
    expect(wingFromSpeedKmh(75).glideRatio).toBeGreaterThan(wingFromSpeedKmh(65).glideRatio);
    // Bullet 6b dropped: speed-bar sink formula remains `barFrac^2 * 0.65`
    const sport = XC_POLAR_PRESETS['pg-sport'];
    const barFrac = (2.7 - 1.1) / 3.2;
    const expectedAir = (sport.trimSpeedKmh + (sport.maxSpeedKmh - sport.trimSpeedKmh) * barFrac * 0.65) / 3.6;
    const expectedSink = sport.trimSinkMps + (sport.maxSpeedSinkMps - sport.trimSinkMps) * barFrac * barFrac * 0.65;
    expect(effectiveXcAirspeedMps(sport, 2.7)).toBeCloseTo((expectedAir * 2.7) / (2.7 + expectedSink), 6);
  });

  it('matches brute-force linear airspace scan across CSR 16x16 bins, bin edges, and multi-polygon stacks (#1681)', () => {
    const pushVar = (out: number[], v: number) => {
      let n = v >>> 0;
      while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; }
      out.push(n);
    };
    const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
    const msg = (tag: number, body: readonly number[]) => {
      const out: number[] = []; pushVar(out, tag); pushVar(out, body.length);
      for (const b of body) out.push(b);
      return out;
    };
    const strBytes = (s: string) => [...new TextEncoder().encode(s)];
    interface RawPoly { k: string; c: string; n: string; f: string; t: string; x0: number; y0: number; x1: number; y1: number }
    const rawZones: RawPoly[] = [
      // Spans negative MVT buffer into bin 0 and crosses bin boundary x=512, y=512
      { k: 'ctl', c: 'C', n: 'EDGE CTR', f: '0 ft GND', t: '5000 ft MSL', x0: -200, y0: -128, x1: 512, y1: 512 },
      // Free-flight carve-out inside EDGE CTR
      { k: 'notice', c: 'G', n: 'CARVE OUT', f: '0 ft GND', t: '4000 ft MSL', x0: 100, y0: 100, x1: 450, y1: 450 },
      // Overhanging CTA shelf spanning multiple bins and past extent=8192
      { k: 'ctl', c: 'D', n: 'HIGH CTA', f: '2200 m MSL', t: '135 FL STD', x0: 512, y0: 1024, x1: 8400, y1: 5600 },
      // Surface nogo right on a bin boundary (x=2048..2560)
      { k: 'nogo', c: 'R', n: 'R-BOUNDARY', f: '0 ft GND', t: '6000 ft MSL', x0: 2048, y0: 2048, x1: 2560, y1: 2560 },
      // Elevated nogo shelf (AGL floor) overlapping HIGH CTA
      { k: 'nogo', c: 'R', n: 'R-SHELF', f: '800 m GND', t: '3500 m MSL', x0: 2300, y0: 1800, x1: 4200, y1: 3700 },
      // Strictly outside tile extent (negative x1) — must contribute 0 bin entries
      { k: 'nogo', c: 'P', n: 'OFF-TILE', f: '0 ft GND', t: '9000 ft MSL', x0: -400, y0: 0, x1: -10, y1: 500 },
      // Small polygon straddling bin 15 corner
      { k: 'ctl', c: 'D', n: 'CORNER TMA', f: '1500 m MSL', t: '4000 m MSL', x0: 7600, y0: 7600, x1: 8192, y1: 8192 }
    ];
    const keys = ['k', 'c', 'n', 'f', 't'];
    const vals: string[] = [];
    const valIdx = (s: string) => { const i = vals.indexOf(s); if (i >= 0) return i; vals.push(s); return vals.length - 1; };
    const feats = rawZones.map(z => {
      const tags: number[] = [];
      for (const [ki, sv] of [[0, z.k], [1, z.c], [2, z.n], [3, z.f], [4, z.t]] as const) {
        pushVar(tags, ki); pushVar(tags, valIdx(sv));
      }
      const geom: number[] = [];
      pushVar(geom, (1 << 3) | 1); pushVar(geom, zz(z.x0)); pushVar(geom, zz(z.y0));
      pushVar(geom, (3 << 3) | 2);
      pushVar(geom, zz(z.x1 - z.x0)); pushVar(geom, zz(0));
      pushVar(geom, zz(0)); pushVar(geom, zz(z.y1 - z.y0));
      pushVar(geom, zz(z.x0 - z.x1)); pushVar(geom, zz(0));
      pushVar(geom, (1 << 3) | 7);
      return [...msg(18, tags), 24, 3, ...msg(34, geom)];
    });
    const layer = [
      120, 2, ...msg(10, strBytes('area')), 40, 128, 64,
      ...keys.flatMap(k => msg(26, strBytes(k))),
      ...vals.flatMap(v => msg(34, msg(10, strBytes(v)))),
      ...feats.flatMap(f => msg(18, f))
    ];
    const tx = 66, ty = 45, tileKey = tx * 128 + ty;
    const decoded = decodeAirspaceMvtTile(Uint8Array.from(msg(26, layer)));
    expect(decoded.offsets).toBeInstanceOf(Uint32Array);
    expect(decoded.offsets).toHaveLength(257);
    expect(decoded.indices).toBeInstanceOf(Uint16Array);
    expect(decoded.offsets[0]).toBe(0);
    expect(decoded.offsets[256]).toBe(decoded.indices.length);
    for (let b = 1; b < 257; b++) expect(decoded.offsets[b]!).toBeGreaterThanOrEqual(decoded.offsets[b - 1]!);

    // Brute-force tile whose every bin lists all polygons 0..N-1 (identical to linear scan)
    const nP = decoded.polys.length;
    const bruteOffsets = Uint32Array.from({ length: 257 }, (_, b) => b * nP);
    const bruteIndices = new Uint16Array(256 * nP);
    for (let b = 0; b < 256; b++) for (let i = 0; i < nP; i++) bruteIndices[b * nP + i] = i;
    const indexed = createXcAirspaceIndex(new Map([[tileKey, decoded]]));
    const linear = createXcAirspaceIndex(new Map([[tileKey, { polys: decoded.polys, offsets: bruteOffsets, indices: bruteIndices }]]));

    const tileToGeo = (px: number, py: number) => {
      const fx = tx + px / 8192, fy = ty + py / 8192;
      const lon = (fx / 128) * 360 - 180;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * fy) / 128))) * 180) / Math.PI;
      return [lat, lon] as const;
    };
    const samples = Array.from({ length: 33 }, (_, i) => i === 32 ? 8191.5 : i * 256);
    let hitFinite = 0, hitBlocked = 0, hitInf = 0;
    for (const py of samples) {
      for (const px of samples) {
        const [lat, lon] = tileToGeo(px, py);
        for (const g of [400, 1100]) {
          const got = indexed.maxAltitudeM(lat, lon, g);
          const want = linear.maxAltitudeM(lat, lon, g);
          expect(got).toBe(want);
          if (got === -Infinity) hitBlocked++;
          else if (Number.isFinite(got)) hitFinite++;
          else hitInf++;
        }
      }
    }
    expect(hitBlocked).toBeGreaterThan(10);
    expect(hitFinite).toBeGreaterThan(50);
    expect(hitInf).toBeGreaterThan(50);
  });

  it('catches a thin airspace strip mid-step and matches exact frame timing with O(1) frame cursor (#1681)', () => {
    // 1. Multi-frame leg with non-uniform frame spacing (1h + 3h) + mid-leg trailing hazard at frame 3
    const cols = 12, rows = 5, cells = cols * rows, F = 5;
    const dxM = 12_000, dyM = 12_000;
    const baseMs = Date.UTC(2026, 6, 15, 9, 0);
    const frameOffsetsH = [0, 1, 2, 5, 8];
    const frames: XcFrameMeta[] = frameOffsetsH.map((h, i) => {
      const validMs = baseMs + h * 3_600_000;
      return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lats = Float64Array.from({ length: cells }, (_, i) => 45.0 + (2 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => 6.0 + (i % cols) * (dxM / (111_195 * Math.cos(45 * Math.PI / 180))));
    const lat: XcLattice = {
      model: 'test', buildId: 'cursor', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(500), crestM: new Float32Array(cells).fill(700),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(2600), climbMps: new Float32Array(F * cells).fill(2.0),
      windU: new Float32Array(F * cells).fill(0), windV: new Float32Array(F * cells).fill(0),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      daylight: new Uint8Array(F * cells).fill(1, 0, (F - 1) * cells)
    };
    const uCell = 2 * cols + 1, vCell = 2 * cols + 9;
    const uTp = { lat: lats[uCell]!, lon: lons[uCell]!, groundM: 500 };
    const vTp = { lat: lats[vCell]!, lon: lons[vCell]!, groundM: 500 };
    const dM = distanceM(uTp, vTp);
    const graph = {
      vertices: [
        { tp: uTp, fx: 1, fy: 2, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: vTp, fx: 9, fy: 2, clipped: false, distM: dM, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.of(0, dM, dM, 0),
      pairUx: Float32Array.of(0, 1, -1, 0),
      pairUy: Float32Array.of(0, 0, 0, 0)
    };
    const evClear = createChainEvaluator(lat, XC_POLAR_PRESETS['pg-sport'], graph, uCell, 500, [0, 1, 2, 3, 4]);
    const clearRoute = evClear.evalChain([0, 1], 0, 'open');
    expect(clearRoute).not.toBeNull();
    // Leg takes ~2.7-3.5h, crossing from frame 0 -> 1 -> 2 -> trailing interval (f2, f3]
    expect(Date.parse(clearRoute!.arrivalTime)).toBeGreaterThan(frames[2]!.validMs);

    // Put a hazard on goal cell ONLY in frame 3 (trailing interval (f2, f3]): cursor MUST catch it!
    const hazAtF3 = lat.hazard.slice();
    hazAtF3[3 * cells + vCell] = 1;
    const evHaz = createChainEvaluator({ ...lat, hazard: hazAtF3 }, XC_POLAR_PRESETS['pg-sport'], graph, uCell, 500, [0, 1, 2, 3, 4]);
    expect(evHaz.evalChain([0, 1], 0, 'open')).toBeNull();

    // 2. A surface strip between the 2500 m and 3000 m step ends blocks the leg: the leg trace finds it.
    const midBarrierM = 2750;
    const barrierLon = uTp.lon + (vTp.lon - uTp.lon) * (midBarrierM / dM);
    const halfBandDeg = 80 / (111_195 * Math.cos(45 * Math.PI / 180)); // ±80 m wide -> misses 2500 m & 3000 m, hits 2750 m!
    const midOnlyAir = boxAir([limitBox(uTp.lat - 1, uTp.lat + 1, barrierLon - halfBandDeg, barrierLon + halfBandDeg, '0 ft GND')]);
    const evAir = createChainEvaluator({ ...lat, airspace: midOnlyAir }, XC_POLAR_PRESETS['pg-sport'], graph, uCell, 500, [0, 1, 2, 3, 4]);
    expect(evAir.evalChain([0, 1], 0, 'open')).toBeNull();
  });

  it('matches analytical regular-latlon metric basis, continuous polar rowInvDx, and exact 2D separable convective dilation (#1681)', async () => {
    // 1. Polar continuity of computeRowInvDx at ±90° (no discontinuous jump to fallbackDxM)
    const pCols = 16, pRows = 7;
    const pLatVals = [90, 89.75, 89.5, 45, 0, -89.75, -90];
    const pLats = new Float64Array(pCols * pRows), pLons = new Float64Array(pCols * pRows);
    for (let r = 0; r < pRows; r++) {
      for (let c = 0; c < pCols; c++) {
        pLats[r * pCols + c] = pLatVals[r]!;
        pLons[r * pCols + c] = -180 + c * (360 / pCols);
      }
    }
    const rInv = computeRowInvDx(pCols, pRows, pLats, pLons, 27_798);
    expect(Math.abs(rInv[0]!)).toBeCloseTo(1 / 50, 6);
    expect(Math.abs(rInv[pRows - 1]!)).toBeCloseTo(1 / 50, 6);
    expect(Math.abs(rInv[0]!)).toBeGreaterThanOrEqual(Math.abs(rInv[1]!));
    expect(Math.abs(rInv[1]!)).toBeGreaterThan(Math.abs(rInv[2]!));
    expect(Math.abs(rInv[2]!)).toBeGreaterThan(Math.abs(rInv[3]!));

    // 2. Analytical regular-latlon basis + separable convective dilation parity vs brute-force 2D box
    // Test both GFS-like 0.25° non-wrapping grid at 45°N (verifying Math.round reduces ±39.3 km overshoot to ±19.7 km)
    // AND wrapping high-latitude/polar grid (verifying dateline wrap + full-row polar radC).
    const buildDilated = async (opts: {
      cols: number; rows: number; lat0: number; lon0: number; dx: number; dy: number;
      wrapLongitude: boolean; stormCells: readonly (readonly [number, number])[];
    }) => {
      const nativeGrid = {
        kind: 'regular-latlon' as const, width: opts.cols, height: opts.rows,
        lat0: opts.lat0, lon0: opts.lon0, dx: opts.dx, dy: opts.dy,
        earthRadiusM: 6_371_008.8, wrapLongitude: opts.wrapLongitude
      };
      const stormSet = new Set(opts.stormCells.map(([c, r]) => `${c},${r}`));
      const frameMeta: XcFrameMeta[] = [{ id: 'f001', validTime: '2026-07-15T12:00:00.000Z', validMs: Date.parse('2026-07-15T12:00:00.000Z') }];
      const fields = [
        ['overview-terrain-m', 600], ['thermal-velocity', 2.0], ['surface-lcl-msl', 2800],
        ['star-rating', 4], ['precip-rate', 0], ['wind-gust-10m', 15.3], ['cape-jkg', 250]
      ].map(([layer, value]) => {
        const enc = FIELD_ENCODINGS[layer as keyof typeof FIELD_ENCODINGS] ?? OVERVIEW_TERRAIN_ENCODING;
        return { layer: layer as string, value: value as number, scale: enc.scale, offset: enc.offset };
      });
      const provider: MapDataChunkProvider = {
        async readFrame(frameId) {
          return {
            version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const,
            wind: [], fine: [],
            overview: [{ stride: 1, shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }],
            lift: [{ stride: 1, shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }],
            fields: fields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: [{ count: 1, bytes: 1, sha256: 'a', indexSha256: 'b' }] }))
          };
        },
        async readSpans(_fr, kind, _s, chunkBytes, spans) {
          const map = new Map<number, Uint8Array>();
          for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
            if (kind === 'lift-1') {
              const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
              for (let i = 0; i < 1024; i++) {
                dv.setUint16(i * 6, encodeLift(2600), true);
                dv.setUint16(i * 6 + 2, encodeLift(2000), true);
                dv.setUint8(i * 6 + 4, STATUS_VALID);
              }
              map.set(id, toBytePlanes(raw, 6));
            } else if (kind === 'overview-1') {
              map.set(id, encodeOverviewMode(new Float32Array(1024).fill(3), new Float32Array(1024), new Uint8Array(1024).fill(STATUS_VALID)));
            } else {
              const fd = fields.find(f => `field-${f.layer}` === kind)!;
              const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
              for (let i = 0; i < 4096; i++) {
                const x = i % 64, y = (i / 64) | 0;
                const isStorm = fd.layer === 'precip-rate' && stormSet.has(`${x},${y}`);
                const val = isStorm ? 5 : fd.value;
                const fl = isStorm ? (STATUS_VALID | (1 << PRECIP_STORM_SHIFT)) : STATUS_VALID;
                dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
                dv.setUint8(i * 3 + 2, fl);
              }
              map.set(id, toBytePlanes(raw, 3));
            }
          }
          return map;
        }
      };
      return buildMapDataXcLattice({ model: 'gfs', buildId: 'dil', localSolarDate: '2026-07-15', nativeGrid, fineGrid: nativeGrid, frames: frameMeta, provider, targetStepM: 1000 });
    };

    // 2a. GFS 0.25° at 45°N (dx ≈ 19.66 km, dy ≈ 27.8 km -> radC = Math.ceil(21/19.66) = 2, radR = Math.ceil(21/27.8) = 1)
    const gfsLat = await buildDilated({ cols: 9, rows: 7, lat0: 45.75, lon0: 5.0, dx: 0.25, dy: -0.25, wrapLongitude: false, stormCells: [[4, 3]] });
    // Analytical regular-latlon metricBasis matches projected getLatticeMetricBasis within 1e-6
    const projectedBasis = getLatticeMetricBasis({ ...gfsLat, metricBasis: undefined });
    for (let i = 0; i < gfsLat.columns * gfsLat.rows; i++) {
      expect(Math.abs(gfsLat.metricBasis!.dFxEast[i]! - projectedBasis.dFxEast[i]!)).toBeLessThan(1e-10);
      expect(Math.abs(gfsLat.metricBasis!.dFyNorth[i]! - projectedBasis.dFyNorth[i]!)).toBeLessThan(1e-10);
      expect(gfsLat.metricBasis!.dFyEast[i]).toBe(0);
      expect(gfsLat.metricBasis!.dFxNorth[i]).toBe(0);
    }
    // Cells (5,3) (19.7 km) and (6,3) (39.3 km, ceil conservative cover) stay hard; cell (7,3) (59.0 km) relaxes!
    expect(gfsLat.windOnlyHazard![3 * 9 + 5]).toBe(0);
    expect(gfsLat.windOnlyHazard![3 * 9 + 6]).toBe(0);
    expect(gfsLat.windOnlyHazard![3 * 9 + 7]).toBe(1);
    expect(gfsLat.windOnlyHazard![4 * 9 + 4]).toBe(0);
    expect(gfsLat.windOnlyHazard![5 * 9 + 4]).toBe(1);

    // 2b. Wrapping grid spanning pole (90°N) down to 85°N with storm at col 0 (dateline wrap + full-row polar radC)
    const wrapLat = await buildDilated({ cols: 16, rows: 5, lat0: 90, lon0: -180, dx: 22.5, dy: -0.25, wrapLongitude: true, stormCells: [[0, 1], [15, 4]] });
    const checkParity = (L: XcLattice, storms: readonly (readonly [number, number])[]) => {
      const C = L.columns, R = L.rows;
      const conv = new Uint8Array(C * R);
      for (const [c, r] of storms) conv[r * C + c] = 1;
      const radR = Math.max(1, Math.ceil(21_000 / Math.max(500, L.dyM)));
      const maxRadC = L.wrapLongitude ? C >> 1 : Math.max(0, C - 1);
      for (let r = 0; r < R; r++) {
        const radC = Math.min(maxRadC, Math.max(1, Math.ceil(21_000 * Math.abs(L.rowInvDx[r]!))));
        for (let c = 0; c < C; c++) {
          let near = false;
          for (let nr = Math.max(0, r - radR); nr <= Math.min(R - 1, r + radR) && !near; nr++) {
            for (let dc = -radC; dc <= radC; dc++) {
              const nc = L.wrapLongitude ? ((c + dc) % C + C) % C : c + dc;
              if (nc >= 0 && nc < C && conv[nr * C + nc]) { near = true; break; }
            }
          }
          expect(L.windOnlyHazard![r * C + c]).toBe(near ? 0 : 1);
        }
      }
    };
    checkParity(gfsLat, [[4, 3]]);
    checkParity(wrapLat, [[0, 1], [15, 4]]);
    // Polar row 0 (lat = 90°) has radC = maxRadC -> storm at (0,1) dilates across the entire polar row!
    for (let c = 0; c < 16; c++) expect(wrapLat.windOnlyHazard![c]).toBe(0);
  });

  it('fixes MATZ tag s, per-ctl carve-outs, AGL groundM, shelf descent, flank launch gating, negative elevation, and MVT edge cases (#1587)', () => {
    const pushVar = (out: number[], v: number) => {
      let n = v >>> 0;
      while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; }
      out.push(n);
    };
    const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
    const msg = (tag: number, body: readonly number[]) => {
      const out: number[] = []; pushVar(out, tag); pushVar(out, body.length);
      for (const b of body) out.push(b);
      return out;
    };
    const strBytes = (s: string) => [...new TextEncoder().encode(s)];
    interface ZoneSpec {
      readonly k: string; readonly c: string; readonly n: string; readonly s?: string;
      readonly f: string; readonly t: string;
      readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number;
    }
    const encodeTile = (zones: readonly ZoneSpec[], extent?: number): Uint8Array => {
      const keys = ['k', 'c', 'n', 'f', 't', 's'];
      const vals: string[] = [];
      const valIdx = (s: string) => { const i = vals.indexOf(s); if (i >= 0) return i; vals.push(s); return vals.length - 1; };
      const feats = zones.map(z => {
        const pairs: [number, string][] = [[0, z.k], [1, z.c], [2, z.n], [3, z.f], [4, z.t]];
        if (z.s !== undefined) pairs.push([5, z.s]);
        const tags: number[] = [];
        for (const [ki, sv] of pairs) { pushVar(tags, ki); pushVar(tags, valIdx(sv)); }
        const geom: number[] = [];
        pushVar(geom, (1 << 3) | 1); pushVar(geom, zz(z.x0)); pushVar(geom, zz(z.y0));
        pushVar(geom, (3 << 3) | 2);
        pushVar(geom, zz(z.x1 - z.x0)); pushVar(geom, zz(0));
        pushVar(geom, zz(0)); pushVar(geom, zz(z.y1 - z.y0));
        pushVar(geom, zz(z.x0 - z.x1)); pushVar(geom, zz(0));
        pushVar(geom, (1 << 3) | 7);
        return [...msg(18, tags), 24, 3, ...msg(34, geom)];
      });
      const extField: number[] = [];
      if (extent !== undefined) { pushVar(extField, 40); pushVar(extField, extent); }
      const layer = [
        120, 2, ...msg(10, strBytes('area')), ...extField,
        ...keys.flatMap(k => msg(26, strBytes(k))),
        ...vals.flatMap(v => msg(34, msg(10, strBytes(v)))),
        ...feats.flatMap(f => msg(18, f))
      ];
      return Uint8Array.from(msg(26, layer));
    };
    const tileToGeo = (tx: number, ty: number, px: number, py: number) => {
      const fx = tx + px / 8192, fy = ty + py / 8192;
      const lon = (fx / 128) * 360 - 180;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * fy) / 128))) * 180) / Math.PI;
      return [lat, lon] as const;
    };
    const tx = 66, ty = 45, tileKey = tx * 128 + ty;
    const [midLat, midLon] = tileToGeo(tx, ty, 4096, 4096);
    const makeIdx = (zones: readonly ZoneSpec[], extent?: number) =>
      createXcAirspaceIndex(new Map([[tileKey, decodeAirspaceMvtTile(encodeTile(zones, extent))]]));

    // 1. `hasFreeCarveout` is true ONLY when a `free` carve-out actively caps a surface `ctl` without a lower TMA, `nogo`, or un-carved `ctl`
    const waveIdx = makeIdx([
      { k: 'ctl', c: 'C', n: 'NZA756, QUEENSTOWN, CTR', f: '0 ft GND', t: '7500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 },
      { k: 'notice', c: 'G', n: 'NZG755, CORONET PEAK', f: '0 ft GND', t: '5500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 },
      { k: 'notice', c: 'G', n: 'SOUTHERN ALPS WAVE', f: '0 ft GND', t: '12000 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(waveIdx.maxAltitudeM(midLat, midLon, 1130)).toBeCloseTo(5500 * 0.3048 - 30, 1);
    expect(waveIdx.hasFreeCarveout!(midLat, midLon, 1130)).toBe(true);
    const lowerTmaOverCarveIdx = makeIdx([
      { k: 'ctl', c: 'C', n: 'CTR', f: '0 ft GND', t: '7500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 },
      { k: 'notice', c: 'G', n: 'GLIDING', f: '0 ft GND', t: '5500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 },
      { k: 'ctl', c: 'C', n: 'LOWER TMA', f: '5000 ft MSL', t: '8500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(lowerTmaOverCarveIdx.hasFreeCarveout!(midLat, midLon, 1130)).toBe(false);
    const nogoOverCarveIdx = makeIdx([
      { k: 'ctl', c: 'C', n: 'CTR', f: '0 ft GND', t: '7500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 },
      { k: 'notice', c: 'G', n: 'GLIDING', f: '0 ft GND', t: '5500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 },
      { k: 'nogo', c: 'P', n: 'PROHIBITED', f: '0 ft GND', t: '5000 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(nogoOverCarveIdx.hasFreeCarveout!(midLat, midLon, 1130)).toBe(false);
    const uncarvedCtlIdx = makeIdx([
      { k: 'ctl', c: 'C', n: 'CTR A', f: '0 ft GND', t: '7500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 },
      { k: 'notice', c: 'G', n: 'GLIDING', f: '0 ft GND', t: '5500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 },
      { k: 'ctl', c: 'D', n: 'CTR B', f: '0 ft GND', t: '4500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(uncarvedCtlIdx.hasFreeCarveout!(midLat, midLon, 1130)).toBe(false);

    // 3. AGL `1500 ft GND` TMA over 700 m valley / 2200 m ridge caps at ~1127 m (not 2627 m),
    //    valley MSL CTR (`ceilM < crestM`) is never skipped, and lower gliding carve-out stays active when `crestM > carveOutCeilM`
    const aglIdx = makeIdx([
      { k: 'ctl', c: 'C', n: 'VALLEY TMA', f: '1500 ft GND', t: '6500 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    const aglCap = aglIdx.maxAltitudeM(midLat, midLon, 700);
    expect(aglCap).toBeCloseTo(700 + 1500 * 0.3048 - 30, 1);
    expect(aglCap).toBeLessThan(1200);
    const valleyLat = makeSyntheticLattice({ columns: 9, rows: 9, lat0: midLat, lon0: midLon, climbMps: 2.2, ceilingM: 3200, windU: 0, windV: 0 });
    valleyLat.groundM.fill(700);
    valleyLat.crestM.fill(2200);
    // With `groundM = 700` passed into airspace, `1500 ft GND` TMA caps at ~1127 m < crestM (2200) -> every cell is unflyable
    const aglSolved = prepareSolvedLattice({ ...valleyLat, airspace: aglIdx }, XC_POLAR_PRESETS['pg-sport']);
    expect(aglSolved.covered.every(v => v === 0)).toBe(true);
    // Valley MSL CTR (`0–1800 m MSL`) with `ceilM (1800) < crestM (2200)` must block when evaluated at `groundM = 700`, NOT be skipped!
    const valleyCtrIdx = makeIdx([
      { k: 'ctl', c: 'D', n: 'VALLEY CTR', f: '0 ft GND', t: '1800 m MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(valleyCtrIdx.maxAltitudeM(midLat, midLon, 700)).toBe(-Infinity);
    const ctrSolved = prepareSolvedLattice({ ...valleyLat, airspace: valleyCtrIdx }, XC_POLAR_PRESETS['pg-sport']);
    expect(ctrSolved.covered.every(v => v === 0)).toBe(true);
    // Lower gliding carve-out (`0–5500 ft = 1676 m`) inside CTR (`0–7500 ft`) stays active at `groundM = 950` even when `crestM = 2000`
    expect(waveIdx.maxAltitudeM(midLat, midLon, 950)).toBeCloseTo(5500 * 0.3048 - 30, 1);

    // 4. Overhanging `3400 m -> 1800 m` TMA shelf charges controlled descent time rather than teleporting in 0 s,
    //    and rejects on deadline, hazard during descent, or terrain clearance failure
    // Four flying hours, then a night frame (#2323).
    const cols = 10, rows = 5, cells = cols * rows, F = 5;
    const dxM = 7000, dyM = 7000, baseMs = Date.UTC(2026, 6, 15, 11, 0);
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = baseMs + i * 3_600_000;
      return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lats = Float64Array.from({ length: cells }, (_, i) => 45.0 + (2 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => 6.0 + (i % cols) * (dxM / (111_195 * Math.cos(45 * Math.PI / 180))));
    const shelfLat: XcLattice = {
      model: 'test', buildId: 'shelf', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(1200), crestM: new Float32Array(cells).fill(1400),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(3400), climbMps: new Float32Array(F * cells).fill(2.5),
      windU: new Float32Array(F * cells).fill(0), windV: new Float32Array(F * cells).fill(0),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      daylight: new Uint8Array(F * cells).fill(1, 0, (F - 1) * cells)
    };
    const uCell = 2 * cols + 1, vCell = 2 * cols + 5; // 4 * 7 km = 28 km leg
    const uTp = { lat: lats[uCell]!, lon: lons[uCell]!, groundM: 1200 };
    const vTp = { lat: lats[vCell]!, lon: lons[vCell]!, groundM: 1200 };
    const legDistM = distanceM(uTp, vTp);
    const shelfGraph = {
      vertices: [
        { tp: uTp, fx: 1, fy: 2, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: vTp, fx: 5, fy: 2, clipped: false, distM: legDistM, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.of(0, legDistM, legDistM, 0),
      pairUx: Float32Array.of(0, 1, -1, 0),
      pairUy: Float32Array.of(0, 0, 0, 0)
    };
    const shelfMidLon = 0.5 * (uTp.lon + vTp.lon);
    // A TMA from 1,830 m MSL over the east half of the leg: 1,800 m after the 30 m buffer.
    const tmaAir = boxAir([limitBox(44, 46, shelfMidLon, 8, '1830 m MSL')]);
    const sport = XC_POLAR_PRESETS['pg-sport'];
    const clearEv = createChainEvaluator({ ...shelfLat, airspace: farAir() }, sport, shelfGraph, uCell, 1200, [0, 1, 2, 3]);
    const tmaEv = createChainEvaluator(
      { ...shelfLat, airspace: tmaAir },
      sport, shelfGraph, uCell, 1200, [0, 1, 2, 3]
    );
    const rClear = clearEv.evalChain([0, 1], 0, 'open')!;
    const rTma = tmaEv.evalChain([0, 1], 0, 'open')!;
    expect(rClear).not.toBeNull();
    expect(rTma).not.toBeNull();
    const expectedDescSec = (3400 - 1800) / sport.maxSpeedSinkMps;
    const deltaSec = (Date.parse(rTma.arrivalTime) - Date.parse(rClear.arrivalTime)) / 1000;
    expect(deltaSec).toBeGreaterThanOrEqual(expectedDescSec - 15);
    // Tight deadline: daylight ends at f1, so flight ends at f2. The clear leg lands 10 min before that and the +12.7 min descent after it.
    const tightLat: XcLattice = { ...shelfLat, frames: frames.slice(0, 3), daylight: shelfLat.daylight.slice().fill(0, 2 * cells) };
    const clearDurMs = Date.parse(rClear.arrivalTime) - baseMs;
    const tightOffMs = Math.max(60_000, Math.round(6_600_000 - clearDurMs));
    const tightClear = createChainEvaluator({ ...tightLat, airspace: farAir() }, sport, shelfGraph, uCell, 1200, [0, 1]);
    const tightTma = createChainEvaluator(
      { ...tightLat, airspace: tmaAir },
      sport, shelfGraph, uCell, 1200, [0, 1]
    );
    expect(tightClear.evalChain([0, 1], 0, 'open', tightOffMs)).not.toBeNull();
    expect(tightTma.evalChain([0, 1], 0, 'open', tightOffMs)).toBeNull();
    // Hazard arriving strictly during the descent interval (f2 covers (f1, f2]) rejects TMA leg while clear leg passes before f1
    const descHaz = shelfLat.hazard.slice();
    const midCell = 2 * cols + 3;
    descHaz[2 * cells + midCell] = 1;
    const hazClear = createChainEvaluator(
      { ...shelfLat, hazard: descHaz, airspace: farAir() },
      sport, shelfGraph, uCell, 1200, [0, 1, 2, 3]
    );
    const hazTma = createChainEvaluator(
      { ...shelfLat, hazard: descHaz, airspace: tmaAir },
      sport, shelfGraph, uCell, 1200, [0, 1, 2, 3]
    );
    expect(hazClear.evalChain([0, 1], 0, 'open', 300_000)).not.toBeNull();
    expect(hazTma.evalChain([0, 1], 0, 'open', 300_000)).toBeNull();
    // Terrain clearance violation (`airMax = 1550 m < crest 1400 + 180`) rejects the leg
    const lowShelfEv = createChainEvaluator(
      { ...shelfLat, airspace: boxAir([limitBox(44, 46, shelfMidLon, 8, '1580 m MSL')]) },
      sport, shelfGraph, uCell, 1200, [0, 1, 2, 3]
    );
    expect(lowShelfEv.evalChain([0, 1], 0, 'open')).toBeNull();

    // Two legs end at one turnpoint. Only the direct one meets the no-go band.
    const viaCell = 4 * cols + 3, viaTp = { lat: lats[viaCell]!, lon: lons[viaCell]!, groundM: 1200 };
    const around = [...shelfGraph.vertices, { tp: viaTp, fx: 3, fy: 4, clipped: false, distM: distanceM(uTp, viaTp), azDeg: 135, score: 1 }];
    const pairs = around.flatMap(a => around.map(b => ({ m: distanceM(a.tp, b.tp), deg: bearingDeg(a.tp, b.tp) * Math.PI / 180 })));
    const aroundGraph = {
      vertices: around,
      pairDistM: Float64Array.from(pairs, p => p.m), pairUx: Float32Array.from(pairs, p => Math.sin(p.deg)), pairUy: Float32Array.from(pairs, p => Math.cos(p.deg))
    };
    for (const order of [[[0, 1], [0, 2, 1]], [[0, 2, 1], [0, 1]]]) {
      const band = createChainEvaluator(
        { ...shelfLat, airspace: boxAir([limitBox(lats[3 * cols]!, 46, shelfMidLon - 0.03, shelfMidLon + 0.03, '0 ft GND')]) },
        sport, aroundGraph, uCell, 1200, [0, 1, 2, 3]
      );
      expect(order.map(chain => band.evalChain(chain, 0, 'open') !== null)).toEqual(order.map(chain => chain.length === 3));
    }

    // A 1,750 m shelf over a 1,400 m crest leaves 320 m after the buffer. One 500 m glide costs 52 m.
    const shelf = (from = 6600, to = 6900, cap = 1720) => {
      const west = uTp.lon + (vTp.lon - uTp.lon) * from / legDistM;
      const east = uTp.lon + (vTp.lon - uTp.lon) * to / legDistM;
      return boxAir([limitBox(44, 46, west, east, `${cap + 30} m MSL`)]);
    };
    const across = (change: Partial<XcLattice> = {}) => createChainEvaluator(
      { ...shelfLat, airspace: shelf(), ...change }, sport, shelfGraph, uCell, 1200, [0, 1, 2, 3]
    ).evalChain([0, 1], 0, 'open');
    expect(across()).toMatchObject({ cruxClearanceM: 268, distanceKm: 28 });
    expect(across({ airspace: shelf(6600, 7900) })).toBeNull();
    expect(across({ airspace: shelf(6600, 6900, 1700) })).toBeNull();
    // 160 m over the crest at the end of the leg is too low for a turn and enough for a goal, also after the turn was refused.
    const lowEnd = createChainEvaluator({ ...shelfLat, airspace: shelf(27_700, 27_900, 1560) }, sport, aroundGraph, uCell, 1200, [0, 1, 2, 3]);
    expect([[0, 1, 2], [0, 1]].map(chain => lowEnd.evalChain(chain, 0, 'open') !== null)).toEqual([false, true]);
    // Surface gusts of 30 m/s stop a landing. A turn high above them stands.
    const gusty = new Uint8Array(F * cells), gustQ = new Uint8Array(F * cells);
    for (let f = 0; f < F; f++) { gusty[f * cells + vCell] = 1; gustQ[f * cells + vCell] = 30 * 4; }
    const gusts = createChainEvaluator({ ...shelfLat, hazard: gusty, windOnlyHazard: gusty, windTermQ: gustQ }, sport, aroundGraph, uCell, 1200, [0, 1, 2, 3]);
    expect([[0, 1], [0, 1, 2]].map(chain => gusts.evalChain(chain, 0, 'open') !== null)).toEqual([false, true]);
    expect(across({ windU: shelfLat.windU.slice().fill(-5) })).toBeNull();
    const overShelf = uCell + 1;
    for (const [field, value] of [['climbMps', 0], ['ceilingM', 1749], ['hazard', 1], ['unavailable', 1], ['daylight', 0]] as const) {
      const changed = shelfLat[field].slice();
      for (let f = 0; f < F; f++) changed[f * cells + overShelf] = value;
      expect(across({ [field]: changed }), field).toBeNull();
    }
    const water = shelfLat.land.slice();
    water[overShelf] = 0;
    expect(across({ land: water })).toBeNull();
    // A lower valley after the shelf restores terrain clearance but still needs lift before the next glide.
    const valley = shelfLat.crestM.slice(), noLift = shelfLat.climbMps.slice();
    valley[midCell] = 1000;
    for (let f = 0; f < F; f++) noLift[f * cells + midCell] = 0;
    const edge = { airspace: shelf(10_100, 10_400), groundM: valley, crestM: valley };
    expect(across(edge)).not.toBeNull();
    expect(across({ ...edge, climbMps: noLift })).toBeNull();
    const turn = createChainEvaluator({ ...shelfLat, airspace: shelf(27_600, 27_900) }, sport, shelfGraph, uCell, 1200, [0, 1, 2, 3]);
    expect(turn.evalChain([0, 1], 0, 'open')).not.toBeNull();
    expect(turn.evalChain([0, 1, 0], 0, 'oar')).toBeNull();
    expect(turn.isLeg1Blocked(0, 1)).toBe(true);
    const corridor = { ...shelfLat, airspace: shelf(), covered: new Uint8Array(cells).fill(1, uCell, uCell + 9) };
    expect(suggestXcRoutes(corridor, uTp, { mode: 'open', polar: 'pg-sport' }).summary.maxOpenKm).toBe(56);

    // 5. Normal 1700 m TMA over 2200 m origin `crestM` on enclosed > lGnd + 150 terrain must NOT enable `carveoutFlank`,
    //    whereas open valley flank (`crestM <= lGnd + 150`) flies out on the open valley hemisphere (`topoFlank`)
    const normalTmaIdx = makeIdx([
      { k: 'ctl', c: 'C', n: 'NORMAL TMA', f: '1700 m MSL', t: '3000 m MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(normalTmaIdx.hasFreeCarveout!(midLat, midLon, 1100)).toBe(false);
    const flankLat = makeSyntheticLattice({ columns: 9, rows: 9, lat0: midLat, lon0: midLon, climbMps: 2.3, ceilingM: 2800, windU: 0, windV: 0 });
    flankLat.groundM.fill(1100);
    flankLat.crestM.fill(1300);
    const oFlank = locateLatticePoint(flankLat, midLat, midLon).cell;
    flankLat.crestM[oFlank] = 2200;
    const underTma = suggestXcRoutes({ ...flankLat, airspace: normalTmaIdx }, { lat: midLat, lon: midLon, groundM: 1100 });
    expect(underTma.routes).toHaveLength(0);
    expect(underTma.summary.unflyableReason).toBe('hazard');
    // Conversely, an active `free` carve-out at launch DOES enable `carveoutFlank` over `crestM = 2200` even on enclosed `1300 m` hills
    const freeLaunchIdx = makeIdx([
      { k: 'ctl', c: 'C', n: 'LOCAL CTR', f: '0 ft GND', t: '8500 ft MSL', x0: 3600, y0: 3600, x1: 4592, y1: 4592 },
      { k: 'notice', c: 'G', n: 'LOCAL GLIDING', f: '0 ft GND', t: '5800 ft MSL', x0: 3600, y0: 3600, x1: 4592, y1: 4592 }
    ], 8192);
    expect(freeLaunchIdx.hasFreeCarveout!(midLat, midLon, 1100)).toBe(true);
    const underFree = suggestXcRoutes({ ...flankLat, airspace: freeLaunchIdx }, { lat: midLat, lon: midLon, groundM: 1100 });
    expect(underFree.routes.length).toBeGreaterThan(0);
    // Out-of-range `origin.groundM` clamped to `[groundM - 500, crestM + 500]`
    const clampLat = makeSyntheticLattice({ columns: 9, rows: 9, lat0: midLat, lon0: midLon, climbMps: 2.2, ceilingM: 2800, windU: 0, windV: 0 });
    clampLat.groundM.fill(700);
    clampLat.crestM.fill(1200);
    const hiClamped = suggestXcRoutes(clampLat, { lat: midLat, lon: midLon, groundM: 4000 });
    expect(hiClamped.origin.groundM).toBe(1700);
    const loClamped = suggestXcRoutes(clampLat, { lat: midLat, lon: midLon, groundM: -1000 });
    expect(loClamped.origin.groundM).toBe(200);

    // 6. Negative elevation (`groundM = -400 m`, Dead Sea) inside PROHIBITED returns `-Infinity` and 0 routes; AGL shelf stays negative MSL
    const deadSeaProhib = makeIdx([
      { k: 'nogo', c: 'P', n: 'LL-P1 DEAD SEA', f: '0 ft GND', t: '5000 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(deadSeaProhib.maxAltitudeM(midLat, midLon, -400)).toBe(-Infinity);
    const deadSeaLat = makeSyntheticLattice({ columns: 9, rows: 9, lat0: midLat, lon0: midLon, climbMps: 2.2, ceilingM: 1800, windU: 0, windV: 0 });
    deadSeaLat.groundM.fill(-400);
    deadSeaLat.crestM.fill(-350);
    const deadSeaRes = suggestXcRoutes({ ...deadSeaLat, airspace: deadSeaProhib }, { lat: midLat, lon: midLon, groundM: -400 });
    expect(deadSeaRes.routes).toHaveLength(0);
    expect(deadSeaRes.summary.unflyableReason).toBe('hazard');
    const deadSeaAgl = makeIdx([
      { k: 'ctl', c: 'C', n: 'LOW AGL TMA', f: '500 ft GND', t: '5000 ft MSL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(deadSeaAgl.maxAltitudeM(midLat, midLon, -400)).toBeCloseTo(-400 + 500 * 0.3048 - 30, 1);

    // 7. Large buffered Int32 coords (> 32767 / < -32768) decode cleanly without Int16 wrap, and `UNL` notice is ignored
    const bigBufIdx = makeIdx([
      { k: 'nogo', c: 'R', n: 'HUGE BUFFERED', f: '0 ft GND', t: '8000 ft MSL', x0: -40000, y0: -40000, x1: 48000, y1: 48000 },
      { k: 'notice', c: 'G', n: 'UNL NOTICE', f: '0 ft GND', t: 'UNL', x0: 0, y0: 0, x1: 8192, y1: 8192 }
    ], 8192);
    expect(bigBufIdx.maxAltitudeM(midLat, midLon, 100)).toBe(-Infinity);
  });

  it('flies out and back across a basin whose rim ends the open reach', () => {
    const N = 41, cell = 20 * N + 20, rim = 10, lattice = makeSyntheticLattice({ columns: N, rows: N, windU: 0, windV: 0, climbMps: 2, ceilingM: 2800 });
    for (let i = 0; i < N * N; i++) if (Math.hypot(i % N - 20, Math.floor(i / N) - 20) > rim) lattice.crestM[i] = 4000;
    const { routes: [oar] } = suggestXcRoutes(lattice, { lat: lattice.lats[cell]!, lon: lattice.lons[cell]! }, { mode: 'oar' });
    expect(oar!.distanceKm).toBeGreaterThan(0.9 * 2 * rim * lattice.dxM / 1000);
  });

  it('searches the likeliest start hours of a closed type first', () => {
    const lattice = makeSyntheticLattice({ columns: 32, rows: 32, frameCount: 9, windU: 1, windV: 0, climbMps: 1.4, ceilingM: 2200 }), cell = 16 * 32 + 16;
    const { routes } = suggestXcRoutes(lattice, { lat: lattice.lats[cell]!, lon: lattice.lons[cell]! }, { mode: 'flat', maxEvaluations: 3000 });
    expect(routes.length).toBe(1);
  });

  describe('start-choice rules, on maps the finder solves (#2338)', () => {
    const start = (lattice: XcLattice, mode?: 'open') => {
      const o = 12 * 24 + 12, { routes } = suggestXcRoutes(lattice, { lat: lattice.lats[o]!, lon: lattice.lons[o]! }, { polar: 'pg-sport', ...(mode ? { mode } : {}) });
      return routes[0]?.startFrame;
    };

    it('offers the first hour that reaches 60 % of the best start', () => {
      // Lift that varies hour to hour leaves the first hour sixth by its own reach but above the 60 % share.
      const lattice = makeSyntheticLattice({ columns: 24, rows: 24, frameCount: 10, windU: 1.46, windV: 1.09 }), cells = 576;
      const climb = [2.19, 2.05, 2.53, 1.21, 1.93, 0.98, 1.03, 2.99, 1.65, 0.84], ceil = [2955, 1773, 1834, 1830, 2971, 2178, 1600, 2791, 2743, 2347];
      for (let f = 0; f < 10; f++) { lattice.climbMps.fill(climb[f]!, f * cells, (f + 1) * cells); lattice.ceilingM.fill(ceil[f]!, f * cells, (f + 1) * cells); }
      expect(start(lattice, 'open')).toBe('f010');
    });

    it('ranks starts the launch map cannot leave by the neighbours their ceiling clears', () => {
      // Below the 2,200 m ring around the launch, 10:00-14:00 read no reach on the map. Of those, only 13:00 and 14:00 clear
      // the ring with the route margin, and the finder offers its longest triangle from 13:00.
      const lattice = makeSyntheticLattice({ columns: 24, rows: 24, frameCount: 10, windU: 1, windV: 0.5, climbMps: 1.8, ceilingM: 3200 });
      const o = 12 * 24 + 12, cells = 576;
      for (const d of [-25, -24, -23, -1, 1, 23, 24, 25]) lattice.crestM[o + d] = 2200;
      for (let f = 0; f < 5; f++) lattice.ceilingM[f * cells + o] = f < 3 ? 2350 : 2450;
      expect(start(lattice)).toBe('f013');
    });

    it('picks the early hour by neighbour reach when the launch map reads none at any start', () => {
      // Every hour reads no reach on the map at the launch, and 10:00 does not clear the ring: the early slot goes by the
      // neighbours' reach and starts at 11:00.
      const lattice = makeSyntheticLattice({ columns: 24, rows: 24, frameCount: 10, windU: 0.99, windV: -0.64, climbMps: 1.8, ceilingM: 3200 });
      const o = 12 * 24 + 12, cells = 576;
      const ceil = [2350, 2537, 2487, 2529, 2512, 2350, 2350, 2350, 2507, 2520], climb = [0.79, 1.93, 1.89, 1.5, 2.61, 0.43, 1.35, 2.98, 0.82, 0.59];
      for (const d of [-25, -24, -23, -1, 1, 23, 24, 25]) lattice.crestM[o + d] = 2200;
      for (let f = 0; f < 10; f++) { lattice.ceilingM[f * cells + o] = ceil[f]!; lattice.climbMps[f * cells + o] = climb[f]!; }
      expect(start(lattice, 'open')).toBe('f011');
    });
  });

  it('finds as long a closed route for one type as for all, after a windy morning', () => {
    const N = 41, cell = 20 * N + 20, lattice = makeSyntheticLattice({ columns: N, rows: N, frameCount: 9, windU: 0, windV: 0, climbMps: 1.8, ceilingM: 2600 });
    lattice.windU.fill(4, 0, 3 * N * N);
    const origin = { lat: lattice.lats[cell]!, lon: lattice.lons[cell]! }, all = suggestXcRoutes(lattice, origin).routes;
    for (const mode of ['fai', 'flat', 'oar'] as const) {
      expect(suggestXcRoutes(lattice, origin, { mode }).routes[0]!.distanceKm, mode).toBeGreaterThan(all.find(r => r.mode === mode)!.distanceKm - 1);
    }
  });

  it('keeps a short open dogleg above the cutoff when the longer direct route fails the late replay', () => {
    const lattice = makeSyntheticLattice({ columns: 15, rows: 15, windU: 0, windV: 0, climbMps: 1.6, ceilingM: 2800 });
    const center = 7 * 15 + 7, origin = { lat: lattice.lats[center]!, lon: lattice.lons[center]!, groundM: 600 };
    const winner = () => suggestXcRoutes(lattice, origin, { mode: 'open', preferredStartMs: lattice.frames[1]!.validMs }).routes[0]!;
    // The far end of the north corridor becomes hazardous in the afternoon.
    lattice.crestM.fill(3200);
    for (let r = 7; r < 15; r++) lattice.crestM[r * 15 + 7] = 700;
    for (let f = 4; f < lattice.frames.length; f++) {
      for (let r = 13; r < 15; r++) lattice.hazard[(f * 15 + r) * 15 + 7] = 1;
    }
    expect(winner()).toMatchObject({ xcPoints: 31.13, robustLate30m: false });
    // Open a second corridor. Its dogleg clears the direct route's pruning threshold by about 540 m.
    lattice.crestM.fill(700, 5 * 15 + 8, 5 * 15 + 11);
    lattice.crestM.fill(700, 6 * 15 + 7, 6 * 15 + 13);
    const dogleg = winner();
    expect(dogleg).toMatchObject({ xcPoints: 27.52, robustLate30m: true });
    expect(dogleg.turnpoints).toHaveLength(3);
  });

  it('offers other routes of a type that go elsewhere and rank close behind its best', () => {
    const lattice = makeSyntheticLattice({ columns: 32, rows: 32, windU: 0, windV: 0, climbMps: 1.6, ceilingM: 2400 });
    const cell = 16 * 32 + 16, { routes, alternatives = [], ...rest } = suggestXcRoutes(lattice, { lat: lattice.lats[cell]!, lon: lattice.lons[cell]! });
    expect(routeEstimateResponseSchema.parse({ ...rest, routes, alternatives }).alternatives).toEqual(alternatives);
    expect(alternatives.map(r => r.mode).sort()).toEqual(['fai', 'fai', 'flat', 'flat', 'oar', 'oar', 'open', 'open']);
    const lineOf = ({ turnpoints }: SuggestedXcRoute) => turnpoints.slice(1).flatMap((b, i) => Array.from({ length: 201 }, (_, k) => {
      const a = turnpoints[i]!, t = k / 200;
      return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
    }));
    for (const best of routes) {
      const choices = [best, ...alternatives.filter(r => r.mode === best.mode)];
      expect(choices.length).toBeLessThanOrEqual(3);
      choices.forEach((a, i) => {
        expect(a.xcPoints).toBeGreaterThan(best.xcPoints * 0.7);
        for (const b of choices.slice(0, i)) {
          const apart = [[a, b], [b, a]].map(([p, q]) => Math.max(...p!.turnpoints.map(x => Math.min(...lineOf(q!).map(y => distanceM(x, y))))));
          expect(Math.max(...apart)).toBeGreaterThanOrEqual(best.distanceKm * 1000 * 0.149);
        }
      });
    }
  });

  it('keeps open turnpoints within the outer cell centres, where legs are checked', () => {
    const fine = makeSyntheticLattice({ columns: 9, rows: 9, windU: 0, windV: 0, climbMps: 2.4, ceilingM: 2800 }), dxM = fine.dxM * 4;
    const lats = fine.lats.map(lat => 45.8 + 4 * (lat - 45.8)), lons = fine.lons.map(lon => 6.2 + 4 * (lon - 6.2));
    const lattice = { ...fine, lats, lons, dxM, dyM: fine.dyM * 4, rowInvDx: computeRowInvDx(9, 9, lats, lons, dxM) };
    const { routes, alternatives = [] } = suggestXcRoutes(lattice, { lat: lats[40]!, lon: lons[40]! }, { mode: 'open' });
    const beyond = [...routes, ...alternatives].flatMap(r => r.turnpoints).filter(({ lat, lon }) =>
      lat < lats[0]! - 1e-4 || lat > lats[80]! + 1e-4 || lon < lons[0]! - 1e-4 || lon > lons[80]! + 1e-4);
    expect([routes.length, beyond]).toEqual([1, []]);
  });

  it('offers one open route along a lane of lift', () => {
    const C = 48, cell = 16 * C + 4, lattice = makeSyntheticLattice({ columns: C, rows: 32, windU: 0, windV: 0, climbMps: 2.4, ceilingM: 2600 });
    lattice.crestM.fill(3200);
    lattice.crestM.fill(700, 14 * C, 19 * C);
    const { routes, alternatives } = suggestXcRoutes(lattice, { lat: lattice.lats[cell]!, lon: lattice.lons[cell]! }, { mode: 'open' });
    expect([routes.length, alternatives]).toEqual([1, undefined]);
  });

  it('keeps every type when the budget runs short', () => {
    const { routes } = suggestXcRoutes(makeSyntheticLattice({}), { lat: 45.8, lon: 6.2 }, { maxEvaluations: 4500 });
    expect(new Set(routes.map(r => r.mode))).toEqual(new Set(['fai', 'flat', 'oar', 'open']));
  });

  it('finds the same open route when alternatives would use up the budget', () => {
    const lattice = makeSyntheticLattice({ columns: 24, rows: 24, windU: 1, windV: 0, climbMps: 1.2, ceilingM: 2200 }), cell = 12 * 24 + 12;
    const open = (maxEvaluations?: number) => suggestXcRoutes(lattice, { lat: lattice.lats[cell]!, lon: lattice.lons[cell]! }, { maxEvaluations }).routes.find(r => r.mode === 'open');
    expect(open(5000)).toEqual(open());
  });

  it('reads farther around the launch with GFS, and still fewer cells than on a fine grid', async () => {
    const most = new Map([[250, 0], [450, 0]]);
    for (const { id, grid } of PRODUCTS) {
      const km = searchRadiusM(grid) / 1000, geometry = prepareGridGeometry(grid);
      expect(km, id).toBe(id === 'gfs-soaring' ? 450 : 250);
      for (let i = 0; i <= 18; i++) {
        const at = geometry.gridToGeographic((grid.width - 1) / 2, (grid.height - 1) * i / 18)!;
        if (Math.abs(at.lat) > 71) continue;
        const { columns, rows } = await buildMapDataXcLattice({
          model: '', buildId: '', localSolarDate: '', nativeGrid: grid, fineGrid: grid, frames: [], provider: {} as never, window: { ...at, radiusM: km * 1000 }
        });
        most.set(km, Math.max(most.get(km)!, columns * rows));
      }
    }
    expect(most.get(450)).toBeGreaterThan(0);
    expect(most.get(450)).toBeLessThan(most.get(250)!);
  });

  it('spreads open turnpoints out to a far reach and keeps those of triangles close', () => {
    const C = 45, R = 35, cells = C * R, lattice = makeSyntheticLattice({ columns: C, rows: R, frameCount: 12, windU: 8, windV: 0, climbMps: 3, ceilingM: 3200 });
    for (let i = 0; i < cells; i++) { lattice.lats[i] = -36 + (Math.floor(i / C) - 17) * 0.25; lattice.lons[i] = 148 + (i % C - 22) * 0.25; }
    lattice.land.fill(1); lattice.covered.fill(1); lattice.groundM.fill(600); lattice.crestM.fill(750);
    const dxM = 22_500, far = { ...lattice, dxM, dyM: 27_800, rowInvDx: computeRowInvDx(C, R, lattice.lats, lattice.lons, dxM) };
    const frames = lattice.frames.map((_, i) => i), launch = { lat: -36, lon: 148, groundM: 600 };
    const graph = buildCandidateGraph(far, solveXcOpenGrid(far, XC_POLAR_PRESETS['pg-sport']), launch, locateLatticePoint(far, -36, 148), frames);
    expect(Math.max(...graph.vertices.slice(1, graph.triVertexLimit).map(v => v.distM))).toBeLessThanOrEqual(120_000);
    // Two or more in every sector past the rings that a shorter day has.
    const sectors = Array<number>(12).fill(0);
    for (const v of graph.vertices) if (v.distM > 246_000) sectors[Math.floor(v.azDeg / 30) % 12]!++;
    expect(Math.min(...sectors)).toBeGreaterThanOrEqual(2);
  });

  it('keeps the far rings for triangles on a fine grid, and probes along the best bearing', () => {
    const C = 84, cells = C * C, lattice = makeSyntheticLattice({ columns: C, rows: C, frameCount: 12, windU: 5, windV: 0, climbMps: 3, ceilingM: 3200 });
    for (let i = 0; i < cells; i++) { lattice.lats[i] = 45.8 + (Math.floor(i / C) - 42) * 0.0535; lattice.lons[i] = 6.2 + (i % C - 42) * 0.0765; }
    lattice.land.fill(1); lattice.covered.fill(1); lattice.groundM.fill(600); lattice.crestM.fill(750);
    const far = { ...lattice, dxM: 5930, dyM: 5950, rowInvDx: computeRowInvDx(C, C, lattice.lats, lattice.lons, 5930) }, frames = lattice.frames.map((_, i) => i);
    const graph = buildCandidateGraph(far, solveXcOpenGrid(far, XC_POLAR_PRESETS['pg-sport']), { lat: 45.8, lon: 6.2, groundM: 600 }, locateLatticePoint(far, 45.8, 6.2), frames);
    expect(Math.max(...graph.vertices.slice(1, graph.triVertexLimit).map(v => v.distM))).toBeGreaterThan(160_000);
    expect(graph.vertices.length).toBeGreaterThan(graph.oarVertexLimit);
  });

  it('keeps a triangle wide at the launch when it moves the turnpoints', () => {
    let triangles = 0;
    for (let day = 0; day < 12; day++) {
      const C = 32, lattice = makeSyntheticLattice({ columns: C, rows: C, frameCount: 9, windU: day % 3 - 1, windV: day % 4 - 1.5, climbMps: 1.6 + day % 5 * 0.3, ceilingM: 2300 + day * 60 });
      // Smooth lift that is best along a line through the launch.
      for (let i = 0; i < lattice.climbMps.length; i++) lattice.climbMps[i]! *= 0.55 + 0.45 * Math.exp(-(((Math.floor(i % (C * C) / C) - 16 + (i % C - 16) * (day % 6 - 2.5) * 0.3) / 4) ** 2));
      const origin = { lat: lattice.lats[16 * C + 16]!, lon: lattice.lons[16 * C + 16]! };
      for (const mode of ['fai', 'flat'] as const) for (const route of suggestXcRoutes(lattice, origin, { mode }).routes) {
        if (route.turnpoints.length !== 4) continue;
        const [launch, a, b] = route.turnpoints, turn = Math.abs(bearingDeg(launch!, a!) - bearingDeg(launch!, b!)), angle = Math.min(turn, 360 - turn);
        expect(angle, `day ${day} ${mode}`).toBeGreaterThanOrEqual(22);
        expect(angle, `day ${day} ${mode}`).toBeLessThanOrEqual(172);
        triangles++;
      }
    }
    expect(triangles).toBeGreaterThan(8);
  });

  it('moves open turnpoints off the candidate rings to follow a narrow bend of lift', () => {
    const C = 48, lattice = makeSyntheticLattice({ columns: C, rows: 32, windU: 0, windV: 0, climbMps: 2, ceilingM: 2800 });
    // One lane of lift between ridges: 9 cells north-east, then 20 cells east.
    lattice.crestM.fill(3200);
    for (let i = 0; i <= 9; i++) lattice.crestM.fill(700, (8 + i) * C + 8 + i, (8 + i) * C + 10 + i);
    lattice.crestM.fill(700, 17 * C + 17, 17 * C + 38);
    const cell = 8 * C + 8, at = (c: number) => ({ lat: lattice.lats[c]!, lon: lattice.lons[c]! });
    const lane = distanceM(at(cell), at(17 * C + 17)) + distanceM(at(17 * C + 17), at(17 * C + 37));
    const [open] = suggestXcRoutes(lattice, at(cell), { mode: 'open' }).routes;
    expect(open!.distanceKm).toBeGreaterThan(0.9 * lane / 1000);
  });

  it('turns an out and return at the end of a lane of lift, wherever the candidate rings are', () => {
    const C = 48, cell = 8 * C + 8;
    for (const cells of [12, 15, 16, 17, 18]) {
      const lattice = makeSyntheticLattice({ columns: C, rows: 32, windU: 0, windV: 0, climbMps: 2, ceilingM: 2800 }), at = (c: number) => ({ lat: lattice.lats[c]!, lon: lattice.lons[c]! });
      lattice.crestM.fill(3200);
      lattice.crestM.fill(700, cell, cell + cells + 1);
      const [oar] = suggestXcRoutes(lattice, at(cell), { mode: 'oar' }).routes;
      expect(oar!.distanceKm, `${cells} cells`).toBe(Math.round(2 * distanceM(at(cell), at(cell + cells)) / 1000));
    }
  });

  it('keeps the first winner and mode on equal verified ranks', () => {
    // Both routes get the full arrival bonus. The tailwind rules out returning from the last two cells.
    const lattice = makeSyntheticLattice({ columns: 11, rows: 11, frameCount: 13, windU: 0, windV: 0, climbMps: 2, ceilingM: 2800 });
    const center = 5 * 11 + 5, origin = { lat: lattice.lats[center]!, lon: lattice.lons[center]!, groundM: 600 };
    lattice.hazard.fill(1);
    for (let i = center; i < lattice.hazard.length; i += 11 * 11) {
      lattice.hazard.fill(0, i, i + 5);
      lattice.windU.fill(9.5, i + 3, i + 5);
    }
    const result = suggestXcRoutes(lattice, origin, { polar: 'pg-club' });
    expect(result.routes.map(r => [r.mode, r.xcPoints, r.turnpoints.length])).toEqual([['open', 17.06, 2], ['oar', 17.06, 3]]);
    expect(result.summary.recommendedMode).toBe('open');
  });

  it('aborts mid-solve via checkpoint and deterministically bounds evaluations with maxEvaluations', () => {
    const lattice = makeSyntheticLattice({ columns: 24, rows: 24, climbMps: 2.2, ceilingM: 2900, windU: 4, windV: 0 });
    const origin = { lat: lattice.lats[12 * 24 + 12]!, lon: lattice.lons[12 * 24 + 12]! };

    // Interrupt inside solveXcOpenGrid (after initial entry checkpoint + first frame/cell batch).
    let gridChecks = 0;
    expect(() => suggestXcRoutes(lattice, origin, {
      checkpoint() { if (++gridChecks >= 5) throw new Error('mid-grid-abort'); }
    })).toThrow('mid-grid-abort');
    expect(gridChecks).toBe(5);

    // Deterministic maxEvaluations caps chain evaluations even without a wall-clock check.
    const run = (maxEvaluations: number) => {
      let checks = 0;
      const est = suggestXcRoutes(lattice, origin, { maxEvaluations, checkpoint() { checks++; } });
      return { checks, est };
    };
    const capped = run(12).est;
    // Each permitted evaluation adds one checkpoint, after the same setup and map solve.
    expect(run(13).checks - run(12).checks).toBe(1);
    expect(capped.routes.map(r => [r.mode, r.xcPoints])).toEqual([['oar', 75.6], ['open', 37.8]]);
  });

  it('prevents windOnlyHazard from downgrading missing inputs, fringe storms, null CAPE, clipped borders, concurrency, and global seams (#1588)', async () => {
    const baseFields = [
      { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING, value: 600 },
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']!, value: 2.2 },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']!, value: 2600 },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']!, value: 4.0 },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']!, value: 0 },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']!, value: 7 },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']!, value: 100 }
    ];
    const makeProvider = (cfg: {
      nativeGrid: RegularLatLonGrid;
      liftStride?: number;
      delayMs?: (frameId: string, kind: string) => number;
      liftAt?: (frameId: string, x: number, y: number) => [number, number, number];
      fieldAt?: (frameId: string, layer: string, x: number, y: number, defVal: number) => [number, number];
    }): MapDataChunkProvider => {
      const liftS = cfg.liftStride ?? 2;
      const liftTileCols = Math.ceil(Math.ceil((cfg.nativeGrid.width * 2) / liftS) / 32);
      const fieldTileCols = Math.ceil(cfg.nativeGrid.width / 64);
      const shard = [{ count: 64, bytes: 1, sha256: 'a', indexSha256: 'b' }];
      return {
        async readFrame(frameId) {
          return {
            version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const,
            wind: [], fine: [],
            overview: [{ stride: 1, shards: shard }],
            lift: [{ stride: liftS, shards: shard }],
            fields: baseFields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: shard }))
          };
        },
        async readSpans(fr, kind, _s, chunkBytes, spans) {
          const delay = cfg.delayMs?.(fr.frame, kind) ?? 0;
          if (delay > 0) await new Promise(r => setTimeout(r, delay));
          const map = new Map<number, Uint8Array>();
          for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
            if (kind === `lift-${liftS}`) {
              const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
              const tx = (id % liftTileCols) * 32, ty = Math.floor(id / liftTileCols) * 32;
              for (let i = 0; i < 1024; i++) {
                const x = tx + (i % 32), y = ty + ((i / 32) | 0);
                const [msl, agl, st] = cfg.liftAt ? cfg.liftAt(fr.frame, x, y) : [2600, 2000, STATUS_VALID];
                dv.setUint16(i * 6, encodeLift(msl), true);
                dv.setUint16(i * 6 + 2, encodeLift(agl), true);
                dv.setUint8(i * 6 + 4, st);
              }
              map.set(id, toBytePlanes(raw, 6));
            } else if (kind === 'overview-1') {
              map.set(id, encodeOverviewMode(new Float32Array(1024).fill(3), new Float32Array(1024), new Uint8Array(1024).fill(STATUS_VALID)));
            } else {
              const fd = baseFields.find(f => `field-${f.layer}` === kind)!;
              const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
              const tx = (id % fieldTileCols) * 64, ty = Math.floor(id / fieldTileCols) * 64;
              for (let i = 0; i < 4096; i++) {
                const x = tx + (i % 64), y = ty + ((i / 64) | 0);
                const [val, fl] = cfg.fieldAt ? cfg.fieldAt(fr.frame, fd.layer, x, y, fd.value) : [fd.value, STATUS_VALID];
                dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
                dv.setUint8(i * 3 + 2, fl);
              }
              map.set(id, toBytePlanes(raw, 3));
            }
          }
          return map;
        }
      };
    };

    const g9: RegularLatLonGrid = { kind: 'regular-latlon', width: 9, height: 9, lat0: 45, lon0: 6, dx: 0.06, dy: 0.06, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const f9: RegularLatLonGrid = { ...g9, width: 18, height: 18, dx: 0.03, dy: 0.03 };
    const day3: XcFrameMeta[] = [11, 12, 13].map(h => {
      const validMs = Date.UTC(2026, 6, 15, h);
      return { id: `f0${h}`, validTime: new Date(validMs).toISOString(), validMs };
    });

    // 1. Missing gust/precip/CAPE + starHaz=15 + STAR_HAZARD_MISSING sets unavailable=1 and windOnlyHazard=0, blocking routes across the cell
    const missLat = await buildMapDataXcLattice({
      model: 'test', buildId: 'miss-star', localSolarDate: '2026-07-15', nativeGrid: g9, fineGrid: f9, frames: day3,
      provider: makeProvider({
        nativeGrid: g9,
        fieldAt: (_fr, layer, x, y, def) => {
          const isRing = !(x === 4 && y === 4);
          if (isRing && layer === 'star-rating') return [0, STATUS_VALID | (15 << STAR_HAZARD_SHIFT) | STAR_HAZARD_MISSING];
          if (isRing && (layer === 'wind-gust-10m' || layer === 'precip-rate' || layer === 'cape-jkg')) return [0, STATUS_UNAVAILABLE];
          return [def, STATUS_VALID];
        }
      })
    });
    const ringCell = 4 * 9 + 5;
    expect(missLat.hazard[ringCell]).toBe(1);
    expect(missLat.unavailable[ringCell]).toBe(1);
    expect(missLat.windOnlyHazard![ringCell]).toBe(0);
    const blockedMiss = suggestXcRoutes(missLat, { lat: missLat.lats[4 * 9 + 4]!, lon: missLat.lons[4 * 9 + 4]!, groundM: 600 });
    expect(blockedMiss.routes).toHaveLength(0);

    // 2. Fringe thunderstorm (cLiftSt=STATUS_OUTSIDE, precip=10 mm/h) sets hazard=1, windOnlyHazard=0, and dilates to protect adjacent interior cells
    const fringeLat = await buildMapDataXcLattice({
      model: 'test', buildId: 'fringe-10mm', localSolarDate: '2026-07-15', nativeGrid: g9, fineGrid: f9, frames: day3.slice(0, 1),
      provider: makeProvider({
        nativeGrid: g9, liftStride: 1,
        // Cell (0,0) has fine lift texels [0..1]x[0..1] with center (0,0) STATUS_OUTSIDE and remaining fringe texels STATUS_VALID
        liftAt: (_fr, x, y) => x === 0 && y === 0 ? [0, 0, STATUS_OUTSIDE] : [2600, 2000, STATUS_VALID],
        fieldAt: (_fr, layer, x, y, def) => {
          if (layer === 'precip-rate' && x === 0 && y === 0) return [10, STATUS_VALID];
          if (layer === 'wind-gust-10m' && y === 0 && x >= 1) return [15.3, STATUS_VALID];
          return [def, STATUS_VALID];
        }
      })
    });
    expect(fringeLat.covered[0]).toBe(1);
    expect(fringeLat.climbMps[0]).toBe(0); // confirms STATUS_OUTSIDE fringe branch executed
    expect(fringeLat.hazard[0]).toBe(1);
    expect(fringeLat.windOnlyHazard![0]).toBe(0);
    expect(fringeLat.hazard[1]).toBe(1);
    expect(fringeLat.windOnlyHazard![1]).toBe(0); // adjacent interior cell protected by fringe convective dilation
    expect(fringeLat.windOnlyHazard![7]).toBe(1); // distant interior cell (> 21 km) still relaxes

    // 2a. Dry fringe hazards (lowHillsByLcl, 65 km/h gust, STATUS_OUTSIDE CAPE) stay hard on the fringe cell without over-dilating inland
    for (const mode of ['low-hills', 'severe-gust', 'outside-cape'] as const) {
      const dryFringe = await buildMapDataXcLattice({
        model: 'test', buildId: `fringe-${mode}`, localSolarDate: '2026-07-15', nativeGrid: g9, fineGrid: f9, frames: day3.slice(0, 1),
        provider: makeProvider({
          nativeGrid: g9, liftStride: 1,
          liftAt: (_fr, x, y) => x === 0 && y === 0 ? [0, 0, STATUS_OUTSIDE] : [2600, 2000, STATUS_VALID],
          fieldAt: (_fr, layer, x, y, def) => {
            if (x === 0 && y === 0) {
              if (mode === 'low-hills' && layer === 'surface-lcl-msl') return [800, STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT)];
              if (mode === 'severe-gust' && layer === 'wind-gust-10m') return [18.2, STATUS_VALID]; // 65.5 km/h
              if (mode === 'outside-cape' && layer === 'cape-jkg') return [0, STATUS_OUTSIDE];
              if (mode === 'outside-cape' && layer === 'wind-gust-10m') return [15.3, STATUS_VALID];
            }
            if (layer === 'wind-gust-10m' && y === 0 && x === 1) return [15.3, STATUS_VALID];
            return [def, STATUS_VALID];
          }
        })
      });
      expect(dryFringe.climbMps[0]).toBe(0);
      expect(dryFringe.hazard[0]).toBe(1);
      expect(dryFringe.windOnlyHazard![0]).toBe(0);
      expect(dryFringe.hazard[1]).toBe(1);
      expect(dryFringe.windOnlyHazard![1]).toBe(1); // dry fringe hazard does NOT over-dilate into adjacent wind-only interior cell
    }

    // 2b. Fringe cell with starHaz + missing precip/gust sets unavailable=1, windOnlyHazard=0, and dilates to adjacent interior cell
    const fringeMiss = await buildMapDataXcLattice({
      model: 'test', buildId: 'fringe-miss', localSolarDate: '2026-07-15', nativeGrid: g9, fineGrid: f9, frames: day3.slice(0, 1),
      provider: makeProvider({
        nativeGrid: g9, liftStride: 1,
        liftAt: (_fr, x, y) => x === 0 && y === 0 ? [0, 0, STATUS_OUTSIDE] : [2600, 2000, STATUS_VALID],
        fieldAt: (_fr, layer, x, y, def) => {
          if (x === 0 && y === 0) {
            if (layer === 'star-rating') return [0, STATUS_VALID | (15 << STAR_HAZARD_SHIFT)];
            if (layer === 'precip-rate' || layer === 'wind-gust-10m') return [0, STATUS_UNAVAILABLE];
          }
          if (layer === 'wind-gust-10m' && y === 0 && x === 1) return [15.3, STATUS_VALID];
          return [def, STATUS_VALID];
        }
      })
    });
    expect(fringeMiss.hazard[0]).toBe(1);
    expect(fringeMiss.unavailable[0]).toBe(1);
    expect(fringeMiss.windOnlyHazard![0]).toBe(0);
    expect(fringeMiss.windOnlyHazard![1]).toBe(0); // missing precip on hazardous fringe dilates protection inland

    // 2c. Sub-1 mm/h fringe convective shower (0.5 mm/h + CAPE 500) dilates convective protection to adjacent interior cell
    const fringeShower = await buildMapDataXcLattice({
      model: 'test', buildId: 'fringe-shower', localSolarDate: '2026-07-15', nativeGrid: g9, fineGrid: f9, frames: day3.slice(0, 1),
      provider: makeProvider({
        nativeGrid: g9, liftStride: 1,
        liftAt: (_fr, x, y) => x === 0 && y === 0 ? [0, 0, STATUS_OUTSIDE] : [2600, 2000, STATUS_VALID],
        fieldAt: (_fr, layer, x, y, def) => {
          if (x === 0 && y === 0 && layer === 'precip-rate') return [0.5, STATUS_VALID];
          if (x === 0 && y === 0 && layer === 'cape-jkg') return [500, STATUS_VALID];
          if (layer === 'wind-gust-10m' && y === 0 && (x === 1 || x === 7)) return [15.3, STATUS_VALID];
          return [def, STATUS_VALID];
        }
      })
    });
    expect(fringeShower.covered[0]).toBe(0); // non-hazardous fringe shower stays uncovered while dilating convective protection
    expect(fringeShower.windOnlyHazard![1]).toBe(0); // 0.5 mm/h fringe shower dilates inland
    expect(fringeShower.windOnlyHazard![7]).toBe(1); // distant cell still relaxes

    // 3. cape = { max: null } (STATUS_NO_LIFT) with stormMoistRain (0.2 mm/h) marks convective=1 (windOnlyHazard=0 + dilates)
    const nullCapeLat = await buildMapDataXcLattice({
      model: 'test', buildId: 'null-cape', localSolarDate: '2026-07-15', nativeGrid: g9, fineGrid: f9, frames: day3.slice(0, 1),
      provider: makeProvider({
        nativeGrid: g9,
        fieldAt: (_fr, layer, x, y, def) => {
          if (layer === 'precip-rate' && x === 2 && y === 2) return [0.2, STATUS_VALID];
          if (layer === 'cape-jkg' && x === 2 && y === 2) return [0, STATUS_NO_LIFT];
          if (layer === 'wind-gust-10m' && y === 2 && (x === 2 || x === 3 || x === 8)) return [15.3, STATUS_VALID];
          return [def, STATUS_VALID];
        }
      })
    });
    expect(nullCapeLat.unavailable[2 * 9 + 2]).toBe(0);
    expect(nullCapeLat.hazard[2 * 9 + 2]).toBe(1);
    expect(nullCapeLat.windOnlyHazard![2 * 9 + 2]).toBe(0);
    expect(nullCapeLat.windOnlyHazard![2 * 9 + 3]).toBe(0); // dilated from null-CAPE moist shower
    expect(nullCapeLat.windOnlyHazard![2 * 9 + 8]).toBe(1); // far cell still relaxes

    // 4. Window-border cell within 20 km of clipped window edge with star.haz15 >= 1 is NOT relaxed to windOnlyHazard = 1
    const g32: RegularLatLonGrid = { kind: 'regular-latlon', width: 32, height: 32, lat0: 44.5, lon0: 5, dx: 0.06, dy: 0.06, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const f32: RegularLatLonGrid = { ...g32, width: 64, height: 64, dx: 0.03, dy: 0.03 };
    const borderProvider = makeProvider({
      nativeGrid: g32,
      fieldAt: (_fr, layer, _x, _y, def) => {
        if (layer === 'star-rating') return [3.0, STATUS_VALID | (15 << STAR_HAZARD_SHIFT)];
        if (layer === 'wind-gust-10m') return [15.3, STATUS_VALID];
        return [def, STATUS_VALID];
      }
    });
    const winLat = await buildMapDataXcLattice({
      model: 'test', buildId: 'win-border', localSolarDate: '2026-07-15', nativeGrid: g32, fineGrid: f32, frames: day3.slice(0, 1),
      provider: borderProvider, window: { lat: 44.5 + 16 * 0.06, lon: 5 + 16 * 0.06, radiusM: 50_000 }
    });
    const midR = winLat.rows >> 1, midC = winLat.columns >> 1;
    expect(winLat.windOnlyHazard![0 * winLat.columns + midC]).toBe(0); // top clipped border
    expect(winLat.windOnlyHazard![(winLat.rows - 1) * winLat.columns + midC]).toBe(0); // bottom clipped border
    expect(winLat.windOnlyHazard![midR * winLat.columns + 0]).toBe(0); // west clipped border
    expect(winLat.windOnlyHazard![midR * winLat.columns + (winLat.columns - 1)]).toBe(0); // east clipped border
    expect(winLat.windOnlyHazard![midR * winLat.columns + midC]).toBe(1); // deep interior still relaxes

    // 4b. ~15 km grid spacing: Math.ceil(21/15)=2 protects r=1 (15 km from clipped edge) where Math.round(21/15)=1 under-covered
    const g15: RegularLatLonGrid = { kind: 'regular-latlon', width: 24, height: 24, lat0: 44, lon0: 4, dx: 0.19, dy: 0.135, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const f15: RegularLatLonGrid = { ...g15, width: 48, height: 48, dx: 0.095, dy: 0.0675 };
    const win15 = await buildMapDataXcLattice({
      model: 'test', buildId: 'win-15km', localSolarDate: '2026-07-15', nativeGrid: g15, fineGrid: f15, frames: day3.slice(0, 1), targetStepM: 15_000,
      provider: makeProvider({
        nativeGrid: g15,
        fieldAt: (_fr, layer, _x, _y, def) => {
          if (layer === 'star-rating') return [3.0, STATUS_VALID | (15 << STAR_HAZARD_SHIFT)];
          if (layer === 'wind-gust-10m') return [15.3, STATUS_VALID];
          return [def, STATUS_VALID];
        }
      }),
      window: { lat: 44 + 12 * 0.135, lon: 4 + 12 * 0.19, radiusM: 75_000 }
    });
    const m15R = win15.rows >> 1, m15C = win15.columns >> 1;
    expect(win15.windOnlyHazard![1 * win15.columns + m15C]).toBe(0); // 15 km inside top clipped edge protected by Math.ceil(21/15)=2
    expect(win15.windOnlyHazard![m15R * win15.columns + 1]).toBe(0); // 15 km inside west clipped edge protected
    expect(win15.windOnlyHazard![m15R * win15.columns + m15C]).toBe(1); // interior (> 30 km from edges) still relaxes

    // 5. buildMapDataXcLattice produces bit-identical crestM, hazard, unavailable, and windOnlyHazard for frameConcurrency=1 vs 4
    const frames6: XcFrameMeta[] = [0, 1, 2, 3, 4, 5].map(i => {
      const validMs = Date.UTC(2026, 6, 15, 9 + i);
      return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const buildConc = (frameConcurrency: number) => buildMapDataXcLattice({
      model: 'test', buildId: 'det', localSolarDate: '2026-07-15', nativeGrid: g9, fineGrid: f9, frames: frames6, frameConcurrency,
      provider: makeProvider({
        nativeGrid: g9,
        delayMs: (frId, kind) => kind === 'lift-2' ? (5 - Number(frId.slice(1))) * 4 : 0,
        liftAt: (frId, x) => {
          const fi = Number(frId.slice(1));
          const agl = x < 6 && fi >= 2 ? 1500 : x >= 6 && fi >= 4 ? 1300 : 2000;
          return [2600, agl, STATUS_VALID];
        },
        fieldAt: (frId, layer, x, y, def) => {
          const fi = Number(frId.slice(1));
          if (layer === 'surface-lcl-msl') {
            return [1400, STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT) | (fi === 3 && x === 2 ? CLOUD_LAND : 0)];
          }
          if (layer === 'cape-jkg' && fi === 1 && x === 4 && y === 4) return [0, STATUS_UNAVAILABLE];
          if (layer === 'precip-rate' && fi === 2 && x === 5 && y === 5) return [6, STATUS_VALID | (1 << PRECIP_STORM_SHIFT)];
          if (layer === 'wind-gust-10m' && fi >= 3) return [15.3, STATUS_VALID];
          return [def, STATUS_VALID];
        }
      })
    });
    const [c1, c4] = await Promise.all([buildConc(1), buildConc(4)]);
    expect(c4.crestM).toEqual(c1.crestM);
    expect(c4.groundM).toEqual(c1.groundM);
    expect(c4.land).toEqual(c1.land);
    expect(c4.hazard).toEqual(c1.hazard);
    expect(c4.unavailable).toEqual(c1.unavailable);
    expect(c4.windOnlyHazard).toEqual(c1.windOnlyHazard);

    // 6a. Terminator daylight matches exact solarPosition on global GFS (dx = 0.25°)
    const gfsStrip: RegularLatLonGrid = { kind: 'regular-latlon', width: 1440, height: 7, lat0: 60, lon0: -180, dx: 0.25, dy: -20, wrapLongitude: true, earthRadiusM: 6_371_008.8 };
    const termFrames: XcFrameMeta[] = [Date.UTC(2026, 2, 20, 12), Date.UTC(2026, 5, 21, 6)].map((validMs, i) => ({
      id: `t${i}`, validTime: new Date(validMs).toISOString(), validMs
    }));
    const gfsDay = await buildMapDataXcLattice({
      model: 'gfs', buildId: 'term', localSolarDate: '2026-03-20', nativeGrid: gfsStrip, fineGrid: gfsStrip, frames: termFrames, targetStepM: 28_000,
      provider: {
        async readFrame(frameId) { return { version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const, wind: [], fine: [], lift: [{ stride: 2, shards: [] }], overview: [], fields: [] }; },
        async readSpans() { return new Map(); }
      }
    });
    const gfsCells = gfsDay.columns * gfsDay.rows;
    let dayCount = 0, nightCount = 0;
    for (let f = 0; f < termFrames.length; f++) {
      const ms = termFrames[f]!.validMs;
      for (let i = 0; i < gfsCells; i++) {
        const want = solarPosition(gfsDay.lats[i]!, lonNear(gfsDay.lons[i]!, 0), ms).isDaylight ? 1 : 0;
        expect(gfsDay.daylight[f * gfsCells + i]).toBe(want);
        if (want) dayCount++; else nightCount++;
      }
    }
    expect(dayCount).toBeGreaterThan(5000);
    expect(nightCount).toBeGreaterThan(5000);

    // 6b. wrapLongitude seam column check when width % xcStride !== 0 (width = 40, xcStride = 3 -> 14 cols, col 13 = native x 39)
    const seamGrid: RegularLatLonGrid = { kind: 'regular-latlon', width: 40, height: 4, lat0: 45, lon0: -180, dx: 360 / 40, dy: -0.25, wrapLongitude: true, earthRadiusM: 6_371_008.8 };
    const seamFine: RegularLatLonGrid = { ...seamGrid, width: 80, height: 8, dx: 360 / 80, dy: -0.125 };
    const seamLat = await buildMapDataXcLattice({
      model: 'gfs', buildId: 'seam', localSolarDate: '2026-07-15', nativeGrid: seamGrid, fineGrid: seamFine, frames: day3.slice(0, 1), targetStepM: 83_400,
      provider: makeProvider({
        nativeGrid: seamGrid,
        fieldAt: (_fr, layer, x, _y, def) => {
          if (layer === 'precip-rate' && x === 39) return [10, STATUS_VALID | (1 << PRECIP_STORM_SHIFT)];
          if (layer === 'wind-gust-10m') return [15.3, STATUS_VALID];
          return [def, STATUS_VALID];
        }
      })
    });
    expect(seamLat.wrapLongitude).toBe(true);
    expect(seamLat.columns).toBe(14);
    expect(seamLat.hazard[13]).toBe(1);
    expect(seamLat.windOnlyHazard![13]).toBe(0); // fractional seam column x=39 preserved
    expect(seamLat.windOnlyHazard![0]).toBe(0); // convective dilation wraps across seam to col 0
    expect(seamLat.windOnlyHazard![7]).toBe(1); // far side of globe stays relaxed
    for (let c = 0; c < seamLat.columns; c++) {
      const loc = locateLatticePoint(seamLat, seamLat.lats[c]!, seamLat.lons[c]!);
      expect(loc.cell).toBe(c);
      expect(loc.fx).toBeCloseTo(c, 5);
      expect(seamLat.daylight[c]).toBe(solarPosition(seamLat.lats[c]!, lonNear(seamLat.lons[c]!, 0), day3[0]!.validMs).isDaylight ? 1 : 0);
    }
    // Fractional seam probes at gx = 39.5 (col 13 east half) and gx = 0.25 (col 0 west half across antimeridian)
    const p395 = locateLatticePoint(seamLat, 45, -180 + 39.5 * (360 / 40));
    expect(p395.cell).toBe(13);
    expect(p395.fx).toBeCloseTo(13.25, 5);
    const p025 = locateLatticePoint(seamLat, 45, -180 + 0.25 * (360 / 40));
    expect(p025.cell).toBe(0);
    expect(p025.fx).toBeCloseTo(13.625, 5);

    // Windowed antimeridian slice on width % xcStride !== 0 grid stays continuous across the seam
    const seamWin = await buildMapDataXcLattice({
      model: 'gfs', buildId: 'seam-win', localSolarDate: '2026-07-15', nativeGrid: seamGrid, fineGrid: seamFine, frames: day3.slice(0, 1), targetStepM: 83_400,
      window: { lat: 45, lon: 180, radiusM: 200_000 },
      provider: makeProvider({ nativeGrid: seamGrid })
    });
    expect(seamWin.wrapLongitude).toBe(false);
    expect(seamWin.columns).toBe(9);
    for (let c = 0; c < seamWin.columns; c++) {
      const loc = locateLatticePoint(seamWin, seamWin.lats[c]!, seamWin.lons[c]!);
      expect(loc.cell).toBe(c);
      expect(loc.fx).toBeCloseTo(c, 5);
    }
    const w395 = locateLatticePoint(seamWin, 45, -180 + 39.5 * (360 / 40));
    expect(w395.cell).toBe(3);
    expect(w395.fx).toBeCloseTo(3.25, 5);
    const w025 = locateLatticePoint(seamWin, 45, -180 + 0.25 * (360 / 40));
    expect(w025.cell).toBe(4);
    expect(w025.fx).toBeCloseTo(3.625, 5);
  });

  it('soft-avoids danger airspace (flagging when forced, preferring equal clear corridors, and respecting vertical bounds) (#1596)', () => {
    const pushVar = (out: number[], v: number) => { let n = v >>> 0; while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; } out.push(n); };
    const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
    const msg = (tag: number, body: readonly number[]) => { const o: number[] = []; pushVar(o, tag); pushVar(o, body.length); o.push(...body); return o; };
    const strBytes = (s: string) => [...new TextEncoder().encode(s)];
    interface GeoBox { k: string; c: string; n: string; f: string; t: string; s: number; nLat: number; w: number; e: number }
    const buildIndex = (zones: readonly GeoBox[], minLat: number, maxLat: number, minLon: number, maxLon: number) => {
      const tiles = new Map<number, DecodedAirspaceTile>();
      for (const tile of airspaceTilesForBox(minLat, maxLat, minLon, maxLon)) {
        const pt = (lat: number, lon: number) => {
          const sin = Math.sin((lat * Math.PI) / 180);
          return [
            Math.round((((lon + 180) / 360) * 128 - tile.x) * 8192),
            Math.round(((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 128 - tile.y) * 8192)
          ] as const;
        };
        const keys = ['k', 'c', 'n', 'f', 't'], vals: string[] = [];
        const vIdx = (s: string) => { const i = vals.indexOf(s); if (i >= 0) return i; vals.push(s); return vals.length - 1; };
        const feats = zones.map(z => {
          const tags: number[] = [];
          for (const [ki, sv] of [[0, z.k], [1, z.c], [2, z.n], [3, z.f], [4, z.t]] as const) { pushVar(tags, ki); pushVar(tags, vIdx(sv)); }
          const [x0, y0] = pt(z.nLat, z.w), [x1, y1] = pt(z.s, z.e);
          const geom: number[] = [];
          pushVar(geom, 9); pushVar(geom, zz(x0)); pushVar(geom, zz(y0));
          pushVar(geom, 26); pushVar(geom, zz(x1 - x0)); pushVar(geom, 0); pushVar(geom, 0); pushVar(geom, zz(y1 - y0)); pushVar(geom, zz(x0 - x1)); pushVar(geom, 0);
          pushVar(geom, 15);
          return [...msg(18, tags), 24, 3, ...msg(34, geom)];
        });
        const layer = [120, 2, ...msg(10, strBytes('area')), 40, 128, 64, ...keys.flatMap(k => msg(26, strBytes(k))), ...vals.flatMap(v => msg(34, msg(10, strBytes(v)))), ...feats.flatMap(f => msg(18, f))];
        tiles.set(tile.key, decodeAirspaceMvtTile(Uint8Array.from(msg(26, layer))));
      }
      return createXcAirspaceIndex(tiles);
    };

    const lat0 = 46.5, lon0 = 8.0;
    // 1. Vertical AGL/MSL bounds on `danger`: never hard-blocks `maxAltitudeM`, only flags altitudes inside `[floor, ceil]`
    const aglDanger = buildIndex([
      { k: 'danger', c: 'G', n: 'NZD101 RANGE', f: '1500 ft GND', t: '4000 ft MSL', s: 46.0, nLat: 47.0, w: 7.0, e: 9.0 }
    ], 46.0, 47.0, 7.0, 9.0);
    expect(aglDanger.maxAltitudeM(lat0, lon0, 500)).toBe(Infinity);
    expect(aglDanger.touchesDanger!(lat0, lon0, 500, 800)).toBe(false);
    expect(aglDanger.touchesDanger!(lat0, lon0, 500, 1100)).toBe(true);
    expect(aglDanger.touchesDanger!(lat0, lon0, 500, 1500)).toBe(false);

    // 2. When the entire domain is inside `danger`, routes STILL succeed and set `dangerAirspace: true`
    const fullDanger = buildIndex([
      { k: 'danger', c: 'G', n: 'NZD102 FULL', f: '0 ft GND', t: 'UNL', s: 45.0, nLat: 48.0, w: 6.0, e: 10.0 }
    ], 45.5, 47.5, 6.5, 9.5);
    const baseLat = makeSyntheticLattice({ columns: 15, rows: 15, lat0, lon0, windU: 0, windV: 0, climbMps: 2.2, ceilingM: 2800 });
    const forced = suggestXcRoutes({ ...baseLat, airspace: fullDanger }, { lat: lat0, lon: lon0, groundM: 700 });
    expect(() => routeEstimateResponseSchema.parse(forced)).not.toThrow();
    expect(forced.routes.length).toBeGreaterThan(0);
    expect(forced.routes.every(r => r.dangerAirspace === true)).toBe(true);

    // 3. Equal-distance clear vs danger corridor: clear corridor wins regardless of east/west orientation
    const makeCorridor = (dangerEast: boolean) => {
      const lat = makeSyntheticLattice({ columns: 15, rows: 5, lat0, lon0, windU: 0, windV: 0, climbMps: 2.2, ceilingM: 2800 });
      const oLoc = locateLatticePoint(lat, lat0, lon0);
      const oRow = (oLoc.cell / lat.columns) | 0;
      for (let r = 0; r < lat.rows; r++) {
        for (let c = 0; c < lat.columns; c++) {
          if (r !== oRow) { lat.covered[r * lat.columns + c] = 0; lat.land[r * lat.columns + c] = 0; }
        }
      }
      const zone: GeoBox = dangerEast
        ? { k: 'danger', c: 'G', n: 'D-EAST', f: '0 ft GND', t: 'UNL', s: 46.0, nLat: 47.0, w: lon0 + 0.05, e: lon0 + 2.0 }
        : { k: 'danger', c: 'G', n: 'D-WEST', f: '0 ft GND', t: 'UNL', s: 46.0, nLat: 47.0, w: lon0 - 2.0, e: lon0 - 0.05 };
      return suggestXcRoutes(
        { ...lat, airspace: buildIndex([zone], 46.0, 47.0, lon0 - 2.0, lon0 + 2.0) },
        { lat: lat0, lon: lon0, groundM: 700 },
        { mode: 'open' }
      );
    };
    const eastDanger = makeCorridor(true);
    expect(eastDanger.routes).toHaveLength(1);
    expect(eastDanger.routes[0]!.dangerAirspace).toBeUndefined();
    expect(eastDanger.routes[0]!.turnpoints.at(-1)!.lon).toBeLessThan(lon0);

    const westDanger = makeCorridor(false);
    expect(westDanger.routes).toHaveLength(1);
    expect(westDanger.routes[0]!.dangerAirspace).toBeUndefined();
    expect(westDanger.routes[0]!.turnpoints.at(-1)!.lon).toBeGreaterThan(lon0);

    // 4. Low `danger` ceiling below flight altitude does NOT set `dangerAirspace`
    const lowDanger = buildIndex([
      { k: 'danger', c: 'G', n: 'LOW RANGE', f: '0 ft GND', t: '1500 ft MSL', s: 45.0, nLat: 48.0, w: 6.0, e: 10.0 }
    ], 45.5, 47.5, 6.5, 9.5);
    const highLat = makeSyntheticLattice({ columns: 15, rows: 15, lat0, lon0, windU: 0, windV: 0, climbMps: 2.2, ceilingM: 2800 });
    highLat.groundM.fill(700);
    highLat.crestM.fill(900);
    const aboveDanger = suggestXcRoutes({ ...highLat, airspace: lowDanger }, { lat: lat0, lon: lon0, groundM: 700 }, { mode: 'open' });
    expect(aboveDanger.routes).toHaveLength(1);
    expect(aboveDanger.routes[0]!.dangerAirspace).toBeUndefined();

    // 5. Launch-climb-only `danger` (below cruise altitude, strictly over launch) still flags `dangerAirspace: true`
    const launchOnlyDanger = buildIndex([
      { k: 'danger', c: 'G', n: 'LAUNCH RANGE', f: '0 ft GND', t: '1100 m MSL', s: lat0 - 0.01, nLat: lat0 + 0.01, w: lon0 - 0.01, e: lon0 + 0.01 }
    ], 45.5, 47.5, 6.5, 9.5);
    expect(launchOnlyDanger.touchesDanger!(lat0, lon0, 700, 700, 2800)).toBe(true);
    expect(launchOnlyDanger.touchesDanger!(lat0, lon0, 700, 2000, 2800)).toBe(false);
    const launchFlagged = suggestXcRoutes({ ...highLat, airspace: launchOnlyDanger }, { lat: lat0, lon: lon0, groundM: 700 }, { mode: 'open' });
    expect(launchFlagged.routes).toHaveLength(1);
    expect(launchFlagged.routes[0]!.dangerAirspace).toBe(true);

    // 6. Open-goal landing `danger` (0–1000 ft AGL around goal) flags `dangerAirspace: true`; 5 km past goal or on a closed turnpoint does not (#1935)
    const oLoc = locateLatticePoint(highLat, lat0, lon0);
    const oRow = (oLoc.cell / highLat.columns) | 0, oCol = oLoc.cell % highLat.columns;
    const goalCol = Math.min(highLat.columns - 2, oCol + 4), goalCell = oRow * highLat.columns + goalCol;
    const gLat = highLat.lats[goalCell]!, gLon = highLat.lons[goalCell]!;
    const goalVerts = [
      { tp: { lat: lat0, lon: lon0 }, fx: oLoc.fx, fy: oLoc.fy, clipped: false, distM: 0, azDeg: 0, score: 0 },
      { tp: { lat: gLat, lon: gLon }, fx: goalCol, fy: oRow, clipped: false, distM: distanceM({ lat: lat0, lon: lon0 }, { lat: gLat, lon: gLon }), azDeg: 90, score: 1 }
    ];
    const goalGraph = { vertices: goalVerts, ...linkVertices(goalVerts, 'auto') };
    const dayFrames = highLat.frames.map((_, i) => i);
    const goalDanger = buildIndex([
      { k: 'danger', c: 'G', n: 'GOAL RANGE', f: '0 ft GND', t: '1000 ft GND', s: gLat - 0.01, nLat: gLat + 0.01, w: gLon - 0.01, e: gLon + 0.01 }
    ], 45.5, 47.5, 6.5, 9.5);
    expect(goalDanger.touchesDanger!(gLat, gLon, 700, 700, 2800)).toBe(true);
    expect(goalDanger.touchesDanger!(gLat, gLon, 700, 1500, 2800)).toBe(false);
    const goalEv = createChainEvaluator({ ...highLat, airspace: goalDanger }, XC_POLAR_PRESETS['pg-sport'], goalGraph, oLoc.cell, 700, dayFrames);
    const openAtGoal = goalEv.evalChain([0, 1], 0, 'open')!;
    expect(openAtGoal).not.toBeNull();
    expect(openAtGoal.dangerAirspace).toBe(true);
    expect(goalEv.dangerShare(openAtGoal)).toBeGreaterThan(0);

    // Closed O&R turning over the same low zone without landing there stays clear and does not call point touchesDanger at goal
    let pointDangerCalls = 0;
    const spiedGoalDanger: XcAirspaceIndex = {
      ...goalDanger,
      touchesDanger(lat, lon, g, altLo, altHi) {
        pointDangerCalls++;
        return goalDanger.touchesDanger!(lat, lon, g, altLo, altHi);
      }
    };
    const closedEv = createChainEvaluator({ ...highLat, airspace: spiedGoalDanger }, XC_POLAR_PRESETS['pg-sport'], goalGraph, oLoc.cell, 700, dayFrames);
    const closedOar = closedEv.evalChain([0, 1, 0], 0, 'oar')!;
    expect(closedOar).not.toBeNull();
    expect(closedOar.dangerAirspace).toBeUndefined();
    expect(pointDangerCalls).toBe(1); // launch only

    // Same zone 5 km past the goal does not flag the open task
    const pastLon = gLon + 5000 / (111_320 * Math.cos((gLat * Math.PI) / 180));
    const pastGoalDanger = buildIndex([
      { k: 'danger', c: 'G', n: 'PAST GOAL', f: '0 ft GND', t: '1000 ft GND', s: gLat - 0.01, nLat: gLat + 0.01, w: pastLon - 0.01, e: pastLon + 0.01 }
    ], 45.5, 47.5, 6.5, 9.5);
    const pastEv = createChainEvaluator({ ...highLat, airspace: pastGoalDanger }, XC_POLAR_PRESETS['pg-sport'], goalGraph, oLoc.cell, 700, dayFrames);
    const openPastGoal = pastEv.evalChain([0, 1], 0, 'open')!;
    expect(openPastGoal).not.toBeNull();
    expect(openPastGoal.dangerAirspace).toBeUndefined();
    expect(pastEv.dangerShare(openPastGoal)).toBe(0);

    // End-to-end suggestXcRoutes open task: low danger around the east corridor goal flags dangerAirspace; 5 km past it does not
    const eastCorr = makeSyntheticLattice({ columns: 15, rows: 5, lat0, lon0, windU: 0, windV: 0, climbMps: 2.2, ceilingM: 2800 });
    eastCorr.groundM.fill(700);
    eastCorr.crestM.fill(900);
    const eLoc = locateLatticePoint(eastCorr, lat0, lon0);
    const eRow = (eLoc.cell / eastCorr.columns) | 0, eCol = eLoc.cell % eastCorr.columns;
    for (let r = 0; r < eastCorr.rows; r++) {
      for (let c = 0; c < eastCorr.columns; c++) {
        if (r !== eRow || c < eCol) { eastCorr.covered[r * eastCorr.columns + c] = 0; eastCorr.land[r * eastCorr.columns + c] = 0; }
      }
    }
    const clearOpen = suggestXcRoutes(eastCorr, { lat: lat0, lon: lon0, groundM: 700 }, { mode: 'open' });
    const openGoal = clearOpen.routes[0]!.turnpoints.at(-1)!;
    const lowEastDanger = buildIndex([
      { k: 'danger', c: 'G', n: 'EAST LANDING', f: '0 ft GND', t: '1000 ft GND', s: openGoal.lat - 0.05, nLat: openGoal.lat + 0.05, w: lon0 + 0.03, e: openGoal.lon + 0.02 }
    ], 46.0, 47.0, lon0 - 0.5, openGoal.lon + 0.5);
    const flaggedOpen = suggestXcRoutes({ ...eastCorr, airspace: lowEastDanger }, { lat: lat0, lon: lon0, groundM: 700 }, { mode: 'open' });
    expect(flaggedOpen.routes).toHaveLength(1);
    expect(flaggedOpen.routes[0]!.dangerAirspace).toBe(true);
    const farPastLon = openGoal.lon + 5000 / (111_320 * Math.cos((openGoal.lat * Math.PI) / 180));
    const beyondEastDanger = buildIndex([
      { k: 'danger', c: 'G', n: 'BEYOND GOAL', f: '0 ft GND', t: '1000 ft GND', s: openGoal.lat - 0.05, nLat: openGoal.lat + 0.05, w: farPastLon - 0.01, e: farPastLon + 0.05 }
    ], 46.0, 47.0, lon0 - 0.5, farPastLon + 0.5);
    const clearBeyondOpen = suggestXcRoutes({ ...eastCorr, airspace: beyondEastDanger }, { lat: lat0, lon: lon0, groundM: 700 }, { mode: 'open' });
    expect(clearBeyondOpen.routes).toHaveLength(1);
    expect(clearBeyondOpen.routes[0]!.dangerAirspace).toBeUndefined();
  });

  it('rejects legs grazing hard-blocked nogo/ctl corners between sample points while keeping notice carve-outs valid (#1596)', () => {
    const pushVar = (out: number[], v: number) => { let n = v >>> 0; while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; } out.push(n); };
    const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
    const msg = (tag: number, body: readonly number[]) => { const o: number[] = []; pushVar(o, tag); pushVar(o, body.length); o.push(...body); return o; };
    const strBytes = (s: string) => [...new TextEncoder().encode(s)];
    interface TilePoly { k: string; c: string; n: string; f: string; t: string; pts: readonly (readonly [number, number])[]; rings?: readonly (readonly (readonly [number, number])[])[] }
    const makeTile = (zones: readonly TilePoly[]) => {
      const keys = ['k', 'c', 'n', 'f', 't'], vals: string[] = [];
      const vIdx = (s: string) => { const i = vals.indexOf(s); if (i >= 0) return i; vals.push(s); return vals.length - 1; };
      const feats = zones.map(z => {
        const tags: number[] = [];
        for (const [ki, sv] of [[0, z.k], [1, z.c], [2, z.n], [3, z.f], [4, z.t]] as const) { pushVar(tags, ki); pushVar(tags, vIdx(sv)); }
        const geom: number[] = [];
        let cx = 0, cy = 0;
        for (const ring of z.rings ?? [z.pts]) {
          const [sx, sy] = ring[0]!;
          pushVar(geom, 9); pushVar(geom, zz(sx - cx)); pushVar(geom, zz(sy - cy));
          cx = sx; cy = sy;
          pushVar(geom, ((ring.length - 1) << 3) | 2);
          for (let i = 1; i < ring.length; i++) {
            const [px, py] = ring[i]!;
            pushVar(geom, zz(px - cx)); pushVar(geom, zz(py - cy));
            cx = px; cy = py;
          }
          pushVar(geom, 15);
        }
        return [...msg(18, tags), 24, 3, ...msg(34, geom)];
      });
      const layer = [120, 2, ...msg(10, strBytes('area')), 40, 128, 64, ...keys.flatMap(k => msg(26, strBytes(k))), ...vals.flatMap(v => msg(34, msg(10, strBytes(v)))), ...feats.flatMap(f => msg(18, f))];
      return decodeAirspaceMvtTile(Uint8Array.from(msg(26, layer)));
    };
    const tileToGeo = (tx: number, ty: number, px: number, py: number) => {
      const fx = tx + px / 8192, fy = ty + py / 8192;
      const lon = (fx / 128) * 360 - 180;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * fy) / 128))) * 180) / Math.PI;
      return [lat, lon] as const;
    };

    // 1. A narrow hard-blocked wedge sitting strictly between 500 m sample points (at frac ~0.22 of a substep)
    const cols = 6, rows = 3, cells = cols * rows, F = 4;
    const dxM = 4000, dyM = 4000, baseMs = Date.UTC(2026, 6, 15, 11, 0);
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => ({ id: `f${i}`, validTime: new Date(baseMs + i * 3_600_000).toISOString(), validMs: baseMs + i * 3_600_000 }));
    const lats = Float64Array.from({ length: cells }, (_, i) => 45.0 + (1 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => 6.2 + (i % cols) * (dxM / (111_195 * Math.cos(45 * Math.PI / 180))));
    const latGrid: XcLattice = {
      model: 'test', buildId: 'graze', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(500), crestM: new Float32Array(cells).fill(600),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(2600), climbMps: new Float32Array(F * cells).fill(2.2),
      windU: new Float32Array(F * cells).fill(0), windV: new Float32Array(F * cells).fill(0),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      daylight: new Uint8Array(F * cells).fill(1)
    };
    const uCell = cols + 1, vCell = cols + 4; // 12 km straight east
    const uTp = { lat: lats[uCell]!, lon: lons[uCell]!, groundM: 500 };
    const vTp = { lat: lats[vCell]!, lon: lons[vCell]!, groundM: 500 };
    const legDistM = distanceM(uTp, vTp);
    const graph = {
      vertices: [
        { tp: uTp, fx: 1, fy: 1, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: vTp, fx: 4, fy: 1, clipped: false, distM: legDistM, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.of(0, legDistM, legDistM, 0),
      pairUx: Float32Array.of(0, 1, -1, 0),
      pairUy: Float32Array.of(0, 0, 0, 0)
    };

    // Place a 2-unit-wide (~54 m) triangle corner grazing the leg at 22% of a 500 m substep (missed by 0%, 50%, 100% point probes!)
    const tx = 66, ty = 46, tileKey = tx * 128 + ty;
    const toTilePx = (lat: number, lon: number) => {
      const sin = Math.sin((lat * Math.PI) / 180);
      return [
        Math.round((((lon + 180) / 360) * 128 - tx) * 8192),
        Math.round(((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 128 - ty) * 8192)
      ] as const;
    };
    const probeFrac = (2000 + 110) / legDistM; // 110 m into the 500 m substep starting at 2000 m
    const [wx, wy] = toTilePx(uTp.lat, uTp.lon + (vTp.lon - uTp.lon) * probeFrac);
    for (const kind of ['nogo', 'ctl'] as const) {
      const wedgeIdx = createXcAirspaceIndex(new Map([[tileKey, makeTile([
        { k: kind, c: kind === 'nogo' ? 'R' : 'C', n: 'CORNER GRAZE', f: '0 ft GND', t: '8000 ft MSL', pts: [[wx - 1, wy + 1], [wx + 1, wy + 1], [wx, wy - 40]] }
      ])]]));
      // Confirm discrete 250 m sample points along that 500 m substep would have missed the corner!
      for (const mPos of [2000, 2250, 2500]) {
        const f = mPos / legDistM;
        expect(wedgeIdx.maxAltitudeM(uTp.lat, uTp.lon + (vTp.lon - uTp.lon) * f, 500)).toBe(Infinity);
      }
      // Exact segment-polygon intersection catches it and rejects the leg!
      const f0 = 2000 / legDistM, f1 = 2500 / legDistM;
      expect(wedgeIdx.traceLeg(uTp.lat, uTp.lon + (vTp.lon - uTp.lon) * f0, uTp.lat, uTp.lon + (vTp.lon - uTp.lon) * f1).maxAltitudeM(0, 1, 500)).toBe(-Infinity);
      const ev = createChainEvaluator({ ...latGrid, airspace: wedgeIdx }, XC_POLAR_PRESETS['pg-sport'], graph, uCell, 500, [0, 1, 2, 3]);
      expect(ev.evalChain([0, 1], 0, 'open')).toBeNull();
    }
    // Control check: without the wedge, the leg succeeds
    const clearEv = createChainEvaluator(latGrid, XC_POLAR_PRESETS['pg-sport'], graph, uCell, 500, [0, 1, 2, 3]);
    expect(clearEv.evalChain([0, 1], 0, 'open')).not.toBeNull();

    // 2. Valid `notice` carve-out (`NZG755` inside `NZA756`) passes segment check even when exiting CTR & carve-out in one segment,
    //    while grazing un-carved CTR outside the carve-out is blocked!
    const carveIdx = createXcAirspaceIndex(new Map([[tileKey, makeTile([
      { k: 'ctl', c: 'C', n: 'NZA756 CTR', f: '0 ft GND', t: '7500 ft MSL', pts: [[2000, 2000], [6000, 2000], [6000, 6000], [2000, 6000]] },
      { k: 'notice', c: 'G', n: 'NZG755 CORONET', f: '0 ft GND', t: '5500 ft MSL', pts: [[3000, 1500], [5000, 1500], [5000, 3500], [3000, 3500]] }
    ])]]));
    const [laIn, loIn] = tileToGeo(tx, ty, 4000, 2500);
    const [laNorthOut, loNorthOut] = tileToGeo(tx, ty, 4000, 1000);
    expect(carveIdx.traceLeg(laIn, loIn, laNorthOut, loNorthOut).maxAltitudeM(0, 1, 1130)).toBeCloseTo(5500 * 0.3048 - 30, 1);
    const [laEastUncarved, loEastUncarved] = tileToGeo(tx, ty, 6500, 2500);
    expect(carveIdx.traceLeg(laIn, loIn, laEastUncarved, loEastUncarved).maxAltitudeM(0, 1, 1130)).toBe(-Infinity);

    // 3. Antimeridian segment intersection (`179.99°E -> -179.99°E` and unwrapped `180.01°E`) detects nogo straddling tile 127 / tile 0
    const antiTiles = new Map<number, DecodedAirspaceTile>([
      [127 * 128 + 64, makeTile([{ k: 'nogo', c: 'P', n: 'ANTI-W', f: '0 ft GND', t: '8000 ft MSL', pts: [[8180, 4000], [8192, 4000], [8192, 4200], [8180, 4200]] }])],
      [0 * 128 + 64, makeTile([{ k: 'nogo', c: 'P', n: 'ANTI-E', f: '0 ft GND', t: '8000 ft MSL', pts: [[0, 4000], [12, 4000], [12, 4200], [0, 4200]] }])]
    ]);
    const antiIdx = createXcAirspaceIndex(antiTiles);
    const [antiLat] = tileToGeo(0, 64, 6, 4100);
    expect(antiIdx.traceLeg(antiLat, 179.95, antiLat, -179.95).maxAltitudeM(0, 1, 100)).toBe(-Infinity);
    expect(antiIdx.traceLeg(antiLat, 179.95, antiLat, 180.05).maxAltitudeM(0, 1, 100)).toBe(-Infinity);

    // 4. Degenerate/zero-length segment on a south/east `ctl`+`free` boundary must never return `Infinity`
    const sharedEdgeIdx = createXcAirspaceIndex(new Map([[tileKey, makeTile([
      { k: 'ctl', c: 'C', n: 'SHARED CTR', f: '0 ft GND', t: '7500 ft MSL', pts: [[2000, 2000], [6000, 2000], [6000, 6000], [2000, 6000]] },
      { k: 'notice', c: 'G', n: 'SHARED FREE', f: '0 ft GND', t: '5500 ft MSL', pts: [[2000, 2000], [6000, 2000], [6000, 6000], [2000, 6000]] }
    ])]]));
    const [laEastEdge, loEastEdge] = tileToGeo(tx, ty, 6000, 4000);
    const [laSouthEdge, loSouthEdge] = tileToGeo(tx, ty, 4000, 6000);
    expect(sharedEdgeIdx.traceLeg(laEastEdge, loEastEdge, laEastEdge, loEastEdge).maxAltitudeM(0, 1, 1130)).toBe(-Infinity);
    expect(sharedEdgeIdx.traceLeg(laSouthEdge, loSouthEdge, laSouthEdge, loSouthEdge).maxAltitudeM(0, 1, 1130)).toBe(-Infinity);
    const widerFreeIdx = createXcAirspaceIndex(new Map([[tileKey, makeTile([
      { k: 'ctl', c: 'C', n: 'INNER CTR', f: '0 ft GND', t: '7500 ft MSL', pts: [[2000, 2000], [6000, 2000], [6000, 6000], [2000, 6000]] },
      { k: 'notice', c: 'G', n: 'WIDER FREE', f: '0 ft GND', t: '5500 ft MSL', pts: [[1500, 1500], [6500, 1500], [6500, 6500], [1500, 6500]] }
    ])]]));
    expect(widerFreeIdx.traceLeg(laEastEdge, loEastEdge, laEastEdge, loEastEdge).maxAltitudeM(0, 1, 1130)).toBeCloseTo(5500 * 0.3048 - 30, 1);

    // 5. Adjacent and overlapping `notice` carve-outs covering a `ctl` segment continuously never false-block at the join
    for (const [x1, x2] of [[4000, 4000], [4200, 3800]] as const) {
      const joinedIdx = createXcAirspaceIndex(new Map([[tileKey, makeTile([
        { k: 'ctl', c: 'C', n: 'CTR', f: '0 ft GND', t: '7500 ft MSL', pts: [[2000, 2000], [6000, 2000], [6000, 6000], [2000, 6000]] },
        { k: 'notice', c: 'G', n: 'FREE-W', f: '0 ft GND', t: '5500 ft MSL', pts: [[2000, 2000], [x1, 2000], [x1, 4000], [2000, 4000]] },
        { k: 'notice', c: 'G', n: 'FREE-E', f: '0 ft GND', t: '5000 ft MSL', pts: [[x2, 2000], [6000, 2000], [6000, 4000], [x2, 4000]] }
      ])]]));
      const [laW, loW] = tileToGeo(tx, ty, 2500, 3000);
      const [laE, loE] = tileToGeo(tx, ty, 5500, 3000);
      expect(joinedIdx.traceLeg(laW, loW, laE, loE).maxAltitudeM(0, 1, 1000)).toBeCloseTo(5000 * 0.3048 - 30, 1);
    }

    // 6. Concave U-shaped `ctl` and multi-ring (hole) `ctl` with multiple disjoint `t`-intervals
    const uShapePts: readonly (readonly [number, number])[] = [
      [2000, 2000], [3000, 2000], [3000, 4000], [5000, 4000], [5000, 2000], [6000, 2000], [6000, 5000], [2000, 5000]
    ];
    const [laU0, loU0] = tileToGeo(tx, ty, 1500, 2500);
    const [laU1, loU1] = tileToGeo(tx, ty, 6500, 2500);
    const uOneArm = createXcAirspaceIndex(new Map([[tileKey, makeTile([
      { k: 'ctl', c: 'C', n: 'U-CTR', f: '0 ft GND', t: '7500 ft MSL', pts: uShapePts },
      { k: 'notice', c: 'G', n: 'LEFT-ARM', f: '0 ft GND', t: '5500 ft MSL', pts: [[1800, 1800], [3200, 1800], [3200, 3200], [1800, 3200]] }
    ])]]));
    expect(uOneArm.traceLeg(laU0, loU0, laU1, loU1).maxAltitudeM(0, 1, 1000)).toBe(-Infinity);
    const uBothArms = createXcAirspaceIndex(new Map([[tileKey, makeTile([
      { k: 'ctl', c: 'C', n: 'U-CTR', f: '0 ft GND', t: '7500 ft MSL', pts: uShapePts },
      { k: 'notice', c: 'G', n: 'LEFT-ARM', f: '0 ft GND', t: '5500 ft MSL', pts: [[1800, 1800], [3200, 1800], [3200, 3200], [1800, 3200]] },
      { k: 'notice', c: 'G', n: 'RIGHT-ARM', f: '0 ft GND', t: '5000 ft MSL', pts: [[4800, 1800], [6200, 1800], [6200, 3200], [4800, 3200]] }
    ])]]));
    expect(uBothArms.traceLeg(laU0, loU0, laU1, loU1).maxAltitudeM(0, 1, 1000)).toBeCloseTo(5000 * 0.3048 - 30, 1);

    // One sector the leg leaves and enters again, inside one bin.
    const notched = createXcAirspaceIndex(new Map([[tileKey, makeTile([
      { k: 'ctl', c: 'C', n: 'CTR', f: '0 ft GND', t: '7500 ft MSL', pts: [[1500, 1500], [6500, 1500], [6500, 6500], [1500, 6500]] },
      { k: 'notice', c: 'G', n: 'U-SECTOR', f: '0 ft GND', t: '5500 ft MSL', pts: [[2060, 2060], [2160, 2060], [2160, 2260], [2360, 2260], [2360, 2060], [2460, 2060], [2460, 2360], [2060, 2360]] }
    ])]]));
    expect(notched.traceLeg(...tileToGeo(tx, ty, 2110, 2110), ...tileToGeo(tx, ty, 2410, 2110)).maxAltitudeM(0, 1, 1000)).toBe(-Infinity);

    const holeRings: readonly (readonly (readonly [number, number])[])[] = [
      [[1000, 1000], [7000, 1000], [7000, 7000], [1000, 7000]],
      [[2500, 2500], [5500, 2500], [5500, 5500], [2500, 5500]]
    ];
    const holeIdx = createXcAirspaceIndex(new Map([[tileKey, makeTile([
      { k: 'ctl', c: 'C', n: 'RING-CTR', f: '0 ft GND', t: '7500 ft MSL', pts: [], rings: holeRings },
      { k: 'notice', c: 'G', n: 'WEST-WALL', f: '0 ft GND', t: '5500 ft MSL', pts: [[800, 3500], [2700, 3500], [2700, 4500], [800, 4500]] }
    ])]]));
    const [laHoleW, loHoleW] = tileToGeo(tx, ty, 3000, 4000);
    const [laHoleE, loHoleE] = tileToGeo(tx, ty, 5000, 4000);
    expect(holeIdx.traceLeg(laHoleW, loHoleW, laHoleE, loHoleE).maxAltitudeM(0, 1, 1000)).toBe(Infinity);
    const [laOutW, loOutW] = tileToGeo(tx, ty, 500, 4000);
    const [laOutE, loOutE] = tileToGeo(tx, ty, 7500, 4000);
    expect(holeIdx.traceLeg(laOutW, loOutW, laHoleE, loHoleE).maxAltitudeM(0, 1, 1000)).toBeCloseTo(5500 * 0.3048 - 30, 1);
    expect(holeIdx.traceLeg(laOutW, loOutW, laOutE, loOutE).maxAltitudeM(0, 1, 1000)).toBe(-Infinity);
  });

  it('retains 3h late-day reach and propagates trace endAltM into continuation and terminal glide bonus (#1591)', () => {
    const polar = XC_POLAR_PRESETS['pg-sport'];
    const eastM = 4;
    const makeUniformGrid = (columns: number, rows: number, spacing: number, frameHours: readonly number[]): XcLattice => {
      const cells = columns * rows, F = frameHours.length;
      const baseMs = Date.UTC(2026, 6, 15, 0, 0, 0);
      const frames: XcFrameMeta[] = frameHours.map((h, i) => {
        const validMs = baseMs + Math.round(h * 3_600_000);
        return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
      });
      const lats = Float64Array.from({ length: cells }, (_, i) => 45 + (Math.floor(i / columns) - rows / 2) * (spacing / 111_195));
      const lons = Float64Array.from({ length: cells }, (_, i) => 6 + ((i % columns) - columns / 2) * (spacing / (111_195 * Math.cos(Math.PI / 4))));
      // The last frame is dark, so flight ends there (#2323).
      const daylight = new Uint8Array(F * cells).fill(1, 0, (F - 1) * cells);
      const axis = new Float32Array(cells).fill(1 / spacing), zero = new Float32Array(cells);
      return {
        model: 'gfs', buildId: 'cadence-1591', localSolarDate: '2026-07-15',
        columns, rows, dxM: spacing, dyM: spacing,
        rowInvDx: computeRowInvDx(columns, rows, lats, lons, spacing),
        metricBasis: { dFxEast: axis, dFyNorth: axis, dFyEast: zero, dFxNorth: zero },
        wrapLongitude: false, frames, lats, lons,
        groundM: new Float32Array(cells).fill(600), crestM: new Float32Array(cells).fill(750),
        covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
        ceilingM: new Float32Array(F * cells).fill(2800), climbMps: new Float32Array(F * cells).fill(2.0),
        windU: new Float32Array(F * cells), windV: new Float32Array(F * cells),
        hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells), daylight
      };
    };

    // 1. 3h fixture (12:00, 15:00, dark 18:00) retains late-day reach matching 1.5h cadence (no ~28% drop at 15:00 / 12:00)
    const lat3h = makeUniformGrid(50, 12, 5000, [12, 15, 18]);
    const lat15h = makeUniformGrid(50, 12, 5000, [12, 13.5, 15, 16.5, 18]);
    const orig = 6 * 50 + 5, cells = 50 * 12;
    const sol3h = solveXcOpenGrid(lat3h, polar);
    const sol15h = solveXcOpenGrid(lat15h, polar);
    expect(sol3h.openM[1 * cells + orig]!).toBeGreaterThan(sol15h.openM[2 * cells + orig]! * 0.95);
    expect(sol3h.openM[0 * cells + orig]!).toBeGreaterThan(sol15h.openM[0 * cells + orig]! * 0.95);

    // 2. Ray endAltM (NOT origin ceiling) governs continuation crest clearance after gliding across dead air
    const contLat = makeUniformGrid(24, 16, 3000, [12, 13, 14]);
    const cCols = 24, cCells = 24 * 16, cOrig = 8 * cCols + 3;
    contLat.ceilingM.fill(2900);
    contLat.climbMps.fill(0.8, 0, cCells); // 1h step ~16.6 km (~5.5 cells)
    for (let r = 0; r < 16; r++) {
      for (let c = 4; c < cCols; c++) contLat.climbMps[r * cCols + c] = 0; // dead air on f=0 drops altitude ~1500 m -> endAltM ~1400 m
      for (let c = 6; c < cCols; c++) {
        contLat.groundM[r * cCols + c] = 1050;
        contLat.crestM[r * cCols + c] = 1150; // origin ceil 2900 - 1150 >= 350, but post-glide endAltM (~1400) - 1150 < 350!
      }
    }
    let contEastLowCrest = 0, contEastHighCrest = 0;
    solveXcOpenGrid(contLat, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === cOrig) contEastHighCrest = dpNext[cell * DIRS + eastM]!;
      return 0;
    });
    const lowCrestLat: XcLattice = { ...contLat, crestM: new Float32Array(cCells).fill(750) };
    solveXcOpenGrid(lowCrestLat, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === cOrig) contEastLowCrest = dpNext[cell * DIRS + eastM]!;
      return 0;
    });
    expect(contEastLowCrest).toBeGreaterThan(40_000); // gets f=1 continuation when endAltM clears crest
    expect(contEastHighCrest).toBeLessThan(28_000); // rejects f=1 continuation when endAltM < crest + minClearanceM

    // 3. Terminal glide bonus traces from endAltM (NOT origin ceiling)
    const bonusLat = makeUniformGrid(20, 8, 4000, [12, 13]);
    const bCols = 20, bOrig = 4 * bCols + 3;
    for (let r = 0; r < 8; r++) {
      for (let c = 4; c < bCols; c++) {
        bonusLat.ceilingM[r * bCols + c] = 1350; // ray descends from 2800 to ~1350 over lower-ceiling eastern corridor
        bonusLat.groundM[r * bCols + c] = 950;
        bonusLat.crestM[r * bCols + c] = 1050;
      }
    }
    const stepGainM = Math.fround(effectiveXcAirspeedMps(polar, 2.0) * 3600);
    let lowEndBonusEast = 0;
    solveXcOpenGrid(bonusLat, polar, undefined, ({ dpNext }, f, cell) => {
      if (f === 0 && cell === bOrig) lowEndBonusEast = dpNext[cell * DIRS + eastM]!;
      return 0;
    });
    // From endAltM ~1350 over crest 1050, remaining clearance to 150 m floor is ~150 m (~1.3 km glide), never 8 km from origin ceil 2800
    expect(lowEndBonusEast - stepGainM).toBeLessThan(2500);
  });

  describe('ceilings that differ between cells', () => {
    const polar = XC_POLAR_PRESETS['pg-sport'], columns = 60, rows = 13, cells = columns * rows, spacing = 6000, hours = 6;
    const origin = 6 * columns + 4, east = 4;
    const solveEast = (ceiling: (column: number) => number, edit?: (lattice: XcLattice) => void) => {
      const base = makeSyntheticLattice({ columns, rows, frameCount: hours, windU: 0, windV: 0, climbMps: 2 });
      const axis = new Float32Array(cells).fill(1 / spacing), zero = new Float32Array(cells);
      const lattice: XcLattice = { ...base, dxM: spacing, dyM: spacing, metricBasis: { dFxEast: axis, dFyNorth: axis, dFyEast: zero, dFxNorth: zero } };
      lattice.land.fill(1); lattice.groundM.fill(600); lattice.crestM.fill(750);
      for (let i = 0; i < hours * cells; i++) lattice.ceilingM[i] = ceiling(i % cells % columns);
      edit?.(lattice);
      /** Reach due east from each column of the middle row. */
      const reaches: number[] = [];
      solveXcOpenGrid(lattice, polar, undefined, ({ dpNext }, f, cell) => {
        if (f === 0 && Math.floor(cell / columns) === 6) reaches[cell % columns] = dpNext[cell * DIRS + east]!;
        return 0;
      });
      return { reachM: reaches[origin % columns]!, reaches };
    };

    it('keeps flying when the next cell has a higher ceiling', () => {
      const level = solveEast(() => 2600);
      for (const ceiling of [(c: number) => 2300 + 12 * c, (c: number) => 2600 + (c % 2 ? 40 : -40), (c: number) => 2600 + 150 * Math.sin(c)]) {
        const varied = solveEast(ceiling);
        expect(varied.reachM).toBeGreaterThan(level.reachM * 0.85);
        expect(varied.reachM).toBeLessThan(level.reachM * 1.03);
      }
    });

    it('keeps the distance flown before a climb that outlasts the hour', () => {
      const { reachM } = solveEast(c => 2600 + (c % 2 ? 600 : -600), lattice => lattice.climbMps.fill(0.4));
      expect(reachM).toBeGreaterThan(5 * spacing);
    });

    it('charges the climb to a higher ceiling', () => {
      // High enough that both earn the full 8 km final glide.
      const level = solveEast(() => 3400).reachM, rising = solveEast(c => 3400 + 100 * c).reachM;
      const climbM = (100 / 2) * effectiveXcAirspeedMps(polar, 2) * (level / spacing);
      expect(level - rising).toBeGreaterThan(climbM * 0.5);
      expect(level - rising).toBeLessThan(climbM * 1.5);
    });

    it('still stops at a barrier beyond a climb', () => {
      const wall = 14, wallM = (wall - 0.5 - origin % columns) * spacing;
      for (const block of [
        (lattice: XcLattice) => { for (let r = 0; r < rows; r++) lattice.crestM[r * columns + wall] = 4000; },
        (lattice: XcLattice) => { for (let i = 0; i < hours * cells; i++) if (i % cells % columns === wall) lattice.hazard[i] = 1; }
      ]) {
        const { reachM } = solveEast(c => 2300 + 12 * c, block);
        expect(reachM).toBeGreaterThan(wallM * 0.6);
        expect(reachM).toBeLessThanOrEqual(wallM + 1);
      }
    });

    it('counts a flight that ends over water to the last shore', () => {
      const shore = 30, lake = (lattice: XcLattice) => { for (let i = 0; i < cells; i++) if (i % columns >= shore) lattice.land[i] = 0; };
      const { reaches } = solveEast(c => 2000 + 60 * Math.min(c, shore), lake);
      for (let column = 18; column < shore - 1; column++) {
        const shoreM = (shore - 0.5 - column) * spacing;
        expect(reaches[column]).toBeGreaterThan(shoreM * 0.98);
        expect(reaches[column]).toBeLessThanOrEqual(shoreM + 1);
      }
    });

    it('fits the largest triangle that can fly home across a gap in lift', () => {
      const size = 61, count = size * size, middle = 30 * size + 30, step = 4000;
      const axis = new Float32Array(count).fill(1 / step), zero = new Float32Array(count);
      const triangleM = (gapM: number) => {
        const lattice: XcLattice = {
          ...makeSyntheticLattice({ columns: size, rows: size, windU: 0, windV: 0, climbMps: 2, ceilingM: 2600 }),
          dxM: step, dyM: step, metricBasis: { dFxEast: axis, dFyNorth: axis, dFyEast: zero, dFxNorth: zero }
        };
        lattice.land.fill(1); lattice.groundM.fill(600); lattice.crestM.fill(750);
        for (let i = 0; i < lattice.hazard.length; i++) {
          const cell = i % count, offM = Math.hypot(cell % size - 30, Math.floor(cell / size) - 30) * step;
          if (offM > 46_000) lattice.hazard[i] = 1;
          // High enough to glide out across the gap, too low beyond it to glide back.
          if (offM >= gapM + step) lattice.ceilingM[i] = 1300;
          else if (offM >= gapM) { lattice.climbMps[i] = 0; lattice.crestM[cell] = 1000; }
        }
        return solveXcGrid(lattice, polar).triangleM[middle]!;
      };
      for (const [gapM, fitsM] of [[10_000, 33_000], [14_000, 34_000]] as const) {
        expect(triangleM(gapM)).toBeGreaterThan(fitsM);
        expect(triangleM(gapM)).toBeLessThan(3 * (gapM + step));
      }
    });
  });

  it('does not prune valid closed triangles with strong Leg-2 tailwinds exceeding 1.6x maxLatticeVAir (#1591)', () => {
    const columns = 49, rows = 49, cells = columns * rows, spacing = 3500;
    const cr = 24, cc = 24, origin = cr * columns + cc;
    const raw = makeSyntheticLattice({ columns, rows, windU: 0, windV: 0, climbMps: 2.0, ceilingM: 3200 });
    const axis = new Float32Array(cells).fill(1 / spacing), zero = new Float32Array(cells);
    const grid: XcLattice = {
      ...raw, frames: raw.frames.slice(0, 4), daylight: raw.daylight.slice().fill(0, 3 * cells), dxM: spacing, dyM: spacing,
      metricBasis: { dFxEast: axis, dFyNorth: axis, dFyEast: zero, dFxNorth: zero }
    };
    grid.covered.fill(1);
    grid.land.fill(1);
    grid.groundM.fill(600);
    grid.crestM.fill(750);
    grid.windU.fill(0);
    grid.windV.fill(0);
    // A quick climb from launch leaves the circuit nearly the whole window, so the jet wedge stays time-bound (#2405).
    grid.groundM[origin] = grid.crestM[origin] = 2600;
    // North wedge (d0=0, evaluated first) gets a modest tailwind on Leg 1 & Leg 3 (~117 km baseline, above the old 1.6x bound).
    // South-west wedge (d0=6 -> d2=8, Leg 2 heading 300° WNW) gets a 7.5 m/s tailwind along 300° (ux=-0.866, uy=+0.5)
    // on f=1 at origin (midFc=s2) and on f=1..2 across the Leg-2 chord zone (dr <= -5 && dc <= -1 && -dr > -dc * 0.65):
    // for hang-glider (vAir ~9.6 m/s), rgs2 ~17.1 m/s > 1.6 * vAir (~15.4 m/s) while keeping 210° crosswind rays fast (~6 m/s)!
    for (let f = 0; f < 3; f++) {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < columns; c++) {
          const dr = r - cr, dc = c - cc;
          const idx = f * cells + r * columns + c;
          if (dr > 0) {
            if (f <= 1) grid.windV[idx] = 2.1;
            if (f === 2) grid.windV[idx] = -2.1;
          }
          if ((f === 1 && dr === 0 && dc === 0) || (f >= 1 && dr <= -5 && dc <= -1 && -dr > -dc * 0.65)) {
            grid.windU[idx] = -6.5;
            grid.windV[idx] = 3.75;
          }
        }
      }
    }
    const polar = XC_POLAR_PRESETS['hang-glider'];
    const withJet = solveXcGrid(grid, polar).triangleM[origin]!;
    // Control: remove the SW Leg-2 jet so only the smaller north baseline remains
    const noJet: XcLattice = { ...grid, windU: grid.windU.slice(), windV: grid.windV.slice() };
    for (let f = 0; f < 3; f++) {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < columns; c++) {
          const dr = r - cr, dc = c - cc;
          if ((f === 1 && dr === 0 && dc === 0) || (f >= 1 && dr <= -5 && dc <= -1 && -dr > -dc * 0.65)) {
            const idx = f * cells + r * columns + c;
            noJet.windU[idx] = 0;
            noJet.windV[idx] = 0;
          }
        }
      }
    }
    const withoutJet = solveXcGrid(noJet, polar).triangleM[origin]!;
    expect(withJet).toBeGreaterThan(withoutJet + 1000);
  });

  it('matches Route Planner unwrapped-degree projected track on Lambert Conformal grids (#1591)', () => {
    const lambert: LambertConformalGrid = {
      kind: 'lambert-conformal',
      width: 140, height: 60,
      earthRadiusM: 6_371_229,
      centralMeridianDeg: 10, latitudeOfOriginDeg: 55,
      standardParallel1Deg: 50, standardParallel2Deg: 60,
      x0M: -280_000, y0M: -120_000, dxM: 4000, dyM: 4000,
      wrapLongitude: false
    };
    const geom = prepareGridGeometry(lambert);
    const cols = lambert.width, rows = lambert.height, cells = cols * rows;
    const lats = new Float64Array(cells), lons = new Float64Array(cells);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const ll = geom.gridToGeographic(c, r)!;
        lats[r * cols + c] = ll.lat;
        lons[r * cols + c] = ll.lon;
      }
    }
    const baseMs = Date.UTC(2026, 6, 15, 10, 0, 0);
    const frames: XcFrameMeta[] = Array.from({ length: 8 }, (_, i) => {
      const validMs = baseMs + i * 3_600_000;
      return { id: `f${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const F = frames.length;
    const latGrid: XcLattice = {
      model: 'rrfs', buildId: 'lambert-1591', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM: 4000, dyM: 4000,
      rowInvDx: computeRowInvDx(cols, rows, lats, lons, 4000),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(600), crestM: new Float32Array(cells).fill(700),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(3200), climbMps: new Float32Array(F * cells).fill(2.8),
      windU: new Float32Array(F * cells).fill(12), windV: new Float32Array(F * cells),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      daylight: new Uint8Array(F * cells).fill(1),
      projectToLattice: (la, lo) => {
        const g = geom.geographicToGrid(la, lo);
        return g ? { fx: g.x, fy: g.y } : null;
      }
    };

    const aTp = { lat: 55, lon: 6.5, groundM: 600 }, bTp = { lat: 55, lon: 13.5, groundM: 600 };
    const gA = geom.geographicToGrid(aTp.lat, aTp.lon)!, gB = geom.geographicToGrid(bTp.lat, bTp.lon)!;
    const distM = distanceM(aTp, bTp);
    expect(distM).toBeGreaterThan(400_000);

    // Collect exact cells visited by Route Planner (`pointAlong` linear unwrapped degrees + 10 km subsegments)
    const cum = cumulativeM([aTp, bTp]);
    const plannerCells = new Set<number>();
    const subCount = Math.ceil(distM / 10_000);
    for (let s = 0; s < subCount; s++) {
      const p0 = pointAlong([aTp, bTp], cum, (distM * s) / subCount);
      const p1 = pointAlong([aTp, bTp], cum, (distM * (s + 1)) / subCount);
      const gp0 = geom.geographicToGrid(p0.lat, p0.lon)!, gp1 = geom.geographicToGrid(p1.lat, p1.lon)!;
      ddaGridSegment(lambert, gp0.x, gp0.y, gp1.x, gp1.y, 0, 1, (col, row) => {
        if (col >= 0 && row >= 0) plannerCells.add(row * cols + col);
        return true;
      });
    }
    const midProj = geom.geographicToGrid(55, 10)!;
    const midRow = Math.round(midProj.y), midCol = Math.round(midProj.x);
    const chordMidRow = Math.round(0.5 * (gA.y + gB.y));
    expect(Math.abs(midRow - chordMidRow)).toBeGreaterThanOrEqual(1); // projected constant-lat curve bows away from straight grid chord!
    expect(plannerCells.has(midRow * cols + midCol)).toBe(true);

    const originCell = Math.round(gA.y) * cols + Math.round(gA.x);
    const graph = {
      vertices: [
        { tp: aTp, fx: gA.x, fy: gA.y, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: bTp, fx: gB.x, fy: gB.y, clipped: false, distM, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.of(0, distM, distM, 0),
      pairUx: Float32Array.of(0, 1, -1, 0),
      pairUy: new Float32Array(4)
    };
    const fly = (l: XcLattice) => createChainEvaluator(l, XC_POLAR_PRESETS['hang-glider'], graph, originCell, 600, [0, 1, 2, 3, 4, 5, 6, 7]).evalChain([0, 1], 0, 'open');
    expect(fly(latGrid)).not.toBeNull();

    // Poisoning the bowed midpoint cell visited by Route Planner (`55°N, 10°E`) rejects the leg in `leg-evaluator`
    const poisoned = { ...latGrid, hazard: latGrid.hazard.slice() };
    for (let f = 0; f < F; f++) poisoned.hazard[f * cells + midRow * cols + midCol] = 1;
    expect(fly(poisoned)).toBeNull();
  });

  it('aligns [0.28, 0.285) flat/FAI thresholds, skips empty airspace substeps, and ends flight at sunset (#1591, #2075)', () => {
    // 1. Triangle leg share in [0.28, 0.285) never emits inconsistent mode: 'flat' with xcMultiplier: 1.6
    const base = makeSyntheticLattice({ columns: 32, rows: 32, windU: 0, windV: 0, climbMps: 2.2, ceilingM: 2800 });
    const cols = base.columns, oCell = 16 * cols + 16;
    const oTp = { lat: base.lats[oCell]!, lon: base.lons[oCell]!, groundM: 600 };
    const mkTri = (bDeg: number) => {
      // Isosceles triangle with two equal 20 km legs separated by angle `bDeg`:
      // chord = 2 * R * sin(bDeg / 2), minShare = min(R, chord) / (2 * R + chord)
      const rad = (bDeg * Math.PI) / 180, R = 20_000;
      const dLat = (latM: number) => latM / 111_195;
      const dLon = (lonM: number) => lonM / (111_195 * Math.cos((oTp.lat * Math.PI) / 180));
      const tp1 = { lat: oTp.lat + dLat(R), lon: oTp.lon, groundM: 600 };
      const tp2 = { lat: oTp.lat + dLat(R * Math.cos(rad)), lon: oTp.lon + dLon(R * Math.sin(rad)), groundM: 600 };
      const l1 = locateLatticePoint(base, tp1.lat, tp1.lon), l2 = locateLatticePoint(base, tp2.lat, tp2.lon);
      const tps = [oTp, tp1, tp2];
      const d01 = distanceM(oTp, tp1), d12 = distanceM(tp1, tp2), d20 = distanceM(tp2, oTp);
      const verts = [
        { tp: oTp, fx: 16, fy: 16, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: tp1, fx: l1.fx, fy: l1.fy, clipped: false, distM: d01, azDeg: 0, score: 1 },
        { tp: tp2, fx: l2.fx, fy: l2.fy, clipped: false, distM: d20, azDeg: bDeg, score: 1 }
      ];
      const pairDistM = new Float64Array(9), pairUx = new Float32Array(9), pairUy = new Float32Array(9);
      for (let u = 0; u < 3; u++) {
        for (let v = 0; v < 3; v++) {
          if (u === v) continue;
          pairDistM[u * 3 + v] = distanceM(tps[u]!, tps[v]!);
          const dx = (tps[v]!.lon - tps[u]!.lon) * Math.cos((oTp.lat * Math.PI) / 180);
          const dy = tps[v]!.lat - tps[u]!.lat;
          const mag = Math.hypot(dx, dy) || 1;
          pairUx[u * 3 + v] = dx / mag;
          pairUy[u * 3 + v] = dy / mag;
        }
      }
      const ev = createChainEvaluator(base, XC_POLAR_PRESETS['pg-sport'], { vertices: verts, pairDistM, pairUx, pairUy }, oCell, 600, [0, 1, 2, 3, 4, 5, 6, 7]);
      return { ev, minSh: Math.min(d01, d12, d20) / (d01 + d12 + d20) };
    };
    // bDeg = 46.2° -> chord / (2R + chord) ≈ 0.2825, strictly inside [0.28, 0.285)
    const band = mkTri(46.2);
    expect(band.minSh).toBeGreaterThanOrEqual(FAI_SCORE_MIN_LEG_SHARE);
    expect(band.minSh).toBeLessThan(FAI_MIN_LEG_SHARE);
    expect(band.ev.evalChain([0, 1, 2, 0], 0, 'flat')).toBeNull();
    expect(band.ev.evalChain([0, 1, 2, 0], 0, 'fai')).toBeNull();

    // True flat (< 0.28) gets mode: 'flat', xcMultiplier: 1.4; true FAI (>= 0.285) gets mode: 'fai', xcMultiplier: 1.6
    const flatTri = mkTri(38);
    expect(flatTri.minSh).toBeLessThan(FAI_SCORE_MIN_LEG_SHARE);
    const flatRoute = flatTri.ev.evalChain([0, 1, 2, 0], 0, 'flat')!;
    expect(flatRoute).not.toBeNull();
    expect(flatRoute.mode).toBe('flat');
    expect(flatRoute.xcMultiplier).toBe(1.4);

    const faiTri = mkTri(60);
    expect(faiTri.minSh).toBeGreaterThanOrEqual(FAI_MIN_LEG_SHARE);
    const faiRoute = faiTri.ev.evalChain([0, 1, 2, 0], 0, 'fai')!;
    expect(faiRoute).not.toBeNull();
    expect(faiRoute.mode).toBe('fai');
    expect(faiRoute.xcMultiplier).toBe(1.6);

    // 2. Empty airspace index (`empty: true`) does not invoke per-substep airspace probes or shrink stepCapM
    let probeCalls = 0;
    const emptyAir = createXcAirspaceIndex(new Map());
    expect(emptyAir.empty).toBe(true);
    const trackedEmpty = {
      ...emptyAir,
      maxAltitudeM: (la: number, lo: number, g: number) => { probeCalls++; return emptyAir.maxAltitudeM(la, lo, g); },
      traceLeg: (la0: number, lo0: number, la1: number, lo1: number) => { probeCalls++; return emptyAir.traceLeg(la0, lo0, la1, lo1); }
    };
    const evEmpty = createChainEvaluator({ ...base, airspace: trackedEmpty }, XC_POLAR_PRESETS['pg-sport'], {
      vertices: [
        { tp: oTp, fx: 16, fy: 16, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: { lat: base.lats[16 * cols + 20]!, lon: base.lons[16 * cols + 20]!, groundM: 600 }, fx: 20, fy: 16, clipped: false, distM: 17_200, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.of(0, 17_200, 17_200, 0),
      pairUx: Float32Array.of(0, 1, -1, 0),
      pairUy: new Float32Array(4)
    }, oCell, 600, [0, 1, 2, 3, 4, 5, 6, 7]);
    probeCalls = 0;
    expect(evEmpty.evalChain([0, 1], 0, 'open')).not.toBeNull();
    expect(probeCalls).toBe(0);

    // 3. Flight ends at sunset at each cell (#2075): climbs go on after the last daylight hour, nothing lands after sunset.
    const eCols = 10, eRows = 5, eCells = eCols * eRows, eF = 4;
    const eSpacing = 12_000;
    const eFrames: XcFrameMeta[] = Array.from({ length: eF }, (_, i) => {
      const validMs = Date.UTC(2026, 6, 15, 17 + i, 0, 0);
      return { id: `e${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const eLats = Float64Array.from({ length: eCells }, (_, i) => 45 + (Math.floor(i / eCols) - 2) * (eSpacing / 111_195));
    const eLons = Float64Array.from({ length: eCells }, (_, i) => 6 + ((i % eCols) - 2) * (eSpacing / (111_195 * Math.cos(Math.PI / 4))));
    const eDaylight = new Uint8Array(eF * eCells);
    for (let f = 0; f < eF; f++) for (let i = 0; i < eCells; i++) eDaylight[f * eCells + i] = solarPosition(eLats[i]!, eLons[i]!, eFrames[f]!.validMs).isDaylight ? 1 : 0;
    const makeEastLat = (launchCeilM: number): XcLattice => {
      const ceilingM = new Float32Array(eF * eCells).fill(2800);
      for (let f = 0; f < eF; f++) {
        for (let r = 0; r < eRows; r++) for (let c = 0; c <= 2; c++) ceilingM[f * eCells + r * eCols + c] = launchCeilM;
      }
      return {
        model: 'icon-eu', buildId: 'sunset-2075', localSolarDate: '2026-07-15',
        columns: eCols, rows: eRows, dxM: eSpacing, dyM: eSpacing,
        rowInvDx: computeRowInvDx(eCols, eRows, eLats, eLons, eSpacing),
        wrapLongitude: false, frames: eFrames, lats: eLats, lons: eLons,
        groundM: new Float32Array(eCells).fill(600), crestM: new Float32Array(eCells).fill(750),
        covered: new Uint8Array(eCells).fill(1), land: new Uint8Array(eCells).fill(1),
        ceilingM, climbMps: new Float32Array(eF * eCells).fill(2.5),
        windU: new Float32Array(eF * eCells), windV: new Float32Array(eF * eCells),
        hazard: new Uint8Array(eF * eCells), unavailable: new Uint8Array(eF * eCells), daylight: eDaylight
      };
    };
    const eOrigCell = 2 * eCols + 2, eGoalCell = 2 * eCols + 6; // 4 * 12 km = 48 km east
    // 19:00 is the last daylight hour and the sun sets before 20:00.
    expect([0, 1, 2, 3].map(f => eDaylight[f * eCells + eGoalCell])).toEqual([1, 1, 1, 0]);
    const lastDayMs = eFrames[2]!.validMs, goalSunsetMs = cellSunsetMs(makeEastLat(2800), 2, eGoalCell);
    expect(goalSunsetMs - lastDayMs).toBeGreaterThan(15 * 60_000);
    // Sunset at goal is over 2 minutes before sunset at launch, so a landing between the two lands after sunset.
    const launchSunsetMs = cellSunsetMs(makeEastLat(2800), 2, eOrigCell);
    expect(launchSunsetMs - goalSunsetMs).toBeGreaterThan(2 * 60_000);
    const eOrigTp = { lat: eLats[eOrigCell]!, lon: eLons[eOrigCell]!, groundM: 600 };
    const eGoalTp = { lat: eLats[eGoalCell]!, lon: eLons[eGoalCell]!, groundM: 600 };
    const eDistM = distanceM(eOrigTp, eGoalTp);
    const eGraph = {
      vertices: [
        { tp: eOrigTp, fx: 2, fy: 2, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: eGoalTp, fx: 6, fy: 2, clipped: false, distM: eDistM, azDeg: 90, score: 1 }
      ],
      pairDistM: Float64Array.of(0, eDistM, eDistM, 0),
      pairUx: Float32Array.of(0, 1, -1, 0),
      pairUy: new Float32Array(4)
    };
    const sport = XC_POLAR_PRESETS['pg-sport'];
    const at = (ms: number) => ms - eFrames[0]!.validMs;
    // (a) A low launch ceiling (700 m above the crests) only reaches goal with climbs on the way. They go on after 19:00.
    const lowEastEv = createChainEvaluator(makeEastLat(1450), sport, eGraph, eOrigCell, 600, [0, 1, 2]);
    let lateMin = 0;
    while (lateMin < 150 && lowEastEv.evalChain([0, 1], 0, 'open', (lateMin + 1) * 60_000)) lateMin++;
    const lateClimb = lowEastEv.evalChain([0, 1], 0, 'open', lateMin * 60_000)!;
    expect(lateClimb.meanClimbMps).toBeGreaterThan(1);
    expect(Date.parse(lateClimb.arrivalTime)).toBeGreaterThan(lastDayMs + 10 * 60_000);
    expect(Date.parse(lateClimb.arrivalTime)).toBeLessThanOrEqual(goalSunsetMs);
    // (b) A high ceiling flies to goal by sunset there, or not at all.
    const highEastEv = createChainEvaluator(makeEastLat(2800), sport, eGraph, eOrigCell, 600, [0, 1, 2]);
    const glide = highEastEv.evalChain([0, 1], 0, 'open', 0)!;
    const glideMs = Date.parse(glide.arrivalTime) - eFrames[0]!.validMs;
    expect(highEastEv.evalChain([0, 1], 0, 'open', at(goalSunsetMs - glideMs + 60_000))).toBeNull();
    const lastGlide = highEastEv.evalChain([0, 1], 0, 'open', at(goalSunsetMs - glideMs - 60_000))!;
    expect(lastGlide).not.toBeNull();
    expect(Date.parse(lastGlide.arrivalTime)).toBeLessThanOrEqual(goalSunsetMs);
  });

  it('reads a launch from the reach from cloud base once the climb from the ground tops out (#2322)', () => {
    const polar = XC_POLAR_PRESETS['pg-sport'];
    const base = makeSyntheticLattice({ columns: 12, rows: 12, frameCount: 4, windU: 0, windV: 0, climbMps: 1.8, ceilingM: 2600 });
    const cells = base.columns * base.rows, c = 6 * base.columns + 6, F = base.frames.length, spacing = 40_000;
    base.covered.fill(1);
    base.land.fill(1);
    base.groundM.fill(600);
    base.crestM.fill(750);
    const axis = new Float32Array(cells).fill(1 / spacing), zero = new Float32Array(cells);
    const lat: XcLattice = { ...base, dxM: spacing, dyM: spacing, metricBasis: { dFxEast: axis, dFyNorth: axis, dFyEast: zero, dFxNorth: zero } };
    const fromBaseM: number[] = [];
    const { openM } = solveXcOpenGrid(lat, polar, undefined, ({ dpNext }, f, cell) => {
      if (cell === c) fromBaseM[f] = Math.max(...dpNext.subarray(cell * DIRS, (cell + 1) * DIRS));
      return 0;
    });
    const share = (2600 - 600) / 1.8 / 3600;
    for (let f = 0; f < F - 2; f++) {
      expect(fromBaseM[f]! - fromBaseM[f + 1]!).toBeGreaterThan(10_000); // the day shortens, so the timing matters
      expect(openM[f * cells + c]).toBeCloseTo(fromBaseM[f]! + share * (fromBaseM[f + 1]! - fromBaseM[f]!), -1);
    }
    // At the last daylight frame the reach runs toward 0 at sunset, an hour away or less.
    expect(openM[(F - 2) * cells + c]).toBeLessThanOrEqual(fromBaseM[F - 2]! * (1 - share) + 1);
  });

  it('counts SFC and AGL airspace floors from the lowest ground, and all else from the cell ground (#1987)', () => {
    const at = [46, 7] as const, leg = [45.95, 6.95, 46.05, 7.05] as const;
    const box = (f: string, t: string, k = 'nogo') => ({ ...limitBox(45.9, 46.1, 6.9, 7.1, f, k), t });
    // Mean ground 1,500 m, lowest 600 m: a floor 300 m above ground caps at 600 + 300 - 30 m.
    const agl = boxAir([box('300 m GND', '195 FL STD')]);
    expect(agl.maxAltitudeM(...at, 1500, 600)).toBe(870);
    expect(agl.maxAltitudeM(...at, 1500)).toBe(1770);
    expect(agl.traceLeg(...leg).maxAltitudeM(0, 1, 1500, 600)).toBe(870);
    expect(agl.blockingCeiling(...at, 1500, 600)).toEqual({ kind: 'ceiling', floorM: 300, datum: 'AGL' });
    // A control zone from 1,000 m MSL holds the 1,500 m ground at the surface, and its gliding sector SFC-3,000 m opens it.
    const ctl = boxAir([box('1000 m MSL', '195 FL STD', 'ctl'), box('0 m GND', '3000 m MSL', 'notice')]);
    expect(ctl.maxAltitudeM(...at, 1500, 600)).toBe(2970);
    expect(ctl.traceLeg(...leg).maxAltitudeM(0, 1, 1500, 600)).toBe(2970);
    // A danger area SFC-600 m AGL keeps the cell ground (ADR 0015): it still marks a flight at 2,080 m.
    const danger = boxAir([box('0 m GND', '600 m GND', 'danger')]);
    expect(danger.touchesDanger(...at, 1500, 2080)).toBe(true);
    expect(danger.traceLeg(...leg).touchesDanger(0, 1, 1500, 2080, 2080)).toBe(true);
  });

  it('blanks a cell under an AGL floor over its lowest ground on the map and in the finder, and a launch of known height climbs out from it (#1987)', () => {
    const base = makeSyntheticLattice({ columns: 11, rows: 11, windU: 1, windV: 0, climbMps: 1.8, ceilingM: 2600 });
    const cells = base.columns * base.rows, F = base.frames.length, c = (cells - 1) / 2, polar = XC_POLAR_PRESETS['pg-sport'];
    base.groundM.fill(1500);
    base.crestM.fill(1500);
    const lattice = (low: number): XcLattice => {
      const lowGroundM = base.groundM.slice();
      lowGroundM[c] = low;
      return {
        ...base, lowGroundM, airspace: boxAir([limitBox(44, 47, 4, 8, '600 m GND')]),
        hazardMask: new Uint8Array(F * cells), windOnlyHazard: new Uint8Array(F * cells), windLayerQ: new Uint8Array(F * cells), windTermQ: new Uint8Array(F * cells)
      };
    };
    const origin = { lat: base.lats[c]!, lon: base.lons[c]! };
    // Over the 1,500 m ground the cap is 2,070 m; over a 600 m valley in the same cell it is 1,170 m, below the crest.
    expect(solveXcOpenGrid(lattice(1500), polar).dayPeakOpenM[c]).toBeGreaterThan(0);
    expect(suggestXcRoutes(lattice(1500), origin, { polar: 'pg-sport' }).routes.length).toBeGreaterThan(0);
    expect(solveXcOpenGrid(lattice(600), polar).dayPeakOpenM[c]).toBe(0);
    const blocked = suggestXcRoutes(lattice(600), origin, { polar: 'pg-sport' });
    expect(blocked.routes).toHaveLength(0);
    expect(blocked.summary.unflyableDetail).toEqual({ cause: 'airspace-ceiling', scope: 'start', ceilingM: 600, ceilingDatum: 'AGL' });
    // A launch of known height counts its own climb-out from its own ground; legs over the cell still count from its lowest.
    expect(resolveOriginAir(lattice(600), polar, c, origin.lat, origin.lon, 1500).airMax).toBe(2070);
    expect(resolveOriginAir(lattice(600), polar, c, origin.lat, origin.lon, null).airMax).toBe(1170);
  });

  it('ends the map and the finder at the same sunset in uniform weather, hourly and 3-hourly (#2075, #2322)', () => {
    const C = 60, cells = C * C, k = 3, dxM = 4300 * k, dyM = 4450 * k, sport = XC_POLAR_PRESETS['pg-sport'];
    const lats = new Float64Array(cells), lons = new Float64Array(cells);
    for (let r = 0; r < C; r++) for (let c = 0; c < C; c++) { lats[r * C + c] = 46 + (C / 2 - r) * 0.04 * k; lons[r * C + c] = 6.2 + (c - C / 2) * 0.055 * k; }
    const oCell = (C / 2) * C + C / 2;
    for (const stepH of [1, 3]) {
      const frames: XcFrameMeta[] = [];
      for (let h = 3; h <= 21 + stepH; h += stepH) { const validMs = Date.UTC(2026, 6, 15, h); frames.push({ id: `h${h}`, validTime: new Date(validMs).toISOString(), validMs }); }
      const F = frames.length, daylight = new Uint8Array(F * cells), climbMps = new Float32Array(F * cells), ceilingM = new Float32Array(F * cells).fill(NaN);
      for (let f = 0; f < F; f++) for (let i = 0; i < cells; i++) {
        if (!solarPosition(lats[i]!, lons[i]!, frames[f]!.validMs).isDaylight) continue;
        daylight[f * cells + i] = 1; climbMps[f * cells + i] = 1.8; ceilingM[f * cells + i] = 2600;
      }
      const lattice: XcLattice = {
        model: 'icon-eu', buildId: 'sunset-2075', localSolarDate: '2026-07-15', columns: C, rows: C, dxM, dyM,
        rowInvDx: computeRowInvDx(C, C, lats, lons, dxM), wrapLongitude: false, frames, lats, lons,
        groundM: new Float32Array(cells).fill(600), crestM: new Float32Array(cells).fill(750),
        covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1), ceilingM, climbMps,
        windU: new Float32Array(F * cells).fill(1), windV: new Float32Array(F * cells).fill(0.5),
        hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells), daylight
      };
      const map = solveXcOpenGrid(lattice, sport, { allowWindHazard: true });
      const open = suggestXcRoutes(lattice, { lat: lats[oCell]!, lon: lons[oCell]! }, { polar: 'pg-sport', mode: 'open' }).routes.find(r => r.mode === 'open')!;
      // The map times the climb from launch and ends its final glide by sunset (#2322): its peak reads as the finder's route.
      // Before, hourly 445 vs 416 km and 3-hourly 389 vs 360 km; now 427 vs 416 and 373 vs 360.
      expect(Math.abs(map.dayPeakOpenM[oCell]! / 1000 - open.distanceKm)).toBeLessThan(0.05 * open.distanceKm);
    }
  });

  it('ends flight at the last frame where the run ends in daylight, on the map and in the finder, and says so (#2323, #2370)', () => {
    const C = 40, cells = C * C, oCell = (C / 2) * C + C / 2, sport = XC_POLAR_PRESETS['pg-sport'];
    const lats = new Float64Array(cells), lons = new Float64Array(cells);
    for (let r = 0; r < C; r++) for (let c = 0; c < C; c++) { lats[r * C + c] = 46 + (C / 2 - r) * 0.04; lons[r * C + c] = 6.2 + (c - C / 2) * 0.055; }
    // The run ends at 12Z, early afternoon at 46N 6E.
    const frames: XcFrameMeta[] = [9, 10, 11, 12].map(h => { const validMs = Date.UTC(2026, 6, 15, h); return { id: `h${h}`, validTime: new Date(validMs).toISOString(), validMs }; });
    const F = frames.length, lastMs = frames[F - 1]!.validMs;
    const lattice: XcLattice = {
      model: 'icon-eu', buildId: 'horizon-2323', localSolarDate: '2026-07-15', columns: C, rows: C, dxM: 4300, dyM: 4450,
      rowInvDx: computeRowInvDx(C, C, lats, lons, 4300), wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(600), crestM: new Float32Array(cells).fill(750),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(2600), climbMps: new Float32Array(F * cells).fill(1.8),
      windU: new Float32Array(F * cells).fill(1), windV: new Float32Array(F * cells).fill(0.5),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells), daylight: new Uint8Array(F * cells).fill(1)
    };
    const map = solveXcOpenGrid(lattice, sport, { allowWindHazard: true });
    expect(map.openM[(F - 1) * cells + oCell]).toBe(0);
    expect(map.openM[(F - 2) * cells + oCell]!).toBeGreaterThan(0);
    const origin = { lat: lats[oCell]!, lon: lons[oCell]! };
    const est = suggestXcRoutes(lattice, origin, { polar: 'pg-sport' });
    const flown = [...est.routes, ...(est.alternatives ?? [])];
    expect(flown.length).toBeGreaterThan(0);
    for (const r of flown) expect(Date.parse(r.arrivalTime)).toBeLessThanOrEqual(lastMs);
    expect(suggestXcRoutes(lattice, origin, { polar: 'pg-sport', preferredStartMs: lastMs + 1_500_000 }).summary.unflyableReason).toBe('no-daylight');
    // A slice of a longer run keeps the hour after its last frame, as before.
    const slice = { ...lattice, horizonMs: lastMs + 3 * 3_600_000 };
    expect(solveXcOpenGrid(slice, sport, { allowWindHazard: true }).openM[(F - 1) * cells + oCell]!).toBeGreaterThan(0);
    expect(suggestXcRoutes(slice, origin, { polar: 'pg-sport' }).routes.some(r => Date.parse(r.arrivalTime) > lastMs)).toBe(true);
    // The reply says where the forecast ends (#2370), also when nothing flies, and only where the run cut the day.
    expect(est.summary.forecastEndsAt).toBe(frames[F - 1]!.validTime);
    expect(suggestXcRoutes(lattice, origin, { polar: 'pg-sport', preferredStartMs: lastMs + 1_500_000 }).summary.forecastEndsAt).toBe(frames[F - 1]!.validTime);
    expect(suggestXcRoutes(slice, origin, { polar: 'pg-sport' }).summary.forecastEndsAt).toBeUndefined();
    // Sunset is about 19:20Z here: a run ending at 19Z or later loses no daylight worth naming.
    for (const end of [19, 21]) {
      const late = [end - 3, end - 2, end - 1, end].map(h => { const validMs = Date.UTC(2026, 6, 15, h); return { id: `h${h}`, validTime: new Date(validMs).toISOString(), validMs }; });
      expect(suggestXcRoutes({ ...lattice, frames: late }, origin, { polar: 'pg-sport' }).summary.forecastEndsAt).toBeUndefined();
    }
    expect(routeEstimateResponseSchema.safeParse(est).success).toBe(true);
  });

  it('matches wholeDomain vs inland window hazard/unavailable on 1-cell low-cloud/unavailable inputs and checks all 4 atEdge corners (#1589)', async () => {
    // High-res 64×64 regional grid (~1.5 km spacing -> xcStride = 4 -> 16×16 lattice), with stride 1, 2, 4 field pyramids.
    const nativeGrid: RegularLatLonGrid = {
      kind: 'regular-latlon', width: 64, height: 64, lat0: 46.0, lon0: 7.0,
      dx: 0.02, dy: 0.0135, wrapLongitude: false, earthRadiusM: 6_371_229
    };
    const fineGrid: RegularLatLonGrid = { ...nativeGrid, width: 128, height: 128, dx: 0.01, dy: 0.00675 };
    const frames: XcFrameMeta[] = [{ id: 'f012', validTime: '2026-07-15T12:00:00.000Z', validMs: Date.UTC(2026, 6, 15, 12) }];
    const baseFields = [
      { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING, value: 600 },
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']!, value: 2.2 },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']!, value: 2600 },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']!, value: 4.0 },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']!, value: 0 },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']!, value: 7 },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']!, value: 100 }
    ];
    const shard = [{ count: 64, bytes: 1, sha256: 'a', indexSha256: 'b' }];
    const levels = [{ stride: 1 }, { stride: 2 }, { stride: 4 }];

    // Native cell specs per anomaly (each placed in a separate 4×4 lattice cell on row r = 8 -> native y = 32..35):
    // c = 4 (x=16..19): 1-cell low-cloud ridge (CLOUD_HILLS | CLOUD_CUMULUS, LCL 850 m over 600 m crest)
    // c = 5 (x=20..23): 1-cell unavailable surface-lcl-msl
    // c = 6 (x=24..27): 1-cell unavailable wind-gust-10m
    // c = 7 (x=28..31): 1-cell unavailable star-rating
    // c = 8 (x=32..35): 1-cell STATUS_NO_LIFT + 1-cell STATUS_UNAVAILABLE star-rating
    // c = 9 (x=36..39): 1-cell extreme gust (20 m/s)
    // c = 10 (x=40..43): 1-cell unavailable cape-jkg
    // c = 11 (x=44..47): clean flyable cell
    // c = 12 (x=48..51): 1-cell high CAPE (500 J/kg) + 0.2 mm/h moist rain + moderate gust (15.3 m/s) -> convective, never windOnlyHazard
    // Note: v6 coarse wind-gust-10m cells store a single uint16 + 2-bit status, so if an extreme gust and STATUS_UNAVAILABLE coexist
    // in the same coarse block, conservative unavailability writes STATUS_UNAVAILABLE (blocking safely via unavailable=1 / severeUnavailable=1).
    const nativeCell = (layer: string, x: number, y: number, defVal: number): [number, number] => {
      if (y === 33) {
        if (layer === 'surface-lcl-msl' && x === 17) return [850, STATUS_VALID | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT)];
        if (layer === 'surface-lcl-msl' && x === 21) return [0, STATUS_UNAVAILABLE];
        if (layer === 'wind-gust-10m' && x === 25) return [0, STATUS_UNAVAILABLE];
        if (layer === 'star-rating' && x === 29) return [0, STATUS_UNAVAILABLE];
        if (layer === 'star-rating' && x === 33) return [0, STATUS_NO_LIFT | (15 << STAR_HAZARD_SHIFT)];
        if (layer === 'star-rating' && x === 34) return [0, STATUS_UNAVAILABLE];
        if (layer === 'wind-gust-10m' && x === 37) return [20, STATUS_VALID];
        if (layer === 'cape-jkg' && x === 41) return [0, STATUS_UNAVAILABLE];
        if (layer === 'cape-jkg' && x === 49) return [500, STATUS_VALID];
        if (layer === 'precip-rate' && x === 49) return [0.2, STATUS_VALID];
        if (layer === 'wind-gust-10m' && x === 49) return [15.3, STATUS_VALID];
      }
      return [defVal, STATUS_VALID];
    };

    const readStrides = new Map<string, number[]>();
    const makeMultiStrideProvider = (outsideLiftAt?: [number, number], coarseBenignGust = false): MapDataChunkProvider => ({
      async readFrame(frameId) {
        return {
          version: 6, frame: frameId, levels: 1, tileSize: 16, fineTileSize: 64 as const,
          wind: [], fine: [],
          overview: [{ stride: 2, shards: shard }],
          lift: [{ stride: 2, shards: shard }],
          fields: baseFields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels, shards: shard }))
        };
      },
      async readSpans(_fr, kind, _s, chunkBytes, spans) {
        const map = new Map<number, Uint8Array>();
        for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
          if (kind === 'lift-2') {
            const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
            const tx = (id % 2) * 32, ty = ((id / 2) | 0) * 32;
            for (let i = 0; i < 1024; i++) {
              const x = tx + (i % 32), y = ty + ((i / 32) | 0);
              const isOut = outsideLiftAt && x === outsideLiftAt[0] && y === outsideLiftAt[1];
              dv.setUint16(i * 6, encodeLift(2600), true);
              dv.setUint16(i * 6 + 2, encodeLift(2000), true);
              dv.setUint8(i * 6 + 4, isOut ? STATUS_OUTSIDE : STATUS_VALID);
            }
            map.set(id, toBytePlanes(raw, 6));
          } else if (kind === 'overview-2') {
            map.set(id, encodeOverviewMode(new Float32Array(1024).fill(3), new Float32Array(1024), new Uint8Array(1024).fill(STATUS_VALID)));
          } else {
            const fd = baseFields.find(f => `field-${f.layer}` === kind)!;
            const stride = levels[id]!.stride;
            (readStrides.get(fd.layer) ?? readStrides.set(fd.layer, []).get(fd.layer)!).push(stride);
            // Match batch encoders (`encodeFieldLevel`, `encodeStarTile`): `surface-lcl-msl` and `precip-rate` are always read at stride 1.
            if (stride > 1 && (fd.layer === 'surface-lcl-msl' || fd.layer === 'precip-rate')) {
              throw new Error(`Unexpected coarse stride ${stride} read for ${fd.layer}`);
            }
            const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
            const side = Math.ceil(64 / stride);
            for (let cy = 0; cy < side; cy++) for (let cx = 0; cx < side; cx++) {
              let anyUnav = false, maxVal = -Infinity, hazCnt = 0, valCnt = 0;
              for (let dy = 0; dy < stride; dy++) for (let dx = 0; dx < stride; dx++) {
                const [v, fl] = nativeCell(fd.layer, cx * stride + dx, cy * stride + dy, fd.value);
                const st = fl & STATUS_MASK;
                if (st === STATUS_UNAVAILABLE) anyUnav = true;
                else if (st === STATUS_NO_LIFT) hazCnt++;
                else if (st === STATUS_VALID) {
                  valCnt++;
                  if (v > maxVal) maxVal = v;
                }
              }
              let val = fd.value, fl = STATUS_VALID;
              if (stride === 1) {
                [val, fl] = nativeCell(fd.layer, cx, cy, fd.value);
              } else if (fd.layer === 'wind-gust-10m') {
                if (coarseBenignGust) { val = fd.value; fl = STATUS_VALID; }
                else if (anyUnav) { val = 0; fl = STATUS_UNAVAILABLE; }
                else { val = maxVal; fl = STATUS_VALID; }
              } else if (fd.layer === 'star-rating') {
                const share = valCnt + hazCnt > 0 ? hazCnt / (valCnt + hazCnt) : 0;
                const raw15 = Math.round(share * 15);
                const haz15 = share > 0 && raw15 === 0 ? 1 : raw15;
                if (valCnt + hazCnt === 0 || anyUnav) { val = 0; fl = STATUS_UNAVAILABLE | (haz15 << STAR_HAZARD_SHIFT); }
                else { val = fd.value; fl = (share >= 0.5 ? STATUS_NO_LIFT : STATUS_VALID) | (haz15 << STAR_HAZARD_SHIFT); }
              } else if (fd.layer === 'cape-jkg') {
                if (anyUnav) { val = 0; fl = STATUS_UNAVAILABLE; }
                else { val = maxVal; fl = STATUS_VALID; }
              }
              const pos = (cy * 64 + cx) * 3;
              dv.setUint16(pos, (fl & STATUS_MASK) < STATUS_UNAVAILABLE ? Math.round(val * fd.scale) + fd.offset : 0, true);
              dv.setUint8(pos + 2, fl);
            }
            map.set(id, toBytePlanes(raw, 3));
          }
        }
        return map;
      }
    });

    const whole = await buildMapDataXcLattice({
      model: 'test', buildId: 'whole-1589', localSolarDate: '2026-07-15', nativeGrid, fineGrid, frames,
      provider: makeMultiStrideProvider()
    });
    expect(readStrides.get('surface-lcl-msl')).toEqual([1]);
    expect(readStrides.get('precip-rate')).toEqual([1]);
    expect(readStrides.get('wind-gust-10m')).toEqual([1]);
    expect(readStrides.get('star-rating')).toEqual([1]);
    expect(readStrides.get('cape-jkg')).toEqual([4]);

    readStrides.clear();
    // Inland window centered on c = 8, r = 8 covering c = 4..12, r = 4..12 with zero STATUS_OUTSIDE cells.
    const winOrigin = { lat: 46.0 + (8 * 4 + 1.5) * 0.0135, lon: 7.0 + (8 * 4 + 1.5) * 0.02, radiusM: 25_000 };
    const inland = await buildMapDataXcLattice({
      model: 'test', buildId: 'inland-1589', localSolarDate: '2026-07-15', nativeGrid, fineGrid, frames,
      window: winOrigin, provider: makeMultiStrideProvider()
    });
    // Inland window keeps stride 1 for surface-lcl-msl/precip-rate and reads coarse stride 4 for wind-gust-10m/star-rating/cape-jkg.
    expect(readStrides.get('surface-lcl-msl')).toEqual([1]);
    expect(readStrides.get('precip-rate')).toEqual([1]);
    expect(readStrides.get('wind-gust-10m')).toEqual([4]);
    expect(readStrides.get('star-rating')).toEqual([4]);
    expect(readStrides.get('cape-jkg')).toEqual([4]);

    for (const [col, wantHaz, wantUnav, wantWindOnly] of [
      [4, 1, 0, 0], // 1-cell low-cloud ridge
      [5, 0, 1, 0], // 1-cell unavailable LCL
      [6, 0, 1, 0], // 1-cell unavailable gust
      [7, 0, 1, 0], // 1-cell unavailable star-rating
      [8, 1, 1, 0], // 1-cell NO_LIFT + 1-cell UNAVAILABLE star-rating
      [9, 1, 0, 0], // 1-cell extreme gust
      [10, 0, 1, 0], // 1-cell unavailable CAPE
      [11, 0, 0, 0], // clean flyable reference
      [12, 1, 0, 0] // 1-cell max-pooled high CAPE + moist rain -> convective, never windOnlyHazard
    ] as const) {
      const lat = 46.0 + (8 * 4 + 1.5) * 0.0135, lon = 7.0 + (col * 4 + 1.5) * 0.02;
      const wCell = locateLatticePoint(whole, lat, lon).cell;
      const iCell = locateLatticePoint(inland, lat, lon).cell;
      expect([whole.hazard[wCell], whole.unavailable[wCell], whole.windOnlyHazard![wCell]]).toEqual([wantHaz, wantUnav, wantWindOnly]);
      expect([inland.hazard[iCell], inland.unavailable[iCell], inland.windOnlyHazard![iCell]]).toEqual([wantHaz, wantUnav, wantWindOnly]);
      expect(inland.severeHazard![iCell]).toBe(whole.severeHazard![wCell]);
      expect(inland.severeUnavailable![iCell]).toBe(whole.severeUnavailable![wCell]);
    }

    // Verify atEdge checks ALL 4 lift-footprint corners of cell (c = 9, r = 8) [lx = 36..39, ly = 32..35]:
    // (lx0, ly0)=(36, 32), (lx1, ly0)=(39, 32), (lx0, ly1)=(36, 35), (lx1, ly1)=(39, 35).
    for (const [label, corner] of [
      ['top-left', [36, 32] as [number, number]],
      ['top-right', [39, 32] as [number, number]],
      ['bottom-left', [36, 35] as [number, number]],
      ['bottom-right', [39, 35] as [number, number]],
      ['none', undefined]
    ] as const) {
      readStrides.clear();
      const lat = await buildMapDataXcLattice({
        model: 'test', buildId: `edge-${label}`, localSolarDate: '2026-07-15', nativeGrid, fineGrid, frames,
        window: winOrigin, provider: makeMultiStrideProvider(corner, true)
      });
      const gustCell = locateLatticePoint(lat, 46.0 + (8 * 4 + 1.5) * 0.0135, 7.0 + (9 * 4 + 1.5) * 0.02).cell;
      if (corner) {
        expect(readStrides.get('wind-gust-10m')).toEqual([1]);
        expect(readStrides.get('star-rating')).toEqual([1]);
        expect(lat.hazard[gustCell]).toBe(1); // detected native 20 m/s gust via stride-1 edge fallback
      } else {
        expect(readStrides.get('wind-gust-10m')).toEqual([4]);
        expect(readStrides.get('star-rating')).toEqual([4]);
        expect(lat.hazard[gustCell]).toBe(0); // stayed on coarse benign stride-4
      }
    }
  });

  it('discovers full-length narrow E-W valley flat triangles with dAz > 148 deg (#1593)', () => {
    const cols = 31, rows = 15, cells = cols * rows, F = 8, dxM = 4000, dyM = 4000;
    const baseMs = Date.UTC(2026, 6, 15, 9, 0, 0);
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = baseMs + i * 3_600_000;
      return { id: `v${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lat0 = 46.5, lon0 = 8.0;
    const lats = Float64Array.from({ length: cells }, (_, i) => lat0 + (7 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => lon0 + ((i % cols) - 15) * (dxM / (111_195 * Math.cos(lat0 * Math.PI / 180))));
    const crestM = new Float32Array(cells).fill(3400);
    const groundM = new Float32Array(cells).fill(600);
    // Open narrow 2-row E-W valley floor (rows 6..7, 4 km N-S separation) so full-length flat triangles need dAz ≈ 162°
    for (let c = 3; c <= 27; c++) { crestM[6 * cols + c] = 700; crestM[7 * cols + c] = 700; }
    const valleyLat: XcLattice = {
      model: 'icon-ch1', buildId: 'valley-1593', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons, groundM, crestM,
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(2800), climbMps: new Float32Array(F * cells).fill(2.4),
      windU: new Float32Array(F * cells), windV: new Float32Array(F * cells),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      daylight: new Uint8Array(F * cells).fill(1)
    };
    const oCell = 6 * cols + 15;
    const res = suggestXcRoutes(valleyLat, { lat: lats[oCell]!, lon: lons[oCell]!, groundM: 600 }, { mode: 'flat', polar: 'pg-sport' });
    const flat = res.routes.find(r => r.mode === 'flat');
    expect(flat).toBeDefined();
    expect(flat!.distanceKm).toBeGreaterThan(100);
    const az1 = bearingDeg(flat!.turnpoints[0]!, flat!.turnpoints[1]!);
    const az2 = bearingDeg(flat!.turnpoints[0]!, flat!.turnpoints[2]!);
    let dAz = Math.abs(az1 - az2);
    if (dAz > 180) dAz = 360 - dAz;
    expect(dAz).toBeGreaterThan(148);
    expect(dAz).toBeLessThanOrEqual(172);
  });

  it('discovers long eastward tasks from western-edge regional origins without domRad halving (#1593)', () => {
    const cols = 60, rows = 20, cells = cols * rows, F = 8, dxM = 4000, dyM = 4000;
    const baseMs = Date.UTC(2026, 6, 15, 9, 0, 0);
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = baseMs + i * 3_600_000;
      return { id: `r${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lat0 = 46.5, lon0 = 7.0;
    const lats = Float64Array.from({ length: cells }, (_, i) => lat0 + (10 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => lon0 + (i % cols) * (dxM / (111_195 * Math.cos(lat0 * Math.PI / 180))));
    const rectLat: XcLattice = {
      model: 'icon-ch1', buildId: 'border-1593', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(600), crestM: new Float32Array(cells).fill(700),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(3000), climbMps: new Float32Array(F * cells).fill(2.6),
      windU: new Float32Array(F * cells).fill(4.0), windV: new Float32Array(F * cells),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      daylight: new Uint8Array(F * cells).fill(1)
    };
    const oCell = 10 * cols + 2; // 8 km from western border, 228 km to eastern edge (old symmetric domRad capped at ~38 km)
    const res = suggestXcRoutes(rectLat, { lat: lats[oCell]!, lon: lons[oCell]!, groundM: 600 }, { polar: 'pg-sport' });
    expect(res.summary.maxOpenKm).toBeGreaterThan(150);
    expect(res.summary.maxOutAndReturnKm).toBeGreaterThan(110);
  });

  it('diversifies activeStarts to find calm midday FAI triangles despite strong morning wind (#1593)', () => {
    const cols = 48, rows = 28, cells = cols * rows, F = 8, dxM = 5000, dyM = 5000;
    const baseMs = Date.UTC(2026, 6, 15, 8, 0, 0);
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = baseMs + i * 3_600_000;
      return { id: `m${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lat0 = 45.8, lon0 = 6.2;
    const lats = Float64Array.from({ length: cells }, (_, i) => lat0 + (14 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => lon0 + ((i % cols) - 10) * (dxM / (111_195 * Math.cos(lat0 * Math.PI / 180))));
    const windU = new Float32Array(F * cells).fill(0.5);
    const climbMps = new Float32Array(F * cells).fill(2.2);
    // Frames 0..3: strong morning wind (10.5 m/s -> huge downwind openM, impossible upwind closure); frames 4..7: calm midday
    for (let f = 0; f < 4; f++) {
      windU.fill(10.5, f * cells, (f + 1) * cells);
      climbMps.fill(1.6, f * cells, (f + 1) * cells);
    }
    const lat: XcLattice = {
      model: 'icon-eu', buildId: 'starts-1593', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(600), crestM: new Float32Array(cells).fill(700),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(2800), climbMps,
      windU, windV: new Float32Array(F * cells),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      // The day ends at 15:00 with the last frame.
      daylight: new Uint8Array(F * cells).fill(1).fill(0, (F - 1) * cells)
    };
    const oCell = 14 * cols + 10;
    const origin = { lat: lats[oCell]!, lon: lons[oCell]!, groundM: 600 };
    const solved = solveXcOpenGrid(lat, XC_POLAR_PRESETS['pg-sport'], { allowWindHazard: true });
    // Confirm all 4 windy morning frames strictly outrank calm midday frame 4 on downwind openM
    for (let f = 0; f < 4; f++) expect(solved.openM[f * cells + oCell]!).toBeGreaterThan(solved.openM[4 * cells + oCell]!);

    const res = suggestXcRoutes(lat, origin, { polar: 'pg-sport' });
    const open = res.routes.find(r => r.mode === 'open');
    const fai = res.routes.find(r => r.mode === 'fai');
    expect(open).toBeDefined();
    expect(open!.startFrame).toBe('m0');
    expect(fai).toBeDefined();
    // Climbs last of the morning wind, or starts once it has dropped.
    expect(['m3', 'm4']).toContain(fai!.startFrame);
    expect(fai!.distanceKm).toBeGreaterThan(50);

    // Unavailable next-frame NaN wind (f=3 after valid start f=2) must not poison closedRank sorting in heuristic mode
    const nanWindLat: XcLattice = {
      ...lat,
      windU: lat.windU.slice(),
      windV: lat.windV.slice(),
      unavailable: lat.unavailable.slice()
    };
    nanWindLat.unavailable[3 * cells + oCell] = 1;
    nanWindLat.windU[3 * cells + oCell] = Number.NaN;
    nanWindLat.windV[3 * cells + oCell] = Number.NaN;
    const nanWindRes = suggestXcRoutes(nanWindLat, origin, { polar: 'pg-sport' });
    const nanWindFai = nanWindRes.routes.find(r => r.mode === 'fai');
    expect(nanWindFai).toBeDefined();
    expect(nanWindFai!.startFrame).toBe('m4');
    expect(nanWindFai!.distanceKm).toBeGreaterThan(50);
  });

  it('supports 2-leg open pairs across full V and the 500 m lGnd NaN fallback (#1593)', () => {
    // 1. 2-leg open route across full V: far vertex > 245 km (MAX_SUGGESTED_ROUTE_M * 0.49) only exists at index >= triVertexLimit
    const cols = 45, rows = 15, cells = cols * rows, F = 8, dxM = 10_000, dyM = 10_000;
    const baseMs = Date.UTC(2026, 6, 15, 9, 0, 0);
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = baseMs + i * 3_600_000;
      return { id: `o${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lat0 = 45.0, lon0 = 5.0;
    const lats = Float64Array.from({ length: cells }, (_, i) => lat0 + (7 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => lon0 + (i % cols) * (dxM / (111_195 * Math.cos(lat0 * Math.PI / 180))));
    const hazard = new Uint8Array(F * cells);
    // Hazard barrier midway blocks direct 1-leg east flight while leaving a northern bypass around it
    for (let f = 0; f < F; f++) {
      for (let r = 5; r <= 9; r++) for (let c = 16; c <= 18; c++) hazard[f * cells + r * cols + c] = 1;
    }
    const longLat: XcLattice = {
      model: 'icon-eu', buildId: 'full-v-1593', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(600), crestM: new Float32Array(cells).fill(700),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(3200), climbMps: new Float32Array(F * cells).fill(2.8),
      windU: new Float32Array(F * cells).fill(12.0), windV: new Float32Array(F * cells),
      hazard, unavailable: new Uint8Array(F * cells), daylight: new Uint8Array(F * cells).fill(1)
    };
    const oCell = 7 * cols + 2;
    const longRes = suggestXcRoutes(longLat, { lat: lats[oCell]!, lon: lons[oCell]!, groundM: 600 }, { mode: 'open', polar: 'hang-glider' });
    const longOpen = longRes.routes.find(r => r.mode === 'open');
    expect(longOpen).toBeDefined();
    expect(longOpen!.turnpoints).toHaveLength(3);
    expect(distanceM(longOpen!.turnpoints[0]!, longOpen!.turnpoints[2]!)).toBeGreaterThan(MAX_SUGGESTED_ROUTE_M * 0.49);

    // 2. lGnd NaN fallback matches leg-evaluator's 500 m when groundM[oCell] is NaN and origin.groundM is omitted
    const nanLat = makeSyntheticLattice({ columns: 20, rows: 20, climbMps: 2.2, ceilingM: 2800, windU: 1.0, windV: 0 });
    const nanOrigCell = 10 * 20 + 10;
    nanLat.groundM[nanOrigCell] = Number.NaN;
    const seenGnds: number[] = [], agl = boxAir([limitBox(40, 50, 0, 12, '2230 m GND')]);
    const seenAir: XcAirspaceIndex = {
      ...agl,
      maxAltitudeM: (la, lo, g) => { seenGnds.push(g); return agl.maxAltitudeM(la, lo, g); },
      traceLeg: (...leg) => {
        const t = agl.traceLeg(...leg);
        return { ...t, maxAltitudeM: (t0, t1, g) => { seenGnds.push(g); return t.maxAltitudeM(t0, t1, g); } };
      }
    };
    const nanRes = suggestXcRoutes(
      { ...nanLat, airspace: seenAir },
      { lat: nanLat.lats[nanOrigCell]!, lon: nanLat.lons[nanOrigCell]! },
      { mode: 'open', polar: 'pg-sport' }
    );
    expect(seenGnds).toContain(500);
    expect(seenGnds.every(Number.isFinite)).toBe(true);
    expect(nanRes.origin.groundM).toBeNull();
    expect(nanRes.routes.length).toBeGreaterThan(0);
  });

  it('reads only contract-bound 500 m AGL and lift-top overview modes with distinct vectors and statuses', async () => {
    const nativeGrid: RegularLatLonGrid = {
      kind: 'regular-latlon', width: 8, height: 8, earthRadiusM: 6_371_229,
      lon0: 6.0, lat0: 45.5, dx: 0.06, dy: 0.06, wrapLongitude: false
    };
    const fineGrid: RegularLatLonGrid = { ...nativeGrid, width: 16, height: 16, dx: 0.03, dy: 0.03 };
    const frames: XcFrameMeta[] = [{ id: 'f001', validTime: '2026-07-15T12:00:00.000Z', validMs: Date.UTC(2026, 6, 15, 12) }];
    const mode500 = overviewMode(500);
    const seenSpans: Array<readonly { readonly start: number; readonly count: number }[]> = [];
    const fields = [
      { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING, value: 600 },
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']!, value: 2.2 },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']!, value: 2800 },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']!, value: 4.0 },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']!, value: 0 },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']!, value: 6 },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']!, value: 150 }
    ];
    const provider: MapDataChunkProvider = {
      async readFrame(frame) {
        return {
          version: 6, frame, levels: 1, tileSize: 16, fineTileSize: 64 as const, wind: [], fine: [],
          lift: [{ stride: 2, shards: [] }], overview: [{ stride: 2, shards: [] }],
          fields: fields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: [] }))
        };
      },
      async readSpans(_fr, kind, _s, chunkBytes, spans) {
        if (kind === 'overview-2') seenSpans.push(spans);
        const map = new Map<number, Uint8Array>();
        for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
          if (kind === 'lift-2') {
            const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
            for (let i = 0; i < 1024; i++) {
              dv.setUint16(i * 6, encodeLift(2600), true);
              dv.setUint16(i * 6 + 2, encodeLift(2000), true);
              dv.setUint8(i * 6 + 4, STATUS_VALID);
            }
            map.set(id, toBytePlanes(raw, 6));
          } else if (kind === 'overview-2') {
            const u = new Float32Array(1024), v = new Float32Array(1024), st = new Uint8Array(1024);
            if (id === mode500) {
              u.fill(6.0); v.fill(-2.0); st.fill(STATUS_VALID);
              // Column wx = 1 has unavailable 500 m AGL wind; wx = 2 has NO_LIFT 500 m AGL wind.
              for (let wy = 0; wy < 32; wy++) {
                u[wy * 32 + 1] = 0; v[wy * 32 + 1] = 0; st[wy * 32 + 1] = STATUS_UNAVAILABLE;
                u[wy * 32 + 2] = 0; v[wy * 32 + 2] = 0; st[wy * 32 + 2] = STATUS_NO_LIFT;
              }
            } else if (id === WIND_LIFT_MODE) {
              u.fill(-2.0); v.fill(4.0); st.fill(STATUS_VALID);
              // Column wx = 3 has unavailable lift-top wind.
              for (let wy = 0; wy < 32; wy++) {
                u[wy * 32 + 3] = 0; v[wy * 32 + 3] = 0; st[wy * 32 + 3] = STATUS_UNAVAILABLE;
              }
            } else {
              // Poison decoy vectors on other modes (e.g. 750 m AGL) to verify XC never reads them.
              u.fill(99); v.fill(-99); st.fill(STATUS_VALID);
            }
            map.set(id, encodeOverviewMode(u, v, st));
          } else {
            const fd = fields.find(f => `field-${f.layer}` === kind)!;
            const raw = new Uint8Array(chunkBytes), dv = new DataView(raw.buffer);
            for (let i = 0; i < 4096; i++) {
              dv.setUint16(i * 3, Math.round(fd.value * fd.scale) + fd.offset, true);
              dv.setUint8(i * 3 + 2, STATUS_VALID);
            }
            map.set(id, toBytePlanes(raw, 3));
          }
        }
        return map;
      }
    };

    const lat = await buildMapDataXcLattice({
      model: 'test', buildId: 'b-1632', localSolarDate: '2026-07-15', nativeGrid, fineGrid, frames,
      window: { lat: 45.7, lon: 6.2, radiusM: 50_000 }, provider
    });
    expect(seenSpans).toEqual([[{ start: mode500, count: 1 }, { start: WIND_LIFT_MODE, count: 1 }]]);
    // wx = 0 (col 0): both valid -> average of (6, -2) and (-2, 4) = (2, 1)
    expect([lat.windU[0], lat.windV[0], lat.unavailable[0]]).toEqual([2, 1, 0]);
    // wx = 1 (col 2): 500 m AGL unavailable -> cell unavailable
    expect([lat.windU[2], lat.windV[2], lat.unavailable[2]]).toEqual([0, 0, 1]);
    // wx = 2 (col 4): 500 m AGL NO_LIFT, lift-top valid -> uses lift-top (-2, 4)
    expect([lat.windU[4], lat.windV[4], lat.unavailable[4]]).toEqual([-2, 4, 0]);
    // wx = 3 (col 6): lift-top unavailable -> cell unavailable
    expect([lat.windU[6], lat.windV[6], lat.unavailable[6]]).toEqual([0, 0, 1]);
  });

  it('caps aloft-wind relaxation at 1.5x polar trim speed across polars and flags windAdvisory (#1597)', () => {
    const makeWindLattice = (aloftKmh: number, windOnly = true): XcLattice => {
      const base = makeSyntheticLattice({ columns: 24, rows: 24, climbMps: 2.3, ceilingM: 2800, windU: aloftKmh / 3.6, windV: 0 });
      const n = base.frames.length * base.columns * base.rows;
      return {
        ...base,
        hazard: new Uint8Array(n).fill(windOnly ? 1 : 0),
        windOnlyHazard: new Uint8Array(n).fill(windOnly ? 1 : 0)
      };
    };
    const originCell = 12 * 24 + 12;
    const originOf = (lat: XcLattice) => ({ lat: lat.lats[originCell]!, lon: lat.lons[originCell]!, groundM: 600 });

    // Shared helper enforces polar-relative 1.5x trim ceiling consistently across all four polars
    for (const [id, ceilKmh] of [['pg-club', 54], ['pg-sport', 58.5], ['pg-comp', 63], ['hang-glider', 75]] as const) {
      const polar = XC_POLAR_PRESETS[id];
      expect(isHardHazard(makeWindLattice(ceilKmh - 0.1, true), originCell, polar, true)).toBe(false);
      expect(isHardHazard(makeWindLattice(ceilKmh + 0.1, true), originCell, polar, true)).toBe(true);
    }
    // Non-finite wind must never relax windOnlyHazard, while unflagged unavailable cells stay non-hazard
    expect(isHardHazard({
      hazard: Uint8Array.of(1), windOnlyHazard: Uint8Array.of(1), windU: Float32Array.of(Number.NaN), windV: Float32Array.of(0)
    }, 0, XC_POLAR_PRESETS['pg-sport'], true)).toBe(true);
    expect(isHardHazard({
      hazard: Uint8Array.of(0), windOnlyHazard: Uint8Array.of(0), windU: Float32Array.of(Number.NaN), windV: Float32Array.of(Number.NaN)
    }, 0, XC_POLAR_PRESETS['pg-sport'], true)).toBe(false);

    // 1. 85 km/h aloft gale (even if tagged windOnlyHazard or unflagged) is hard-blocked for pg-sport and hang-glider
    for (const windOnly of [true, false]) {
      const gale = makeWindLattice(85, windOnly);
      expect(isHardHazard(gale, originCell, XC_POLAR_PRESETS['pg-sport'], true)).toBe(true);
      expect(isHardHazard(gale, originCell, XC_POLAR_PRESETS['hang-glider'], true)).toBe(true);
      const sportGrid = solveXcGrid(gale, XC_POLAR_PRESETS['pg-sport'], { allowWindHazard: true });
      expect(sportGrid.dayPeakOpenM[originCell]).toBe(0);
      expect(sportGrid.dayPeakTriangleM[originCell]).toBe(0);
      const sportEst = suggestXcRoutes(gale, originOf(gale), { polar: 'pg-sport' });
      expect(sportEst.routes).toHaveLength(0);
      expect(sportEst.summary.maxOpenKm).toBe(0);
      expect(sportEst.summary.unflyableReason).toBe('hazard');
      expect(() => routeEstimateResponseSchema.parse(sportEst)).not.toThrow();
    }

    // 2. 80 km/h aloft (> 75 km/h hang-glider ceiling) is hard-blocked for hang-glider
    const gale80 = makeWindLattice(80, true);
    expect(solveXcGrid(gale80, XC_POLAR_PRESETS['hang-glider'], { allowWindHazard: true }).dayPeakOpenM[originCell]).toBe(0);
    const hg80 = suggestXcRoutes(gale80, originOf(gale80), { polar: 'hang-glider' });
    expect(hg80.routes).toHaveLength(0);
    expect(hg80.summary.unflyableReason).toBe('hazard');

    // 3. 65 km/h aloft stays flyable for hang-glider (<= 75 km/h) and hard-blocked for pg-sport (> 58.5 km/h)
    const wind65 = makeWindLattice(65, true);
    const sport65Grid = solveXcGrid(wind65, XC_POLAR_PRESETS['pg-sport'], { allowWindHazard: true });
    expect(sport65Grid.dayPeakOpenM[originCell]).toBe(0);
    const sport65 = suggestXcRoutes(wind65, originOf(wind65), { polar: 'pg-sport' });
    expect(sport65.routes).toHaveLength(0);
    expect(sport65.summary.unflyableReason).toBe('hazard');

    const hg65Grid = solveXcGrid(wind65, XC_POLAR_PRESETS['hang-glider'], { allowWindHazard: true });
    expect(hg65Grid.dayPeakOpenM[originCell]!).toBeGreaterThan(20_000);
    const hg65 = suggestXcRoutes(wind65, originOf(wind65), { polar: 'hang-glider' });
    expect(hg65.summary.unflyableReason).toBeNull();
    expect(hg65.routes.length).toBeGreaterThan(0);
    expect(hg65.routes.every(r => r.windAdvisory === true)).toBe(true);
    expect(() => routeEstimateResponseSchema.parse(hg65)).not.toThrow();

    // 4. Moderate strong wind (45 km/h aloft, windOnlyHazard = 1) yields positive reach in BOTH grid and routes + windAdvisory: true
    const wind45 = makeWindLattice(45, true);
    const grid45 = solveXcGrid(wind45, XC_POLAR_PRESETS['pg-sport'], { allowWindHazard: true });
    expect(grid45.dayPeakOpenM[originCell]!).toBeGreaterThan(20_000);
    const est45 = suggestXcRoutes(wind45, originOf(wind45), { polar: 'pg-sport' });
    expect(est45.summary.unflyableReason).toBeNull();
    expect(est45.routes.length).toBeGreaterThan(0);
    expect(est45.routes.every(r => r.windAdvisory === true)).toBe(true);
    expect(() => routeEstimateResponseSchema.parse(est45)).not.toThrow();

    // 5. Calm route with windHazardShare === 0 omits windAdvisory
    const calm = makeWindLattice(10, false);
    const estCalm = suggestXcRoutes(calm, originOf(calm), { polar: 'pg-sport' });
    expect(estCalm.routes.length).toBeGreaterThan(0);
    expect(estCalm.routes.every(r => r.windAdvisory === undefined && !('windAdvisory' in r))).toBe(true);
    expect(() => routeEstimateResponseSchema.parse(estCalm)).not.toThrow();
  });

  it('discovers ridge-baseline 3-TP closed FAI triangles, bridges 1-cell river gaps, rejects bowties, and aligns scoreRoute', () => {
    // V-shaped alpine massif: 95 km East-West main ridge (`r = 16, c = 5..27`) tapering south to `(r = 7, c = 15..17)` across a 1-cell
    // river valley at `r = 13`. Any 2-TP `[0, u, v, 0]` FAI triangle from `(16, 16)` is capped <= 127 km, whereas a 3-TP ridge-baseline
    // FAI triangle (`Launch -> East ridge -> South apex -> West ridge -> Launch`) spans the full E-W baseline (> 150 km)!
    const ridge = makeSyntheticLattice({ columns: 32, rows: 32, windU: 0.4, windV: 0, climbMps: 2.2, ceilingM: 2900 });
    const C = 32, cells = C * C, origCell = 16 * C + 16;
    for (let r = 0; r < C; r++) {
      for (let c = 0; c < C; c++) {
        const idx = r * C + c;
        const inWall = r > 16 || r < 7 || Math.abs(c - 16) > 1 + (r - 7) * 1.1;
        ridge.covered[idx] = 1;
        ridge.land[idx] = 1;
        ridge.groundM[idx] = 600;
        ridge.crestM[idx] = inWall ? 3400 : 750;
        if (!inWall && r === 13) {
          // 1-cell non-thermal river valley at row 13 (`segM ~ 4.4 km <= 7.5 km`, entry margin 2900 - 750 = 2150 m >= 600 m)
          for (let f = 0; f < ridge.frames.length; f++) ridge.climbMps[f * cells + idx] = 0;
        }
      }
    }

    const gridSolved = solveXcGrid(ridge, XC_POLAR_PRESETS['pg-sport']);
    expect(gridSolved.dayPeakTriangleM[origCell]!).toBeGreaterThan(25_000);

    const origin = { lat: ridge.lats[origCell]!, lon: ridge.lons[origCell]!, name: 'Ridge Launch', groundM: 750 };
    const est = suggestXcRoutes(ridge, origin, { mode: 'fai', polar: 'pg-sport' });
    expect(routeEstimateResponseSchema.safeParse(est).success).toBe(true);
    const fai = est.routes.find(r => r.mode === 'fai');
    expect(fai).toBeDefined();
    expect(fai!.turnpoints.length).toBe(5);
    expect(fai!.legShares).toHaveLength(4);
    expect(fai!.legSpeedsKmh).toHaveLength(4);
    expect(fai!.legShares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 2);
    expect(fai!.xcMultiplier).toBe(1.6);

    const scored = scoreRoute(fai!.turnpoints);
    expect(scored.kind).toBe('fai');
    expect(scored.closed).toBe(true);
    expect(scored.triangle).not.toBeNull();
    const [t0, t1, t2] = scored.triangle!;
    const triLegs = [distanceM(t0, t1), distanceM(t1, t2), distanceM(t2, t0)];
    const triPerim = triLegs[0]! + triLegs[1]! + triLegs[2]!;
    expect(Math.min(...triLegs) / triPerim).toBeGreaterThanOrEqual(FAI_MIN_LEG_SHARE);
    expect(Math.round(scored.scoredDistanceM / 1000)).toBe(fai!.distanceKm);

    // Explicitly verify figure-8 bowtie 5-TP chain is rejected by createChainEvaluator
    const dayFrames = ridge.frames.map((_, i) => i);
    const graph = buildCandidateGraph(ridge, gridSolved, { lat: origin.lat, lon: origin.lon, groundM: 750 }, locateLatticePoint(ridge, origin.lat, origin.lon), dayFrames, XC_POLAR_PRESETS['pg-sport']);
    const { evalChain } = createChainEvaluator(ridge, XC_POLAR_PRESETS['pg-sport'], graph, origCell, 750, dayFrames);
    // Find east (`az ~ 90`) and west (`az ~ 270`) baseline vertices and a south-west vertex that creates a crossing figure-8
    const eastIdx = graph.vertices.findIndex((v, i) => i > 0 && v.distM > 10_000 && v.azDeg > 80 && v.azDeg < 105);
    const westIdx = graph.vertices.findIndex((v, i) => i > 0 && v.distM > 10_000 && v.azDeg > 255 && v.azDeg < 280);
    if (eastIdx > 0 && westIdx > 0) {
      // Collinear/reversed `[0, east, west, east, 0]` or crossing loop must return null
      expect(evalChain([0, eastIdx, westIdx, eastIdx, 0], 1, 'fai')).toBeNull();
    }
  });

  it('scales windOnlyHazard by wing polar, blocks >=50 km/h terminal surface gusts, admits elevated coastal launches, caps open-sea crossings, and calibrates resolveXcEstimateTime', () => {
    // 1. Brisk 56 km/h (15.56 m/s) windOnlyHazard day: Club (1.5x trim ceiling 54 km/h) withholds launch, Hang Glider (75 km/h) flies
    const brisk = makeSyntheticLattice({ columns: 28, rows: 28, windU: 56 / 3.6, windV: 0, climbMps: 2.2, ceilingM: 2800 });
    const cells = 28 * 28, origIdx = 14 * 28 + 8;
    const wh = new Uint8Array(brisk.frames.length * cells).fill(1);
    brisk.hazard.fill(1);
    const briskLat: XcLattice = { ...brisk, windOnlyHazard: wh };
    const orig = { lat: briskLat.lats[origIdx]!, lon: briskLat.lons[origIdx]!, groundM: 650 };

    const clubBrisk = suggestXcRoutes(briskLat, orig, { polar: 'pg-club' });
    expect(clubBrisk.routes).toHaveLength(0);
    expect(clubBrisk.summary.unflyableReason).toBe('hazard');

    const hgBrisk = suggestXcRoutes(briskLat, orig, { polar: 'hang-glider' });
    expect(hgBrisk.routes.length).toBeGreaterThan(0);

    // 2. Coastal launch whose nearest cell quantized to `land = 0` offshore (`groundM = 45 m`, neighbor `land = 1`) closes O&R / FAI tasks,
    // while multi-cell open ocean (`25+ km` continuous `!land`) blocks sea crossings
    const coast = makeSyntheticLattice({ columns: 28, rows: 28, windU: 0.5, windV: 0, climbMps: 2.1, ceilingM: 2800 });
    for (let r = 0; r < 28; r++) {
      for (let c = 0; c < 28; c++) {
        const isSea = c < 10;
        coast.land[r * 28 + c] = isSea ? 0 : 1;
        coast.groundM[r * 28 + c] = isSea ? 0 : 400;
        coast.crestM[r * 28 + c] = isSea ? 0 : 500;
      }
    }
    const cliffCell = 14 * 28 + 9; // 1 cell offshore from `c = 10` land
    const coastEst = suggestXcRoutes(coast, { lat: coast.lats[cliffCell]!, lon: coast.lons[cliffCell]!, groundM: 45 }, { polar: 'pg-sport' });
    expect(coastEst.routes.some(r => r.closed)).toBe(true);
    // Open-sea points 1 cell offshore (`groundM = 0` or omitted with `crestM = 0`) and deep ocean (`c = 4`) return `'outside-domain'`
    const nearSeaZero = suggestXcRoutes(coast, { lat: coast.lats[cliffCell]!, lon: coast.lons[cliffCell]!, groundM: 0 }, { polar: 'pg-sport' });
    expect(nearSeaZero.summary.unflyableReason).toBe('outside-domain');
    const nearSeaNoGnd = suggestXcRoutes(coast, { lat: coast.lats[cliffCell]!, lon: coast.lons[cliffCell]! }, { polar: 'pg-sport' });
    expect(nearSeaNoGnd.summary.unflyableReason).toBe('outside-domain');
    const deepSea = suggestXcRoutes(coast, { lat: coast.lats[14 * 28 + 4]!, lon: coast.lons[14 * 28 + 4]!, groundM: 0 }, { polar: 'pg-sport' });
    expect(deepSea.summary.unflyableReason).toBe('outside-domain');

    // 3. `resolveXcEstimateTime`: future day -> bare `YYYY-MM-DD`, today midday -> 15-min bucket, today post-sunset -> bare `YYYY-MM-DD`,
    // afternoon `18Z` run (`frames[0]` at `15:00Z` > `12:00` solar noon at `lon = 0`) -> `frames[0]` ISO timestamp (no 400)
    const dayFrames = Array.from({ length: 10 }, (_, h) => ({ validMs: Date.UTC(2026, 6, 15, 8 + h, 0, 0) }));
    const selMidday = Date.UTC(2026, 6, 15, 14, 0, 0);
    expect(resolveXcEstimateTime(selMidday, dayFrames, 47, 0, 'hour', Date.UTC(2026, 6, 15, 9, 10, 0))).toBe('2026-07-15T14:00:00.000Z');
    expect(resolveXcEstimateTime(selMidday, dayFrames, 47, 0, 'day', Date.UTC(2026, 6, 14, 18, 0, 0))).toBe('2026-07-15');
    expect(resolveXcEstimateTime(selMidday, dayFrames, 47, 0, 'day', Date.UTC(2026, 6, 15, 9, 7, 0))).toBe('2026-07-15T09:15:00.000Z');
    expect(resolveXcEstimateTime(selMidday, dayFrames, 47, 0, 'day', Date.UTC(2026, 6, 15, 22, 30, 0))).toBe('2026-07-15');
    const aftFrames = Array.from({ length: 5 }, (_, h) => ({ validMs: Date.UTC(2026, 6, 15, 15 + h, 0, 0) }));
    expect(resolveXcEstimateTime(Date.UTC(2026, 6, 15, 16, 0, 0), aftFrames, 47, 0, 'day', Date.UTC(2026, 6, 15, 22, 30, 0))).toBe('2026-07-15T15:00:00.000Z');

    // 4. Directional wind shear (`windLayerQ = 252` = `63 m/s` > `MAX_ALOFT_WIND_CEILING_MPS`) blocks even when `windU` cancels to `4 m/s`
    const shearLat: XcLattice = {
      ...makeSyntheticLattice({ columns: 12, rows: 12, windU: 4.0, windV: 0, climbMps: 2.3, ceilingM: 2800 }),
      hazard: new Uint8Array(12 * 12 * 8).fill(1),
      windOnlyHazard: new Uint8Array(12 * 12 * 8).fill(1),
      windLayerQ: new Uint8Array(12 * 12 * 8).fill(252)
    };
    expect(isHardHazard(shearLat, 0, XC_POLAR_PRESETS['hang-glider'], true)).toBe(true);

    // 5. `56.7 km/h` surface `gustHaz` (`windTermQ = 63` = `15.75 m/s` > `pg-club` `54 km/h` ceiling, <= `pg-sport` `58.5 km/h` ceiling)
    // with calm `4 m/s` BL wind blocks `pg-club` at launch & terminal goal while `pg-sport` flies (`windAdvisory: true`) and `pg-club` overflies mid-course aloft
    const gustField = makeSyntheticLattice({ columns: 24, rows: 24, windU: 4.0, windV: 0, climbMps: 2.3, ceilingM: 2800 });
    const gCells = 24 * 24, gOrig = 12 * 24 + 6;
    const gWh = new Uint8Array(gustField.frames.length * gCells).fill(1);
    const gLq = new Uint8Array(gustField.frames.length * gCells).fill(16);
    const gTq = new Uint8Array(gustField.frames.length * gCells).fill(63);
    gustField.hazard.fill(1);
    const allGustLat: XcLattice = { ...gustField, windOnlyHazard: gWh, windLayerQ: gLq, windTermQ: gTq };
    const clubBlockedLaunch = suggestXcRoutes(allGustLat, { lat: allGustLat.lats[gOrig]!, lon: allGustLat.lons[gOrig]!, groundM: 650 }, { polar: 'pg-club' });
    expect(clubBlockedLaunch.routes).toHaveLength(0);
    expect(clubBlockedLaunch.summary.unflyableReason).toBe('hazard');
    const sportFliesLaunch = suggestXcRoutes(allGustLat, { lat: allGustLat.lats[gOrig]!, lon: allGustLat.lons[gOrig]!, groundM: 650 }, { polar: 'pg-sport' });
    expect(sportFliesLaunch.routes.length).toBeGreaterThan(0);
    expect(sportFliesLaunch.routes.every(r => r.windAdvisory === true)).toBe(true);

    // Calm launch (`gOrig`) + calm downwind landfall, with `56.7 km/h` `gustHaz` (`windTermQ = 63`) only in mid-course column `c = 12`: `pg-club` aloft overflight succeeds!
    const midGustHaz = new Uint8Array(gustField.frames.length * gCells);
    const midWh = new Uint8Array(gustField.frames.length * gCells);
    const midTq = new Uint8Array(gustField.frames.length * gCells).fill(16);
    for (let f = 0; f < gustField.frames.length; f++) {
      for (let r = 0; r < 24; r++) {
        const fc = f * gCells + r * 24 + 12;
        midGustHaz[fc] = 1;
        midWh[fc] = 1;
        midTq[fc] = 63;
      }
    }
    const midGustLat: XcLattice = { ...gustField, hazard: midGustHaz, windOnlyHazard: midWh, windLayerQ: gLq, windTermQ: midTq };
    const clubOverflies = suggestXcRoutes(midGustLat, { lat: midGustLat.lats[gOrig]!, lon: midGustLat.lons[gOrig]!, groundM: 650 }, { polar: 'pg-club' });
    expect(clubOverflies.routes.some(r => r.mode === 'open' && r.distanceKm > 35)).toBe(true);
    const midGustSolved = solveXcGrid(midGustLat, XC_POLAR_PRESETS['pg-club'], { allowWindHazard: true });
    expect(midGustSolved.dayPeakOpenM[gOrig]!).toBeGreaterThan(35_000);

    // Surrounding ring (`hypot(c - 6, r - 12) >= 3`) of `56.7 km/h` `gustHaz` blocks `pg-club` terminal open-reach landings beyond the 2-cell calm pocket while `pg-sport` flies out
    const ringGustHaz = new Uint8Array(gustField.frames.length * gCells);
    const ringWh = new Uint8Array(gustField.frames.length * gCells);
    const ringTq = new Uint8Array(gustField.frames.length * gCells).fill(16);
    for (let f = 0; f < gustField.frames.length; f++) {
      for (let r = 0; r < 24; r++) {
        for (let c = 0; c < 24; c++) {
          if (Math.hypot(c - 6, r - 12) < 3) continue;
          const fc = f * gCells + r * 24 + c;
          ringGustHaz[fc] = 1;
          ringWh[fc] = 1;
          ringTq[fc] = 63;
        }
      }
    }
    const ringGustLat: XcLattice = { ...gustField, hazard: ringGustHaz, windOnlyHazard: ringWh, windLayerQ: gLq, windTermQ: ringTq };
    const ringClubSolved = solveXcGrid(ringGustLat, XC_POLAR_PRESETS['pg-club'], { allowWindHazard: true });
    expect(ringClubSolved.dayPeakOpenM[gOrig]!).toBeLessThan(20_000);
    const ringSportSolved = solveXcGrid(ringGustLat, XC_POLAR_PRESETS['pg-sport'], { allowWindHazard: true });
    expect(ringSportSolved.dayPeakOpenM[gOrig]!).toBeGreaterThan(35_000);

    // Afternoon `56.7 km/h` `gustHaz` arriving at launch (`f >= 2`) keeps morning `f = 0` (`[t_0, t_1]`) flyable in both `solveXcGrid` and `suggestXcRoutes`,
    // zeroes `f = 1` launch readout via trailing `(t_1, t_2]` terminal gust, and rejects multi-hour closed-triangle return landing at `f >= 2`
    const aftGustHaz = new Uint8Array(gustField.frames.length * gCells);
    const aftWh = new Uint8Array(gustField.frames.length * gCells);
    const aftTq = new Uint8Array(gustField.frames.length * gCells).fill(16);
    for (let f = 2; f < gustField.frames.length; f++) {
      const fc = f * gCells + gOrig;
      aftGustHaz[fc] = 1;
      aftWh[fc] = 1;
      aftTq[fc] = 63;
    }
    const aftGustLat: XcLattice = { ...gustField, hazard: aftGustHaz, windOnlyHazard: aftWh, windLayerQ: gLq, windTermQ: aftTq };
    const aftSolved = solveXcGrid(aftGustLat, XC_POLAR_PRESETS['pg-club'], { allowWindHazard: true });
    expect(aftSolved.openM[gOrig]!).toBeGreaterThan(20_000);
    expect(aftSolved.openM[gCells + gOrig]!).toBe(0);
    const aftEst = suggestXcRoutes(aftGustLat, { lat: aftGustLat.lats[gOrig]!, lon: aftGustLat.lons[gOrig]!, groundM: 650 }, { polar: 'pg-club' });
    expect(aftEst.routes.some(r => r.mode === 'open' && r.startFrame === aftGustLat.frames[0]!.id)).toBe(true);
    // Any `winLen >= 2` from `f = 0` checks `h3 >= 2` (terminal-blocked), while `winLen = 1` is `1` hour (`<= 1 * maxCircuitGsMps < 40 km`)
    expect(aftSolved.openM[2 * gCells + gOrig]!).toBe(0);

    // 6. Directional wind shear (`u500 = +10 m/s`, `uTop = -17.5 m/s` = `63 km/h` -> vector mean `-3.75 m/s`, `maxLayerMps = 17.5 m/s`)
    // sets `severeHazard = XC_SEVERE_ROUTE` and refuses `windOnlyHazard` relaxation!
    // Also: open-water cells (`land = 0`) with bled `climbMps > 0` never thermal over water (25+ km sea stays uncrossable),
    // 1-cell non-thermal valley gap into a `2,650 m` exit ridge crest rejects terrain collision in `solveXcGrid`,
    // and `resolveXcEstimateTime` at `lon = 179.99999` canonicalizes `+180 -> -180` matching `/route-estimate`.
    const bledSea = makeSyntheticLattice({ columns: 24, rows: 12, windU: 2.0, windV: 0, climbMps: 2.5, ceilingM: 2500 });
    for (let r = 0; r < 12; r++) {
      for (let c = 0; c < 24; c++) {
        const isWater = c <= 2 || (c >= 5 && c <= 16); // narrow 2-col land strip `c = 3..4` beside 54 km wide sea with bled climbMps = 2.5!
        bledSea.land[r * 24 + c] = isWater ? 0 : 1;
        bledSea.groundM[r * 24 + c] = isWater ? 0 : 400;
        bledSea.crestM[r * 24 + c] = isWater ? 0 : 450;
      }
    }
    const seaSolved = solveXcGrid(bledSea, XC_POLAR_PRESETS['pg-sport']);
    // West shore (`c = 3`, ~9 km inland) cannot cross 54 km of water or form closed triangles over sea even though `climbMps = 2.5` bled onto water cells
    expect(seaSolved.dayPeakOpenM[6 * 24 + 3]!).toBeLessThan(32_000);
    expect(seaSolved.dayPeakTriangleM[6 * 24 + 4]!).toBeLessThan(25_000);
    // Water cells themselves have strictly zero reach and zero triangle distance across all frames
    for (let c = 5; c <= 16; c++) {
      expect(seaSolved.dayPeakOpenM[6 * 24 + c]).toBe(0);
      expect(seaSolved.dayPeakTriangleM[6 * 24 + c]).toBe(0);
    }
    const seaEst = suggestXcRoutes(bledSea, { lat: bledSea.lats[6 * 24 + 3]!, lon: bledSea.lons[6 * 24 + 3]!, groundM: 400 }, { polar: 'pg-sport' });
    for (const r of seaEst.routes) {
      for (const tp of r.turnpoints) expect(tp.lon).toBeLessThan(bledSea.lons[6 * 24 + 6]!);
    }

    // 1-cell non-thermal valley gap (`c = 8`) followed by a `2,650 m` sheer exit wall (`ceil = 2,800 m` -> `< 350 m` clearance) blocks eastbound triangle
    const wallGap = makeSyntheticLattice({ columns: 18, rows: 18, windU: 0, windV: 0, climbMps: 2.4, ceilingM: 2800 });
    const wOrig = 9 * 18 + 7;
    for (let r = 0; r < 18; r++) {
      for (let c = 0; c < 18; c++) {
        const idx = r * 18 + c;
        if (c < 7) {
          for (let f = 0; f < wallGap.frames.length; f++) wallGap.climbMps[f * 324 + idx] = 0;
        } else if (c === 8) {
          for (let f = 0; f < wallGap.frames.length; f++) wallGap.climbMps[f * 324 + idx] = 0;
        } else if (c >= 9) {
          wallGap.crestM[idx] = 2650; // 2800 - 2650 = 150 m < 350 m minClearanceM!
        }
      }
    }
    const wallSolved = solveXcGrid(wallGap, XC_POLAR_PRESETS['pg-sport']);
    // What fits stays inside the 4.3 km lift column.
    expect(wallSolved.dayPeakTriangleM[wOrig]).toBeLessThan(15_000);

    // Shrunk ridge T-triangles (`vLegM < tLegM - 500`) re-verify inward-shifted oblique chords against interior hazard/unavailable walls,
    // and late-afternoon storms on `maxWin` step down cleanly to shorter pre-storm windows without prematurely latching `triedT`
    const shrunkT = makeSyntheticLattice({ columns: 36, rows: 36, windU: 0, windV: 0, climbMps: 3.2, ceilingM: 3100 });
    const sCells = 36 * 36, sOrig = 18 * 36 + 20;
    for (let r = 0; r < 36; r++) {
      for (let c = 0; c < 36; c++) {
        const idx = r * 36 + c;
        if (r > 18) shrunkT.crestM[idx] = 3200; // sheer ridge wall south of `r = 18` so 60° vertex sectors are pinched and T-triangle goes north
        else if (r < 18) {
          for (let f = 0; f < shrunkT.frames.length; f++) shrunkT.climbMps[f * sCells + idx] = 0.45; // weaker valley climb shrinks `vLegM < tLegM`
        }
        if (r >= 15 && r <= 17 && c >= 15 && c <= 25 && c !== 20) {
          for (let f = 0; f < shrunkT.frames.length; f++) {
            shrunkT.hazard[f * sCells + idx] = 1;
            shrunkT.unavailable[f * sCells + idx] = 1;
          }
        }
      }
    }
    const shrunkSolved = solveXcGrid(shrunkT, XC_POLAR_PRESETS['pg-sport']);
    // What fits stays inside the 4.45 km ridge row.
    expect(shrunkSolved.dayPeakTriangleM[sOrig]).toBeLessThan(15_000);

    const preStormRidge = makeSyntheticLattice({ columns: 28, rows: 24, windU: 0, windV: 0, climbMps: 2.3, ceilingM: 2900 });
    const pCells = 28 * 24, pOrig = 14 * 28 + 14;
    for (let r = 15; r < 24; r++) {
      for (let c = 0; c < 28; c++) preStormRidge.crestM[r * 28 + c] = 3100; // north-facing ridge launch along `r = 14`
    }
    // Late-afternoon storm on final frame `f = 7` breaks `winLen = maxWin`, requiring step-down to pre-storm `winLen = 6`
    preStormRidge.hazard.fill(1, 7 * pCells, 8 * pCells);
    const preStormSolved = solveXcGrid(preStormRidge, XC_POLAR_PRESETS['pg-sport']);
    expect(preStormSolved.dayPeakTriangleM[pOrig]!).toBeGreaterThan(30_000);

    // Asymmetric ridge-baseline launch (`r = 16, c = 21` near east end of `c = 8..22` ridge with valley `r = 9..16`)
    // never emits a 5-TP closed triangle `[0, a, b, c, 0]` dominated by a 2-TP sub-triangle (`△(0, a, b)`, `△(0, b, c)`, or `△(0, a, c)`) under `scoreRoute`
    const asymRidge = makeSyntheticLattice({ columns: 32, rows: 32, windU: 0, windV: 0, climbMps: 2.6, ceilingM: 3100 });
    for (let r = 0; r < 32; r++) {
      for (let c = 0; c < 32; c++) {
        const idx = r * 32 + c;
        const flyable = c >= 8 && c <= 22 && r >= 9 && r <= 16;
        if (!flyable) asymRidge.crestM[idx] = 3300;
        else if (r >= 15) asymRidge.crestM[idx] = 1500;
        else asymRidge.crestM[idx] = 650;
      }
    }
    const asymOrig = 16 * 32 + 21;
    const asymEst = suggestXcRoutes(
      asymRidge,
      { lat: asymRidge.lats[asymOrig]!, lon: asymRidge.lons[asymOrig]!, groundM: 1500 },
      { polar: 'pg-sport' }
    );
    const asymTris = asymEst.routes.filter(r => r.mode === 'fai' || r.mode === 'flat');
    expect(asymTris.length).toBeGreaterThan(0);
    for (const r of asymTris) {
      const scored = scoreRoute(r.turnpoints);
      expect(scored.kind).toBe(r.mode);
      expect(scored.closed).toBe(true);
      expect(Math.max(1, Math.round(scored.scoredDistanceM / 1000))).toBe(r.distanceKm);
      expect(Math.round(Math.round(scored.scoredDistanceM / 10) * scored.multiplier) / 100).toBe(r.xcPoints);
      if (r.turnpoints.length === 5) {
        expect(scored.triangle).toEqual([r.turnpoints[1], r.turnpoints[2], r.turnpoints[3]]);
      }
    }

    // Antimeridian `179.99999` rounds to `+180` -> canonicalized to `-180` (`-12 h` solar offset: `2026-07-15T10:00Z` -> `2026-07-14T22:00` -> `'2026-07-14'`)
    const antiFrames = [
      { validMs: Date.UTC(2026, 6, 14, 22, 0, 0) },
      { validMs: Date.UTC(2026, 6, 15, 1, 0, 0) },
      { validMs: Date.UTC(2026, 6, 15, 10, 0, 0) }
    ];
    expect(resolveXcEstimateTime(Date.UTC(2026, 6, 15, 10, 0, 0), antiFrames, 0, 179.99999, 'day', Date.UTC(2026, 6, 10, 0, 0, 0))).toBe('2026-07-14');
    expect(resolveXcEstimateTime(Date.UTC(2026, 6, 15, 10, 0, 0), antiFrames, 0, -180, 'day', Date.UTC(2026, 6, 10, 0, 0, 0))).toBe('2026-07-14');
  });

  it('skips grid allocation when every start climbs into a hazard', () => {
    const lattice = makeSyntheticLattice({ columns: 48, rows: 48, windU: 1.8, windV: 0.9, climbMps: 2.1, ceilingM: 2900 });
    for (let f = 1; f < lattice.frames.length; f += 2) lattice.hazard[f * 48 * 48 + 24 * 48 + 24] = 1;

    let allocated = 0;
    const result = suggestXcRoutes(lattice, { lat: 45.8, lon: 6.2 }, {
      mode: 'fai', polar: 'pg-sport', onAllocateBytes(bytes) { allocated += bytes; }
    });
    expect(result.routes).toHaveLength(0);
    expect(result.summary.unflyableReason).toBe('hazard');
    expect(allocated).toBe(0);
  });

  it('reaches midday starts past weak mornings, starts at the asked hour, and falls back across climbable starts', () => {
    const cols = 20, rows = 20, cells = cols * rows, F = 8, dxM = 8000, dyM = 8000;
    const baseMs = Date.UTC(2026, 6, 15, 8, 0, 0);
    const frames: XcFrameMeta[] = Array.from({ length: F }, (_, i) => {
      const validMs = baseMs + i * 3_600_000;
      return { id: `h${i}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const lat0 = -44.9, lon0 = 168.7;
    const lats = Float64Array.from({ length: cells }, (_, i) => lat0 + (10 - Math.floor(i / cols)) * (dyM / 111_195));
    const lons = Float64Array.from({ length: cells }, (_, i) => lon0 + ((i % cols) - 10) * (dxM / (111_195 * Math.cos(lat0 * Math.PI / 180))));
    const makeBase = (): XcLattice => ({
      model: 'icon', buildId: 'starts-tiebreak', localSolarDate: '2026-07-15',
      columns: cols, rows, dxM, dyM, rowInvDx: computeRowInvDx(cols, rows, lats, lons, dxM),
      wrapLongitude: false, frames, lats, lons,
      groundM: new Float32Array(cells).fill(1100), crestM: new Float32Array(cells).fill(1150),
      covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
      ceilingM: new Float32Array(F * cells).fill(2800), climbMps: new Float32Array(F * cells).fill(2.2),
      windU: new Float32Array(F * cells).fill(1.0), windV: new Float32Array(F * cells),
      hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
      daylight: new Uint8Array(F * cells).fill(1)
    });

    // 1. Weak morning thermals at launch (`0.35-0.75 m/s`) and a corridor blocked until midday: the search reaches midday `h3..h5`.
    const flankLat = makeBase();
    const oCell = 10 * cols + 10;
    const origin = { lat: lats[oCell]!, lon: lons[oCell]!, groundM: 1100 };
    for (let f = 0; f < 3; f++) {
      // Weak morning thermals at origin; surrounding corridor is blocked on `f = 0..2` so only midday `f = 3..5` flies cleanly.
      flankLat.climbMps[f * cells + oCell] = 0.35 + f * 0.2;
      for (let i = 0; i < cells; i++) if (i !== oCell) {
        flankLat.climbMps[f * cells + i] = 0;
        flankLat.hazard[f * cells + i] = 1;
      }
    }
    const dayFromZero = suggestXcRoutes(flankLat, origin, { polar: 'pg-sport' });
    expect(dayFromZero.routes.length).toBeGreaterThan(0);
    expect(dayFromZero.summary.unflyableReason).toBeNull();
    expect(['h3', 'h4', 'h5']).toContain(dayFromZero.routes[0]!.startFrame);

    // 3. Hour mode (`preferredStartMs`) starts at the requested hour (`h0`) although its climb is weak.
    const earlyLat = makeBase();
    earlyLat.climbMps[0 * cells + oCell] = 0.25;
    earlyLat.climbMps[1 * cells + oCell] = 0.30;
    for (let f = 4; f < F; f++) earlyLat.climbMps.fill(0.8, f * cells, (f + 1) * cells);
    const hourAtH0 = suggestXcRoutes(earlyLat, origin, {
      mode: 'open', polar: 'pg-sport', preferredStartMs: frames[0]!.validMs
    });
    expect(hourAtH0.routes[0]?.startFrame).toBe('h0');

    // 4. Realistic-V (`48x48`, `V >= 120`) zero-route fallback across 5 blocked starts (`h0..h4`):
    // `isLeg1Blocked` skips cached null first legs so blocked starts do not starve fallback before reaching open `h5`.
    const bigLat = makeSyntheticLattice({ columns: 48, rows: 48, climbMps: 2.3, ceilingM: 2900, windU: 1.0, windV: 0 });
    const bigCells = 48 * 48, bigO = 24 * 48 + 24;
    for (let f = 0; f < 5; f++) {
      for (let r = 22; r <= 26; r++) {
        for (let c = 22; c <= 26; c++) {
          const idx = r * 48 + c;
          if (idx !== bigO) bigLat.hazard[f * bigCells + idx] = 1;
        }
      }
    }
    let bigSteps = 0;
    const fbRes = suggestXcRoutes(
      bigLat,
      { lat: bigLat.lats[bigO]!, lon: bigLat.lons[bigO]!, groundM: 600 },
      { polar: 'pg-sport', checkpoint: () => { bigSteps++; } }
    );
    expect(new Set(fbRes.routes.map(r => r.mode))).toEqual(new Set(['fai', 'flat', 'oar', 'open']));
    expect(fbRes.summary.unflyableReason).toBeNull();
    expect(fbRes.routes[0]!.startFrame).toBe(bigLat.frames[5]!.id);
    // All four modes above show the blocked starts did not starve the search. This caps its cost: 32,600 checkpoints today.
    expect(bigSteps).toBeLessThan(40_000);

    // 5. Un-climbable start hours (`canClimbOut === false`) are excluded before `activeStarts` selection:
    // three starts (`h0..h2`) pass `validStarts` (`climbMps = 0.16`) but fail climb-out crossing into `h3` hazard,
    // so only pre-filtering keeps `h4..h6` reachable inside 10 evals.
    const unClimbLat = makeBase();
    for (const f of [0, 1, 2]) unClimbLat.climbMps[f * cells + oCell] = 0.16;
    unClimbLat.hazard[3 * cells + oCell] = 1;
    const bounded = suggestXcRoutes(unClimbLat, origin, {
      mode: 'open', polar: 'pg-sport', maxEvaluations: 10
    });
    expect(bounded.routes.length).toBeGreaterThan(0);
    expect(['h4', 'h5', 'h6']).toContain(bounded.routes[0]!.startFrame);

    // 6. `diagnose` ignores an unclimbable sunset frame and combines trailing `hardHaz || unavailable`
    const sunsetLat = makeBase();
    // Only `h0` and sunset `h7` pass `validStarts`; `h1` is hazardous (blocking `h0` climb-out), while `h7` is sunset (`!canClimbOut`).
    for (let f = 1; f < F - 1; f++) sunsetLat.climbMps[f * cells + oCell] = 0;
    sunsetLat.climbMps[0 * cells + oCell] = 0.2;
    sunsetLat.hazard[1 * cells + oCell] = 1;
    const sunsetRes = suggestXcRoutes(sunsetLat, origin, { polar: 'pg-sport' });
    expect(sunsetRes.routes).toHaveLength(0);
    expect(sunsetRes.summary.unflyableReason).toBe('hazard');

    // Mixed trailing `hardHaz` (after `h0`) + `unavailable` (after `h2`) -> reports `'hazard'`
    const trailMixLat = makeBase();
    for (let f = 0; f < F; f++) trailMixLat.climbMps[f * cells + oCell] = 0;
    trailMixLat.climbMps[0 * cells + oCell] = 0.2;
    trailMixLat.climbMps[2 * cells + oCell] = 0.2;
    trailMixLat.hazard[1 * cells + oCell] = 1;
    trailMixLat.unavailable[3 * cells + oCell] = 1;
    const trailMixRes = suggestXcRoutes(trailMixLat, origin, { polar: 'pg-sport' });
    expect(trailMixRes.routes).toHaveLength(0);
    expect(trailMixRes.summary.unflyableReason).toBe('hazard');

    // 7. `nbOpenScore` ignores unreachable high-crest neighbor (`crestM[ni] + 180 > ceilingM[fc]`)
    const highNbLat = makeBase();
    const highNbCell = oCell + 1;
    highNbLat.crestM[highNbCell] = 2000;
    // Morning `h0..h2` have low 1600 m CBL (`< 2000 + 180`, cannot reach `highNbCell`) and weak climb; `h4` has 2800 m CBL and strong climb
    for (let f = 0; f < 3; f++) {
      highNbLat.ceilingM[f * cells + oCell] = 1600;
      highNbLat.climbMps[f * cells + oCell] = 0.6;
      for (let i = 0; i < cells; i++) if (i !== oCell) highNbLat.climbMps[f * cells + i] = 0;
    }
    const highNbRes = suggestXcRoutes(highNbLat, origin, { polar: 'pg-sport' });
    expect(highNbRes.routes.length).toBeGreaterThan(0);
    expect(['h3', 'h4', 'h5']).toContain(highNbRes.routes[0]!.startFrame);
  });

  it('pairs ridge lift, cumulus-filtered same-column LCL clearance, and ridge aloft-wind checks on xcStride > 1 without changing xcStride === 1 (#1802)', async () => {
    // 1. xcStride = 4 (1.5 km native -> 6 km XC cell) synthetic alpine block modeled on WRF Treble Cone:
    //    valley center (510 m terrain, 1897 m lift, 2052 m LCL) + west ridge pixel (1814 m terrain, 2538 m lift, 2257 m cumulus LCL).
    const grid: RegularLatLonGrid = {
      kind: 'regular-latlon', width: 16, height: 16, earthRadiusM: 6_371_229,
      lon0: 168.8, lat0: -44.5, dx: 0.015, dy: -0.015, wrapLongitude: false
    };
    const fineGrid: RegularLatLonGrid = { ...grid, width: 32, height: 32, dx: 0.0075, dy: -0.0075 };
    const localFrames: XcFrameMeta[] = [{ id: 'f035', validMs: Date.UTC(2026, 11, 29, 23), validTime: '2026-12-29T23:00:00.000Z' }];
    const buildAlpine = async (opts: {
      ridgeLclM: number;
      dryBluePeak?: boolean;
      shallowRidgeWind?: boolean;
      majorityNoLift?: boolean;
      nativeStride1?: boolean;
    }) => {
      const g: RegularLatLonGrid = opts.nativeStride1
        ? { ...grid, width: 8, height: 8, dx: 0.06, dy: -0.06 } : grid;
      const fg: RegularLatLonGrid = opts.nativeStride1
        ? { ...g, width: 32, height: 32, dx: 0.015, dy: -0.015 } : fineGrid;
      const provider: MapDataChunkProvider = {
        async readFrame(frame) {
          const layers = ['overview-terrain-m', 'thermal-velocity', 'surface-lcl-msl', 'star-rating', 'precip-rate', 'wind-gust-10m', 'cape-jkg'] as const;
          return {
            version: 6, frame, levels: 1, tileSize: 16, fineTileSize: 64, wind: [], fine: [],
            lift: [{ stride: 2, shards: [] }],
            overview: [{ stride: 2, shards: [] }],
            fields: layers.map(layer => {
              const enc = layer === 'overview-terrain-m' ? OVERVIEW_TERRAIN_ENCODING : FIELD_ENCODINGS[layer]!;
              return { layer, scale: enc.scale, offset: enc.offset, levels: [{ stride: 1 }], shards: [] };
            })
          };
        },
        async readSpans(frame, kind, _shards, size, spans) {
          const out = new Map<number, Uint8Array>();
          const wTiles = Math.ceil(Math.ceil(g.width / 2) / 32) * Math.ceil(Math.ceil(g.height / 2) / 32);
          for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
            if (kind === 'lift-2') {
              const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
              const nLift = size / 6, liftSide = Math.round(Math.sqrt(nLift));
              for (let i = 0; i < nLift; i++) {
                const x = i % liftSide, y = Math.floor(i / liftSide);
                const subX = x % 4, subY = y % 4;
                const isRidge = opts.nativeStride1 ? (x % 2 === 1 && y % 2 === 1) : (subX === 0 && subY === 0);
                let msl = 1897, agl = 1897 - 510, st = STATUS_VALID;
                if (opts.majorityNoLift) {
                  const isCenter = subX === 1 && subY === 1;
                  if (isCenter) { msl = 1900; agl = 1390; st = STATUS_VALID; }
                  else { msl = 1200; agl = 0; st = STATUS_NO_LIFT; }
                } else if (isRidge) {
                  msl = opts.shallowRidgeWind ? 1814 + 397 : 2538;
                  agl = opts.shallowRidgeWind ? 397 : 2538 - 1814;
                }
                dv.setUint16(i * 6, encodeLift(msl), true);
                dv.setUint16(i * 6 + 2, encodeLift(agl), true);
                dv.setUint8(i * 6 + 4, st);
              }
              out.set(id, toBytePlanes(raw, 6));
            } else if (kind === 'overview-2') {
              const mode = Math.floor(id / wTiles);
              const isTop = mode === WIND_LIFT_MODE;
              const u = opts.shallowRidgeWind && isTop ? 19.5 : 2.0; // 70.2 km/h lift-top vs calm 7.2 km/h 500 m AGL
              out.set(id, encodeOverviewMode(new Float32Array(1024).fill(u), new Float32Array(1024), new Uint8Array(1024)));
            } else {
              const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
              const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
              const nFld = size / 3, fldSide = Math.round(Math.sqrt(nFld));
              for (let i = 0; i < nFld; i++) {
                const x = i % fldSide, y = Math.floor(i / fldSide), subX = x % 4, subY = y % 4;
                const isRidge = subX === 0 && subY === 0;
                const isDryPeak = Boolean(opts.dryBluePeak) && subX === 3 && subY === 3;
                let v = 0, fl = STATUS_VALID;
                if (fd.layer === 'overview-terrain-m') v = isDryPeak ? 1950 : isRidge ? 1814 : 510;
                else if (fd.layer === 'thermal-velocity') v = 2.6;
                else if (fd.layer === 'surface-lcl-msl') {
                  if (isDryPeak) { v = 3100; fl = STATUS_VALID | CLOUD_LAND; } // CLOUD_BLUE (tier 0)
                  else { v = isRidge ? opts.ridgeLclM : 2052; fl = STATUS_VALID | CLOUD_LAND | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                } else if (fd.layer === 'star-rating') v = 4;
                else if (fd.layer === 'wind-gust-10m') v = 8;
                else if (fd.layer === 'cape-jkg') v = 200;
                dv.setUint16(i * 3, Math.max(0, Math.min(65535, Math.round(v * fd.scale) + fd.offset)), true);
                dv.setUint8(i * 3 + 2, fl);
              }
              out.set(id, toBytePlanes(raw, 3));
            }
          }
          return out;
        }
      };
      return buildMapDataXcLattice({ model: 'wrf-nz-alps-1p5km', buildId: 'alpine-1802', localSolarDate: '2026-12-30', nativeGrid: g, fineGrid: fg, frames: localFrames, provider });
    };

    // (a) Ridge-coupled lift recovers positive climb and same-column minClr (443 m >= 350 m) clears false lowCloudHaz.
    const clearLat = await buildAlpine({ ridgeLclM: 2257 });
    const c1 = 1 * clearLat.columns + 1;
    expect(clearLat.climbMps[c1]!).toBeGreaterThan(0.5);
    expect(clearLat.hazard[c1]).toBe(0);

    // Lowering ridge cumulus LCL to 2000 m (186 m < 350 m) trips hard non-relaxable lowCloudHaz.
    const lowLat = await buildAlpine({ ridgeLclM: 2000 });
    expect(lowLat.hazard[c1]).toBe(1);
    expect(lowLat.windOnlyHazard![c1]).toBe(0);

    // (b) Dry CLOUD_BLUE peak (1950 m, 3100 m LCL) does NOT override cumulus LCL (2000 m) or hide low-cloud hazard.
    const dryPeakLat = await buildAlpine({ ridgeLclM: 2000, dryBluePeak: true });
    expect(dryPeakLat.hazard[c1]).toBe(1);
    expect(dryPeakLat.windOnlyHazard![c1]).toBe(0);
    expect(dryPeakLat.ceilingM[c1]!).toBeLessThanOrEqual(2000);

    // (c) Ridge-relative bestA = 397 m (< 650 m) with mslVal - sGnd = 1701 m >= 650 m STILL reads WIND_LIFT_MODE (70.2 km/h) and blocks.
    const windyLat = await buildAlpine({ ridgeLclM: 2400, shallowRidgeWind: true });
    expect(windyLat.hazard[c1]).toBe(1);
    expect(windyLat.windLayerQ![c1]! * 0.25 * 3.6).toBeGreaterThanOrEqual(70);

    // (d) 1 STATUS_VALID center + 15 STATUS_NO_LIFT neighbors -> STATUS_NO_LIFT (climbMps = 0, ceilingM = NaN).
    const noLiftLat = await buildAlpine({ ridgeLclM: 2400, majorityNoLift: true });
    expect(noLiftLat.climbMps[c1]).toBe(0);
    expect(Number.isNaN(noLiftLat.ceilingM[c1])).toBe(true);

    // (e) xcStride === 1 preserves exact center-pixel lift() (never promoted to off-center ridge pixel 2538 m).
    const stride1Lat = await buildAlpine({ ridgeLclM: 2400, nativeStride1: true });
    const s1c = 1 * stride1Lat.columns + 1;
    expect(stride1Lat.ceilingM[s1c]!).toBeLessThanOrEqual(1900);
  });

  it('maintains strict boolean equivalence between classifyHardHazard and isHardHazard and classifies all 14 unflyableDetail causes (#1803)', async () => {
    // 1. Exhaustive boolean equivalence across all truth-table inputs of isHardHazard / classifyHardHazard.
    for (const polar of Object.values(XC_POLAR_PRESETS)) {
      for (const aloft of [0, 12, 22]) {
        for (const layerQ of [0, 40, 90]) {
          for (const haz of [0, 1]) {
            for (const windOnly of [0, 1]) {
              for (const termQ of [0, 40, 56, 72]) {
                for (const mask of [undefined, 0, XC_HAZ_STORM, XC_HAZ_RAIN, XC_HAZ_LOW_CLOUD, XC_HAZ_GUST, XC_HAZ_WIND_ALOFT, XC_HAZ_STAR, XC_HAZ_STORM | XC_HAZ_WIND_ALOFT]) {
                  for (const sev of [0, XC_SEVERE_STORM]) {
                    const mini = {
                      hazard: Uint8Array.of(haz),
                      ...(mask !== undefined ? { hazardMask: Uint8Array.of(mask) } : {}),
                      severeHazard: Uint8Array.of(sev),
                      windOnlyHazard: Uint8Array.of(windOnly),
                      windLayerQ: Uint8Array.of(layerQ),
                      windTermQ: Uint8Array.of(termQ),
                      windU: Float32Array.of(aloft),
                      windV: Float32Array.of(0)
                    };
                    for (const allowWh of [false, true]) {
                      for (const terminal of [false, true]) {
                        const hit = classifyHardHazard(mini, 0, polar, allowWh, terminal);
                        expect(Boolean(hit)).toBe(isHardHazard(mini, 0, polar, allowWh, terminal));
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // Convective storm with 80 km/h aloft wind always reports `storm`, never `wind-aloft`.
    const stormAndWind = classifyHardHazard({
      hazard: Uint8Array.of(1),
      hazardMask: Uint8Array.of(XC_HAZ_STORM | XC_HAZ_WIND_ALOFT),
      severeHazard: Uint8Array.of(XC_SEVERE_STORM | XC_SEVERE_ROUTE),
      windOnlyHazard: Uint8Array.of(0),
      windLayerQ: Uint8Array.of(90),
      windTermQ: Uint8Array.of(70),
      windU: Float32Array.of(22),
      windV: Float32Array.of(0)
    }, 0, XC_POLAR_PRESETS['pg-sport'], true, true);
    expect(stormAndWind).toEqual({ cause: 'storm' });

    // 2. All 14 causes through suggestXcRoutes (and unflyableReason parity).
    const makeBase = () => {
      const lat = makeSyntheticLattice({ columns: 11, rows: 11, windU: 1, windV: 0, climbMps: 1.8, ceilingM: 2200 });
      const cells = lat.columns * lat.rows, F = lat.frames.length;
      return {
        ...lat,
        hazardMask: new Uint8Array(F * cells),
        windOnlyHazard: new Uint8Array(F * cells),
        windLayerQ: new Uint8Array(F * cells),
        windTermQ: new Uint8Array(F * cells)
      };
    };
    const origin = { lat: 45.8, lon: 6.2, groundM: 600 };

    // (a) Populated routes never emit unflyableDetail.
    const okRes = suggestXcRoutes(makeBase(), origin, { polar: 'pg-sport' });
    expect(okRes.routes.length).toBeGreaterThan(0);
    expect(okRes.summary.unflyableReason).toBeNull();
    expect(okRes.summary.unflyableDetail).toBeUndefined();

    // (b) Airspace start blocks: surface, MSL 6500 ft, FL85 (no ceilingM/datum), 500 ft AGL and FL75 over 1,800 m ground.
    const airCases = [
      ['0 ft GND', { cause: 'airspace-surface', scope: 'start' }],
      ['6500 ft MSL', { cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' }],
      ['85 FL STD', { cause: 'airspace-ceiling', scope: 'start', flightLevel: 85 }],
      // The FL75 floor, estimated at 960 hPa and ISA -20 °C (1,680 m MSL), sits below this ground: it holds the start and reads as FL75 (#2339).
      ['75 FL STD', { cause: 'airspace-ceiling', scope: 'start', flightLevel: 75 }],
      ['500 ft GND', { cause: 'airspace-ceiling', scope: 'start', ceilingM: 152, ceilingDatum: 'AGL' }]
    ] as const;
    for (const [floor, expected] of airCases) {
      const airspace = boxAir([limitBox(44, 47, 4, 8, floor)]);
      const lat = makeBase();
      lat.groundM.fill(1800); lat.crestM.fill(1800);
      const res = suggestXcRoutes({ ...lat, airspace }, { ...origin, groundM: 1800 }, { polar: 'pg-sport' });
      expect(res.routes).toHaveLength(0);
      expect(res.summary.unflyableReason).toBe('hazard');
      expect(res.summary.unflyableDetail).toEqual(expected);
      expect(routeEstimateResponseSchema.safeParse(res).success).toBe(true);
    }

    // A 100 m AGL ceiling over Dead Sea ground (-400 m) validates cleanly.
    {
      const lat = makeBase();
      lat.groundM.fill(-400); lat.crestM.fill(-400);
      const res = suggestXcRoutes({
        ...lat,
        airspace: boxAir([limitBox(44, 47, 4, 8, '100 m GND')])
      }, { ...origin, groundM: -400 }, { polar: 'pg-sport' });
      expect(res.summary.unflyableDetail).toEqual({ cause: 'airspace-ceiling', scope: 'start', ceilingM: 100, ceilingDatum: 'AGL' });
      expect(routeEstimateResponseSchema.safeParse(res).success).toBe(true);
    }

    // (c) Start weather hazard causes: storm, rain, low-cloud, gusts (scoped to blocking frames), wind-aloft (pg-club 56 km/h with hazard === 0), hazard (star only).
    const base0 = makeBase(), oCell = locateLatticePoint(base0, origin.lat, origin.lon).cell, cells = base0.columns * base0.rows, F = base0.frames.length;
    for (const [bit, cause] of [[XC_HAZ_STORM, 'storm'], [XC_HAZ_RAIN, 'rain'], [XC_HAZ_LOW_CLOUD, 'low-cloud'], [XC_HAZ_STAR, 'hazard']] as const) {
      const lat = makeBase();
      for (let f = 0; f < F; f++) { lat.hazard[f * cells + oCell] = 1; lat.hazardMask[f * cells + oCell] = bit; }
      const res = suggestXcRoutes(lat, origin, { polar: 'pg-sport' });
      expect(res.summary.unflyableReason).toBe('hazard');
      expect(res.summary.unflyableDetail).toEqual({ cause, scope: 'start' });
    }

    // Gusts: peak windKmh scoped strictly to blocking frames (non-blocking gust on unblocked frame ignored).
    {
      const lat = makeBase();
      for (let f = 0; f < F; f++) {
        const fc = f * cells + oCell;
        lat.hazard[fc] = 1;
        lat.hazardMask[fc] = XC_HAZ_GUST;
        lat.windOnlyHazard[fc] = 1;
        lat.windTermQ[fc] = f === 3 ? 64 : 62; // 57.6 km/h vs 55.8 km/h (> pg-club 54 km/h terminal gust ceiling, < 60 km/h windOnly)
      }
      const res = suggestXcRoutes(lat, origin, { polar: 'pg-club' });
      expect(res.summary.unflyableReason).toBe('hazard');
      expect(res.summary.unflyableDetail).toEqual({ cause: 'gusts', scope: 'start', windKmh: 58 });
    }

    // Polar wind-aloft: 56 km/h (> pg-club 54 km/h aloft ceiling) blocks even with hazard === 0.
    {
      const lat = makeBase();
      for (let f = 0; f < F; f++) lat.windU[f * cells + oCell] = 56 / 3.6;
      const res = suggestXcRoutes(lat, origin, { polar: 'pg-club' });
      expect(res.summary.unflyableReason).toBe('hazard');
      expect(res.summary.unflyableDetail).toEqual({ cause: 'wind-aloft', scope: 'start', windKmh: 56 });
    }

    // (d) low-top vs no-lift: workM = 120 m (climbMps === 0 yet finite ceilingM < reqAlt) -> low-top; morning low + afternoon tall weak -> no-lift.
    {
      const lat = makeBase();
      for (let f = 0; f < F; f++) { lat.ceilingM[f * cells + oCell] = 900; lat.climbMps[f * cells + oCell] = 0; }
      const lowTop = suggestXcRoutes(lat, origin, { polar: 'pg-sport' });
      expect(lowTop.summary.unflyableReason).toBe('no-lift');
      expect(lowTop.summary.unflyableDetail).toEqual({ cause: 'low-top', scope: 'start' });

      lat.ceilingM[3 * cells + oCell] = 2200; // Afternoon reaches reqAlt, still 0 climb -> no-lift (not low-top)
      const weakLift = suggestXcRoutes(lat, origin, { polar: 'pg-sport' });
      expect(weakLift.summary.unflyableReason).toBe('no-lift');
      expect(weakLift.summary.unflyableDetail).toEqual({ cause: 'no-lift', scope: 'start' });
    }

    // (e) Corridor no-route vs corridor airspace (>= 60% of 5x5 land ring blocked by airspace).
    {
      const lat = makeBase();
      for (let f = 0; f < F; f++) for (let i = 0; i < cells; i++) if (i !== oCell) lat.climbMps[f * cells + i] = 0;
      const noRoute = suggestXcRoutes(lat, origin, { polar: 'pg-sport' });
      expect(noRoute.summary.unflyableReason).toBe('no-lift');
      expect(noRoute.summary.unflyableDetail).toEqual({ cause: 'no-route', scope: 'corridor' });

      const ringAirLat = makeBase();
      const surfRing = suggestXcRoutes({
        ...ringAirLat,
        airspace: holeAir(origin.lat, origin.lon, 0.03, '0 ft GND')
      }, origin, { polar: 'pg-sport' });
      expect(surfRing.routes).toHaveLength(0);
      expect(surfRing.summary.unflyableReason).toBe('hazard');
      expect(surfRing.summary.unflyableDetail).toEqual({ cause: 'airspace-surface', scope: 'corridor' });

      const ceilRing = suggestXcRoutes({
        ...ringAirLat,
        airspace: holeAir(origin.lat, origin.lon, 0.03, '830 m MSL')
      }, origin, { polar: 'pg-sport' });
      expect(ceilRing.routes).toHaveLength(0);
      expect(ceilRing.summary.unflyableReason).toBe('hazard');
      expect(ceilRing.summary.unflyableDetail).toEqual({ cause: 'airspace-ceiling', scope: 'corridor' });
    }

    // (f) Trailing-hour block sets validTime to the blocking f + 1 frame; peak speed on a later frame keeps that frame's validTime;
    //     non-severe 50-59 km/h gusts never mask >75 km/h wind aloft; sunset climb-out timeout never flips to corridor airspace.
    {
      const lat = makeBase();
      for (let f = 0; f < F; f++) { lat.climbMps[f * cells + oCell] = f === 0 ? 1.8 : 0; }
      lat.hazard[1 * cells + oCell] = 1;
      lat.hazardMask[1 * cells + oCell] = XC_HAZ_GUST;
      lat.windTermQ[1 * cells + oCell] = 68; // 61.2 -> 62 km/h
      const trail = suggestXcRoutes(lat, origin, { polar: 'pg-sport' });
      expect(trail.routes).toHaveLength(0);
      expect(trail.summary.unflyableReason).toBe('hazard');
      expect(trail.summary.unflyableDetail).toEqual({
        cause: 'gusts', scope: 'start', windKmh: 62, validTime: lat.frames[1]!.validTime
      });

      // Peak speed on non-selected later frame preserves that frame's validTime even when selected f0 is also blocked.
      const peakLater = makeBase();
      for (let f = 0; f < F; f++) {
        const fc = f * cells + oCell;
        peakLater.hazard[fc] = 1;
        peakLater.hazardMask[fc] = XC_HAZ_GUST;
        peakLater.windTermQ[fc] = f === 3 ? 91 : 67; // f0..f2: 60.3 -> 61 km/h; f3: 81.9 -> 82 km/h
      }
      const peakRes = suggestXcRoutes(peakLater, origin, { polar: 'pg-sport', preferredStartMs: peakLater.frames[0]!.validMs });
      expect(peakRes.summary.unflyableDetail).toEqual({
        cause: 'gusts', scope: 'start', windKmh: 82, validTime: peakLater.frames[3]!.validTime
      });

      // Non-severe 52 km/h gusts alongside 78 km/h aloft wind (sevWind -> windOnlyHazard = 0) classify as wind-aloft (both terminal & corridor),
      // while severe 62 km/h gusts alongside 80 km/h aloft wind classify as gusts (both masked & unmasked).
      const galeLat = makeBase();
      galeLat.hazard[oCell] = 1;
      galeLat.hazardMask[oCell] = XC_HAZ_GUST | XC_HAZ_WIND_ALOFT;
      galeLat.windTermQ[oCell] = 58; // 52.2 km/h (below 60 km/h severe & pg-sport 58.5 km/h terminal)
      galeLat.windLayerQ[oCell] = 87; // 78.3 -> 79 km/h
      expect(classifyHardHazard(galeLat, oCell, XC_POLAR_PRESETS['pg-sport'], true, true)).toEqual({ cause: 'wind-aloft', windKmh: 79 });
      expect(classifyHardHazard(galeLat, oCell, XC_POLAR_PRESETS['pg-sport'], true, false)).toEqual({ cause: 'wind-aloft', windKmh: 79 });
      expect(classifyHardHazard(galeLat, oCell, XC_POLAR_PRESETS['hang-glider'], true, true)).toEqual({ cause: 'wind-aloft', windKmh: 79 });
      galeLat.windTermQ[oCell] = 69; // 62.1 -> 63 km/h severe surface gust
      expect(classifyHardHazard(galeLat, oCell, XC_POLAR_PRESETS['pg-sport'], true, true)).toEqual({ cause: 'gusts', windKmh: 63 });
      const { hazardMask: _omitMask, ...unmaskedGale } = galeLat;
      expect(classifyHardHazard(unmaskedGale, oCell, XC_POLAR_PRESETS['pg-sport'], true, true)).toEqual({ cause: 'gusts', windKmh: 63 });

      // Sunset climb-out failure (climbableStarts empty -> corridorTested = false) inside a free carve-out surrounded by CTR stays no-lift/no-route.
      // The hours move to 12-19 UTC, so the sun sets about 20 minutes after the last one.
      const sunsetBase = makeBase(), hours = 2 * 3_600_000;
      const sunsetLat = { ...sunsetBase, frames: sunsetBase.frames.map(f => ({ ...f, validMs: f.validMs + hours, validTime: new Date(f.validMs + hours).toISOString() })) };
      for (let f = 0; f < F; f++) {
        sunsetLat.climbMps[f * cells + oCell] = f === F - 2 ? 0.16 : 0; // only lastDayF (before the night frame) has slow climb -> cannot climb out before sunset
      }
      const sunsetRes = suggestXcRoutes({
        ...sunsetLat,
        airspace: holeAir(origin.lat, origin.lon, 0.03, '0 ft GND')
      }, origin, { polar: 'pg-sport' });
      expect(sunsetRes.routes).toHaveLength(0);
      expect(sunsetRes.summary.unflyableReason).toBe('no-lift');
      expect(sunsetRes.summary.unflyableDetail).toEqual({ cause: 'no-route', scope: 'corridor' });

      // 0 FL STD over sub-sea-level terrain (-200 m) omits schema-invalid flightLevel: 0 and reports the buffered height it leaves.
      const fl0 = suggestXcRoutes({
        ...makeBase(),
        groundM: new Float32Array(cells).fill(-200),
        crestM: new Float32Array(cells).fill(-200),
        airspace: boxAir([limitBox(44, 47, 4, 8, '0 FL STD')]) // reports the index's buffered estimate, not a published limit
      }, { ...origin, groundM: -200 }, { polar: 'pg-sport' });
      expect(fl0.summary.unflyableReason).toBe('hazard');
      expect(fl0.summary.unflyableDetail).toEqual({ cause: 'airspace-ceiling', scope: 'start', ceilingM: -30, ceilingDatum: 'MSL' });
    }

    // (g) unavailable, outside-domain, no-daylight.
    {
      const unav = makeBase();
      for (let f = 0; f < F; f++) unav.unavailable[f * cells + oCell] = 1;
      expect(suggestXcRoutes(unav, origin).summary.unflyableDetail).toEqual({ cause: 'unavailable' });

      const night = makeBase();
      night.daylight.fill(0);
      expect(suggestXcRoutes(night, origin).summary.unflyableDetail).toEqual({ cause: 'no-daylight' });

      expect(suggestXcRoutes(makeBase(), { lat: 80, lon: 6.2 }).summary.unflyableDetail).toEqual({ cause: 'outside-domain' });
    }

    // (h) Windowed buildMapDataXcLattice populates hazardMask while whole-domain omits it, and 21 km dilation does NOT set XC_HAZ_STORM.
    {
      const grid: RegularLatLonGrid = { kind: 'regular-latlon', width: 10, height: 10, earthRadiusM: 6_371_229, lon0: 6, lat0: 46, dx: 0.06, dy: -0.06, wrapLongitude: false };
      const localFrames: XcFrameMeta[] = [{ id: 'f012', validMs: Date.UTC(2026, 6, 15, 12), validTime: '2026-07-15T12:00:00.000Z' }];
      const provider: MapDataChunkProvider = {
        async readFrame(frame) {
          const layers = ['overview-terrain-m', 'thermal-velocity', 'surface-lcl-msl', 'star-rating', 'precip-rate', 'wind-gust-10m', 'cape-jkg'] as const;
          return {
            version: 6, frame, levels: 1, tileSize: 16, fineTileSize: 64, wind: [], fine: [],
            lift: [{ stride: 2, shards: [] }], overview: [{ stride: 1, shards: [] }],
            fields: layers.map(layer => {
              const enc = layer === 'overview-terrain-m' ? OVERVIEW_TERRAIN_ENCODING : FIELD_ENCODINGS[layer]!;
              return { layer, scale: enc.scale, offset: enc.offset, levels: [{ stride: 1 }], shards: [] };
            })
          };
        },
        async readSpans(frame, kind, _s, size, spans) {
          const out = new Map<number, Uint8Array>();
          for (const { start, count } of spans) for (let id = start; id < start + count; id++) {
            if (kind === 'lift-2') {
              const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
              for (let i = 0; i < size / 6; i++) {
                dv.setUint16(i * 6, encodeLift(2200), true);
                dv.setUint16(i * 6 + 2, encodeLift(1600), true);
                dv.setUint8(i * 6 + 4, STATUS_VALID);
              }
              out.set(id, toBytePlanes(raw, 6));
            } else if (kind === 'overview-1') {
              out.set(id, encodeOverviewMode(new Float32Array(1024).fill(3), new Float32Array(1024), new Uint8Array(1024)));
            } else {
              const fd = frame.fields!.find(f => kind === 'field-' + f.layer)!;
              const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
              const side = Math.round(Math.sqrt(size / 3));
              for (let i = 0; i < size / 3; i++) {
                const x = i % side, y = Math.floor(i / side);
                let v = 0, fl = STATUS_VALID;
                if (fd.layer === 'overview-terrain-m') v = 600;
                else if (fd.layer === 'thermal-velocity') v = 2.0;
                else if (fd.layer === 'surface-lcl-msl') { v = 2400; fl = STATUS_VALID | CLOUD_LAND; }
                else if (fd.layer === 'star-rating') v = 3.5;
                else if (fd.layer === 'precip-rate' && x === 2 && y === 2) { v = 1.2; fl = STATUS_VALID | (1 << PRECIP_STORM_SHIFT); }
                else if (fd.layer === 'wind-gust-10m' && x === 4 && y === 2) v = 15.5; // 55.8 km/h gust (>= gustLim, < 60 km/h severe) within 21 km of storm at (2, 2)
                else if (fd.layer === 'cape-jkg') v = 300;
                dv.setUint16(i * 3, Math.max(0, Math.min(65535, Math.round(v * fd.scale) + fd.offset)), true);
                dv.setUint8(i * 3 + 2, fl);
              }
              out.set(id, toBytePlanes(raw, 3));
            }
          }
          return out;
        }
      };
      const fullLat = await buildMapDataXcLattice({ model: 'm', buildId: 'b', localSolarDate: '2026-07-15', nativeGrid: grid, fineGrid: grid, frames: localFrames, provider });
      expect(fullLat.hazardMask).toBeUndefined();
      const winLat = await buildMapDataXcLattice({
        model: 'm', buildId: 'b', localSolarDate: '2026-07-15', nativeGrid: grid, fineGrid: grid, frames: localFrames, provider,
        window: { lat: 45.7, lon: 6.3, radiusM: 50_000 }
      });
      expect(winLat.hazardMask).toBeDefined();
      const stormCell = locateLatticePoint(winLat, 46 - 2 * 0.06, 6 + 2 * 0.06).cell;
      const gustCell = locateLatticePoint(winLat, 46 - 2 * 0.06, 6 + 4 * 0.06).cell;
      expect(winLat.hazardMask![stormCell]! & XC_HAZ_STORM).toBe(XC_HAZ_STORM);
      // Neighbor within 21 km convective dilation has windOnlyHazard === 0, yet keeps its real XC_HAZ_GUST cause without phantom XC_HAZ_STORM!
      expect(winLat.windOnlyHazard![gustCell]).toBe(0);
      expect(winLat.hazardMask![gustCell]! & XC_HAZ_STORM).toBe(0);
      expect(winLat.hazardMask![gustCell]! & XC_HAZ_GUST).toBe(XC_HAZ_GUST);
    }
  });

  it('pools Tekapo / Mt John alpine-lake shoreline cells at stride=1 w* without lake-LCL crush while keeping >75% water non-thermal', async () => {
    // 1.5 km WRF NZ Alps grid (stride 4 -> 6 km XC cells = 4x4 native & 4x4 lift-2 texels), node-aligned fine (N-1)*2+1
    const natG: RegularLatLonGrid = {
      kind: 'regular-latlon', width: 49, height: 49, lat0: -43.7, lon0: 170.1, dx: 0.0185, dy: -0.0135,
      wrapLongitude: false, earthRadiusM: 6_371_229
    };
    const fineG: RegularLatLonGrid = { ...natG, width: (natG.width - 1) * 2 + 1, height: (natG.height - 1) * 2 + 1, dx: 0.00925, dy: -0.00675 };
    const nzFrames: XcFrameMeta[] = Array.from({ length: 6 }, (_, h) => {
      const validMs = Date.UTC(2026, 11, 29, 23 + h); // 12:00..17:00 NZDT
      return { id: `tk${h}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const liftCols = liftOverviewLayout(fineG, 2).columns, fldCols = fieldLayout(natG, 1).columns;
    const baseFields = [
      { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING },
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']! },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']! },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']! },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']! },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']! },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']! }
    ];
    // Cell (c=6, r=6) = native [24..27]x[24..27]: Mt John shoreline (12/16 = 75% 710 m Lake Tekapo water + 4/16 = 25% 1030 m launch).
    // Cell (c=5, r=6) = native [20..23]x[24..27]: wide Lake Tekapo (13/16 = 81.25% > 75% water + 3/16 land -> must stay 0 thermalling).
    // Cell (c=0, r=6) = native [0..3]x[24..27]: 0 m open sea (CLOUD_LAND = 0 -> land = 0, 0 thermalling).
    const inCell = (x: number, y: number, c: number, r: number) => x >= c * 4 && x < c * 4 + 4 && y >= r * 4 && y < r * 4 + 4;
    const isShoreWater = (x: number, y: number) => inCell(x, y, 6, 6) && x < 27; // 12 of 16 pixels
    const isShoreMount = (x: number, y: number) => inCell(x, y, 6, 6) && x === 27; // 4 of 16 pixels (25%)
    const isWideLakeWater = (x: number, y: number) => inCell(x, y, 5, 6) && !(x === 20 && y < 27); // 13 of 16 pixels (>75%)
    const isSea = (x: number) => x < 4;

    const provider: MapDataChunkProvider = {
      async readFrame(frameId) {
        return {
          version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const, wind: [], fine: [],
          overview: [{ stride: 2, shards: [] }], lift: [{ stride: 2, shards: [] }],
          fields: baseFields.map(f => ({
            layer: f.layer, scale: f.scale, offset: f.offset,
            levels: f.layer === 'thermal-velocity' ? [{ stride: 1 }, { stride: 2 }, { stride: 4 }] : [{ stride: 1 }],
            shards: []
          }))
        };
      },
      async readSpans(fr, kind, _s, size, spans) {
        const map = new Map<number, Uint8Array>();
        for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
          if (kind === 'lift-2') {
            const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
            const tx = (id % liftCols) * LIFT_OVERVIEW_TILE_SIZE, ty = Math.floor(id / liftCols) * LIFT_OVERVIEW_TILE_SIZE;
            for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
              const x = tx + (i % LIFT_OVERVIEW_TILE_SIZE), y = ty + Math.floor(i / LIFT_OVERVIEW_TILE_SIZE);
              const water = isShoreWater(x, y) || isWideLakeWater(x, y) || isSea(x);
              const msl = isSea(x) ? 0 : water ? 710 : isShoreMount(x, y) ? 2050 : 2250;
              const agl = water ? 0 : isShoreMount(x, y) ? 1020 : 1450;
              dv.setUint16(i * 6, encodeLift(msl), true);
              dv.setUint16(i * 6 + 2, encodeLift(agl), true);
              dv.setUint8(i * 6 + 4, water ? STATUS_NO_LIFT : STATUS_VALID);
            }
            map.set(id, toBytePlanes(raw, 6));
          } else if (kind === 'overview-2') {
            map.set(id, encodeOverviewMode(
              new Float32Array(WIND_OVERVIEW_CELLS).fill(1.5),
              new Float32Array(WIND_OVERVIEW_CELLS).fill(-0.5),
              new Uint8Array(WIND_OVERVIEW_CELLS).fill(STATUS_VALID)
            ));
          } else {
            const fd = baseFields.find(f => `field-${f.layer}` === kind)!;
            const coarse = id >= fieldLayout(natG, 1).total;
            const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
            const tx = (id % fldCols) * FIELD_TILE_SIZE, ty = Math.floor(id / fldCols) * FIELD_TILE_SIZE;
            for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
              const x = tx + (i % FIELD_TILE_SIZE), y = ty + Math.floor(i / FIELD_TILE_SIZE);
              const lakeWater = isShoreWater(x, y) || isWideLakeWater(x, y), sea = isSea(x);
              let val = 0, fl = STATUS_VALID;
              if (fd.layer === 'overview-terrain-m') val = sea ? 0 : lakeWater ? 710 : isShoreMount(x, y) ? 1030 : 800;
              else if (fd.layer === 'thermal-velocity') {
                // Coarse stride 2/4 levels carry diluted 0.55 m/s pre-average; stride=1 must be selected so 4/16 x 2.2 m/s pools to 2.2 m/s.
                if (coarse) val = 0.55;
                else if (sea || lakeWater) val = 0;
                else { val = 2.2; fl = STATUS_VALID | SUPPORT_CUMULUS; }
              } else if (fd.layer === 'surface-lcl-msl') {
                if (sea) { val = 950; fl = STATUS_VALID; }
                else if (lakeWater) { val = 1080; fl = STATUS_VALID | CLOUD_LAND; } // CLOUD_LAND=1 + CLOUD_BLUE + 1080 m cold-lake LCL
                else { val = 2050; fl = STATUS_VALID | CLOUD_LAND | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
              } else if (fd.layer === 'star-rating') val = 3.8;
              else if (fd.layer === 'wind-gust-10m') val = 5.0;
              else if (fd.layer === 'cape-jkg') val = 80;
              dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
              dv.setUint8(i * 3 + 2, fl);
            }
            map.set(id, toBytePlanes(raw, 3));
          }
        }
        return map;
      }
    };

    const lat = await buildMapDataXcLattice({
      model: 'wrf-nz-alps-1p5km', buildId: 'tekapo', localSolarDate: '2026-12-30',
      nativeGrid: natG, fineGrid: fineG, frames: nzFrames, provider
    });
    const C = lat.columns, mtJohn = 6 * C + 6, wideLake = 6 * C + 5, seaCell = 6 * C + 0;
    expect(lat.land[mtJohn]).toBe(1);
    expect(lat.hazard[mtJohn]).toBe(0);
    expect(lat.ceilingM[mtJohn]).toBeGreaterThanOrEqual(2000); // uncrushed ~2050 m cumulus cloud base, NOT 1080 m lake LCL
    expect(lat.climbMps[mtJohn]).toBeGreaterThan(1.2); // pooled from 2.2 m/s stride-1 land thermals, NOT 0.55 m/s stride-4 dilution
    expect(lat.climbMps[wideLake]).toBe(0); // 13/16 (>75%) water stays 0 thermalling
    expect(lat.land[seaCell]).toBe(0);
    expect(lat.climbMps[seaCell]).toBe(0);

    const est = suggestXcRoutes(lat, { lat: lat.lats[mtJohn]!, lon: lat.lons[mtJohn]!, name: 'Mt John', groundM: 1030 }, { polar: 'pg-sport' });
    expect(est.summary.unflyableReason).toBeNull();
    expect(est.routes.length).toBeGreaterThan(0);
    expect(est.summary.maxFaiTriangleKm).toBeGreaterThan(40);
  });

  it('preserves 4-connected diagonal knife-edge & OVERVIEW_TERRAIN_CREST_SHIFT ridges via span-th highest crestM while dropping 1..span-1 spires', async () => {
    const day3: XcFrameMeta[] = [0, 1, 2].map(h => {
      const validMs = Date.UTC(2026, 11, 30, 1 + h);
      return { id: `r${h}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const baseFields = [
      { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING },
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']! },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']! },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']! },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']! },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']! },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']! }
    ];
    const buildWithTerrain = async (
      natG: RegularLatLonGrid,
      fineG: RegularLatLonGrid,
      terrAt: (x: number, y: number) => [gnd: number, crestShiftSteps: number]
    ) => {
      const liftCols = liftOverviewLayout(fineG, 2).columns, fldCols = fieldLayout(natG, 1).columns;
      const provider: MapDataChunkProvider = {
        async readFrame(frameId) {
          return {
            version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const, wind: [], fine: [],
            overview: [{ stride: 1, shards: [] }], lift: [{ stride: 2, shards: [] }],
            fields: baseFields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: [] }))
          };
        },
        async readSpans(_fr, kind, _s, size, spans) {
          const map = new Map<number, Uint8Array>();
          for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
            if (kind === 'lift-2') {
              const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
              const tx = (id % liftCols) * LIFT_OVERVIEW_TILE_SIZE, ty = Math.floor(id / liftCols) * LIFT_OVERVIEW_TILE_SIZE;
              for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
                const x = tx + (i % LIFT_OVERVIEW_TILE_SIZE), y = ty + Math.floor(i / LIFT_OVERVIEW_TILE_SIZE);
                const [gnd] = terrAt(x, y);
                dv.setUint16(i * 6, encodeLift(2500), true);
                dv.setUint16(i * 6 + 2, encodeLift(Math.max(100, 2500 - gnd)), true);
                dv.setUint8(i * 6 + 4, STATUS_VALID);
              }
              map.set(id, toBytePlanes(raw, 6));
            } else if (kind === 'overview-1') {
              map.set(id, encodeOverviewMode(
                new Float32Array(WIND_OVERVIEW_CELLS).fill(4.0),
                new Float32Array(WIND_OVERVIEW_CELLS),
                new Uint8Array(WIND_OVERVIEW_CELLS).fill(STATUS_VALID)
              ));
            } else {
              const fd = baseFields.find(f => `field-${f.layer}` === kind)!;
              const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
              const tx = (id % fldCols) * FIELD_TILE_SIZE, ty = Math.floor(id / fldCols) * FIELD_TILE_SIZE;
              for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
                const x = tx + (i % FIELD_TILE_SIZE), y = ty + Math.floor(i / FIELD_TILE_SIZE);
                let val = 0, fl = STATUS_VALID;
                if (fd.layer === 'overview-terrain-m') {
                  const [gnd, steps] = terrAt(x, y);
                  val = gnd;
                  fl = STATUS_VALID | (Math.min(63, steps) << OVERVIEW_TERRAIN_CREST_SHIFT);
                } else if (fd.layer === 'thermal-velocity') val = 2.4;
                else if (fd.layer === 'surface-lcl-msl') { val = 2500; fl = STATUS_VALID | CLOUD_LAND | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                else if (fd.layer === 'star-rating') val = 4.0;
                else if (fd.layer === 'wind-gust-10m') val = 4.0;
                else if (fd.layer === 'cape-jkg') val = 50;
                dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
                dv.setUint8(i * 3 + 2, fl);
              }
              map.set(id, toBytePlanes(raw, 3));
            }
          }
          return map;
        }
      };
      return buildMapDataXcLattice({ model: 'wrf', buildId: 'ridge', localSolarDate: '2026-12-30', nativeGrid: natG, fineGrid: fineG, frames: day3, provider });
    };

    // 1. 4x4 XC cells (span = 3): diagonal 4-connected knife-edge ridge across column c=6 (3 pixels/cell at 2600 m, ceiling=2500 m)
    //    preserves full 2600 m barrier with 0 tunneling, while a 2-pixel isolated corner spire at (c=2, r=6) drops cleanly to 600 m.
    const nat4: RegularLatLonGrid = { kind: 'regular-latlon', width: 49, height: 49, lat0: -44, lon0: 170, dx: 0.0185, dy: -0.0135, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const fine4: RegularLatLonGrid = { ...nat4, width: (nat4.width - 1) * 2 + 1, height: (nat4.height - 1) * 2 + 1, dx: 0.00925, dy: -0.00675 };
    const lat4 = await buildWithTerrain(nat4, fine4, (x, y) => {
      const c = (x / 4) | 0, r = (y / 4) | 0, lx = x & 3, ly = y & 3;
      // 4-connected diagonal staircase through every cell in column c=6: (0,0),(1,0),(1,1),(2,1),(2,2),(3,2),(3,3) -> >=3 pixels/cell
      if (c === 6 && (lx === ly || lx === ly + 1)) return [2600, 0];
      // Isolated 2-pixel corner spire (span - 1 = 2) on launch cell (c=2, r=6)
      if (c === 2 && r === 6 && lx === 0 && ly <= 1) return [2600, 0];
      return [600, 0];
    });
    const C4 = lat4.columns, spireCell4 = 6 * C4 + 2;
    expect(lat4.crestM[spireCell4]).toBe(850); // 2-pixel 2600 m corner spire dropped from crestM (clamped only to 850 m cell mean ground)!
    for (let r = 0; r < lat4.rows - 1; r++) expect(lat4.crestM[r * C4 + 6]).toBe(2600); // 4-connected diagonal ridge preserved!
    const solved4 = solveXcGrid(lat4, XC_POLAR_PRESETS['pg-sport']);
    expect(solved4.dayPeakOpenM[spireCell4]!).toBeGreaterThan(10_000);
    // Barrier at c=6 (~24 km east of c=2) blocks all eastward routes from tunneling past c=6
    const est4 = suggestXcRoutes(lat4, { lat: lat4.lats[spireCell4]!, lon: lat4.lons[spireCell4]!, groundM: 600 }, { polar: 'pg-sport' });
    for (const r of est4.routes) for (const tp of r.turnpoints) expect(tp.lon).toBeLessThan(lat4.lons[6 * C4 + 6]!);

    // 2. 2x2 XC cells (3 km native -> xcS=2, span = 2): OVERVIEW_TERRAIN_CREST_SHIFT fine-DEM ridge (2 pixels/cell -> preserved) vs 1-pixel spire (dropped)
    const nat2: RegularLatLonGrid = { kind: 'regular-latlon', width: 25, height: 25, lat0: -44, lon0: 170, dx: 0.037, dy: -0.027, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const fine2: RegularLatLonGrid = { ...nat2, width: (nat2.width - 1) * 2 + 1, height: (nat2.height - 1) * 2 + 1, dx: 0.0185, dy: -0.0135 };
    const steps1200 = Math.round(1200 / OVERVIEW_TERRAIN_CREST_STEP_M);
    const lat2 = await buildWithTerrain(nat2, fine2, (x, y) => {
      const c = (x / 2) | 0, r = (y / 2) | 0, lx = x & 1, ly = y & 1;
      if (c === 6 && lx === ly) return [700, steps1200]; // 2 diagonal pixels/cell with +1200 m fine-DEM crest shift -> preserved!
      if (c === 3 && r === 6 && lx === 0 && ly === 0) return [700, steps1200]; // 1 isolated corner spire pixel -> dropped!
      return [700, 0];
    });
    expect(lat2.crestM[6 * lat2.columns + 6]).toBe(700 + steps1200 * OVERVIEW_TERRAIN_CREST_STEP_M);
    expect(lat2.crestM[6 * lat2.columns + 3]).toBe(700);
  });

  it('handles steep alpine flanks, 8-octant safeExitMask, upper-ridge cloud shroud, zero-CAPE Divide wind+drizzle vs cold-pool showers, and Crown Terrace CTA', async () => {
    const sport = XC_POLAR_PRESETS['pg-sport'];
    const day6: XcFrameMeta[] = Array.from({ length: 6 }, (_, h) => {
      const validMs = Date.UTC(2026, 11, 29, 22 + h); // 11:00..16:00 NZDT
      return { id: `tc${h}`, validTime: new Date(validMs).toISOString(), validMs };
    });
    const baseFields = [
      { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING },
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']! },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']! },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']! },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']! },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']! },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']! }
    ];

    // 1. Live Treble Cone / Wanaka / Mt Roy 1.5 km WRF geometry (xcS = 4 -> 6 km cells):
    //    - Divide west of Treble Cone (c <= 4): 2300 m crest, 0.20 mm/h zero-CAPE drizzle + 55 km/h wind starHaz -> must NOT dilate conv=1 onto Wanaka!
    //    - Treble Cone launch cell (c = 5, r = 6): 1070 m launch on 2088 m ridge cell containing:
    //        * Lake Wanaka pixel (278 m, CLOUD_LAND=1, CLOUD_BLUE, 1192 m LCL, w*=0),
    //        * 321 m valley-shore pixel (< maxNatG - 400, 1658 m LCL, CLOUD_HILLS=1, CLOUD_CUMULUS),
    //        * Upper-ridge convective pixels (2088 m, w*=2.3 m/s, 2600 m LCL CLOUD_CUMULUS),
    //        * Frame tc0 dry shallow morning thermal (1850 m < 2088 m crest, base=2600 m -> pCeil.cloudBase === false -> lowCloudHaz === false!),
    //        * Frames tc1..tc5 thermal top 2180 m (< 2088 + 350 = 2438 m!) + 55 km/h gust windOnlyHazard.
    //    - Eastern Wanaka valley (c >= 6): 320 m valley floor, 2180 m ceiling, 52 km/h windOnlyHazard (relaxes for pg-sport / hang-glider).
    const natG: RegularLatLonGrid = { kind: 'regular-latlon', width: 65, height: 49, lat0: -44.3, lon0: 168.7, dx: 0.0185, dy: -0.0135, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const fineG: RegularLatLonGrid = { ...natG, width: (natG.width - 1) * 2 + 1, height: (natG.height - 1) * 2 + 1, dx: 0.00925, dy: -0.00675 };
    const liftCols = liftOverviewLayout(fineG, 2).columns, fldCols = fieldLayout(natG, 1).columns;
    const mkTrebleProvider = (opts?: { summitShroud?: boolean; minorityShroud?: boolean; dryUpperRidge?: boolean; calmColdPool?: boolean }): MapDataChunkProvider => ({
      async readFrame(frameId) {
        return {
          version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const, wind: [], fine: [],
          overview: [{ stride: 2, shards: [] }], lift: [{ stride: 2, shards: [] }],
          fields: baseFields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: [] }))
        };
      },
      async readSpans(fr, kind, _s, size, spans) {
        const map = new Map<number, Uint8Array>();
        for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
          if (kind === 'lift-2') {
            const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
            const tx = (id % liftCols) * LIFT_OVERVIEW_TILE_SIZE, ty = Math.floor(id / liftCols) * LIFT_OVERVIEW_TILE_SIZE;
            for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
              const x = tx + (i % LIFT_OVERVIEW_TILE_SIZE), y = ty + Math.floor(i / LIFT_OVERVIEW_TILE_SIZE);
              const c = (x / 4) | 0, r = (y / 4) | 0, lx = x & 3, ly = y & 3;
              if (c === 5 && r === 6 && lx === 3 && ly === 3) {
                dv.setUint16(i * 6, encodeLift(278), true); dv.setUint16(i * 6 + 2, 0, true); dv.setUint8(i * 6 + 4, STATUS_NO_LIFT);
                continue;
              }
              const gnd = c <= 4 ? 2300 : c === 5 && r === 6 ? (lx === 0 ? 2088 : lx <= 2 ? 950 : 321) : c === 5 ? 2250 : 320;
              const msl = fr.frame === 'tc0' && c === 5 && r === 6 ? 1920 : c <= 4 ? 2400 : 2180;
              const agl = Math.max(200, msl - Math.min(msl - 200, gnd));
              dv.setUint16(i * 6, encodeLift(msl), true);
              dv.setUint16(i * 6 + 2, encodeLift(agl), true);
              dv.setUint8(i * 6 + 4, STATUS_VALID);
            }
            map.set(id, toBytePlanes(raw, 6));
          } else if (kind === 'overview-2') {
            map.set(id, encodeOverviewMode(
              new Float32Array(WIND_OVERVIEW_CELLS).fill(2.5),
              new Float32Array(WIND_OVERVIEW_CELLS).fill(0.5),
              new Uint8Array(WIND_OVERVIEW_CELLS).fill(STATUS_VALID)
            ));
          } else {
            const fd = baseFields.find(f => `field-${f.layer}` === kind)!;
            const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
            const tx = (id % fldCols) * FIELD_TILE_SIZE, ty = Math.floor(id / fldCols) * FIELD_TILE_SIZE;
            for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
              const x = tx + (i % FIELD_TILE_SIZE), y = ty + Math.floor(i / FIELD_TILE_SIZE);
              const c = (x / 4) | 0, r = (y / 4) | 0, lx = x & 3, ly = y & 3;
              const tcCell = c === 5 && r === 6, divideRain = c === 4 && r === 6;
              const lakePx = tcCell && lx === 3 && ly === 3, shorePx = tcCell && lx === 2 && ly === 3;
              let val = 0, fl = STATUS_VALID;
              if (fd.layer === 'overview-terrain-m') {
                val = c <= 4 ? 2300 : tcCell ? (lakePx ? 278 : shorePx ? 321 : lx === 0 ? 2088 : 950) : c === 5 ? 2250 : 320;
              } else if (fd.layer === 'thermal-velocity') {
                val = lakePx ? 0 : 2.3;
                const dryUpper = tcCell && opts?.dryUpperRidge && lx === 0;
                const lowCu = tcCell && opts?.dryUpperRidge && lx >= 1 && !lakePx;
                if (!lakePx) fl = STATUS_VALID | (dryUpper ? 0 : lowCu ? SUPPORT_CUMULUS | SUPPORT_CLOUD_CAPPED | SUPPORT_OVERDEVELOPED : SUPPORT_CUMULUS);
              } else if (fd.layer === 'surface-lcl-msl') {
                if (lakePx) { val = 1192; fl = STATUS_VALID | CLOUD_LAND; } // cold Lake Wanaka LCL
                else if (shorePx || (tcCell && opts?.dryUpperRidge && lx >= 1)) {
                  val = 1658; fl = STATUS_VALID | CLOUD_LAND | CLOUD_HILLS | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT);
                } else if (tcCell && (opts?.summitShroud || (opts?.minorityShroud && lx === 0 && ly <= 2))) {
                  // Genuine 1.5 km summit cloud shroud where native CLOUD_HILLS=0 on upper-ridge pixels (2200 - 2088 = 112 m < 350 m)
                  val = 2200; fl = STATUS_VALID | CLOUD_LAND | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT);
                } else if (tcCell && (opts?.dryUpperRidge || opts?.minorityShroud)) {
                  val = 2280; fl = STATUS_VALID | CLOUD_LAND | (CLOUD_MAYBE << CLOUD_TIER_SHIFT);
                } else { val = 2600; fl = STATUS_VALID | CLOUD_LAND | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
              } else if (fd.layer === 'star-rating') {
                val = divideRain ? 0 : 2.3;
                if (divideRain || c >= 5) fl = divideRain ? STATUS_NO_LIFT : STATUS_VALID | (2 << STAR_HAZARD_SHIFT);
              } else if (fd.layer === 'precip-rate') {
                val = divideRain ? 0.20 : 0; // 0.20 mm/h (>= moistLim 0.10, < 0.50)
              } else if (fd.layer === 'wind-gust-10m') {
                val = divideRain ? (opts?.calmColdPool ? 5.0 : 15.3) : 14.5; // 55 km/h Divide wind vs 18 km/h calm cold-pool; 52.2 km/h Wanaka wind
              } else if (fd.layer === 'cape-jkg') val = 0; // zero CAPE
              dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
              dv.setUint8(i * 3 + 2, fl);
            }
            map.set(id, toBytePlanes(raw, 3));
          }
        }
        return map;
      }
    });

    const tcLat = await buildMapDataXcLattice({
      model: 'wrf-nz-alps-1p5km', buildId: 'tc', localSolarDate: '2026-12-30',
      nativeGrid: natG, fineGrid: fineG, frames: day6, provider: mkTrebleProvider()
    });
    const C = tcLat.columns, cells = C * tcLat.rows, tcIdx = 6 * C + 5;
    expect(tcLat.crestM[tcIdx]).toBe(2088);
    // Frame 0 dry shallow morning thermal (1850 m < 2088 m, pCeil.cloudBase === false) does NOT trigger lowCloudHaz and yields climbMps > 0 via continuous workM!
    expect(tcLat.climbMps[tcIdx]).toBeGreaterThan(0.5);
    expect(tcLat.hazard[tcIdx]).toBe(1); // from 52.2 km/h wind/starHaz only
    expect(tcLat.windOnlyHazard![tcIdx]).toBe(1); // zero-CAPE windy Divide drizzle at (c=4, r=6) did NOT dilate conv=1!
    expect(tcLat.windOnlyHazard![cells + tcIdx]).toBe(1);

    // Outbound climb-out into 320 m eastern Wanaka valley AND inbound closed-task return succeed below 2088 + 350 = 2438 m,
    // while westward back-wall piercing across c <= 4 (2300 m) and across Treble Cone's 2088 m west back-wall is strictly blocked!
    const tcOrigin = { lat: tcLat.lats[tcIdx]!, lon: tcLat.lons[tcIdx]! + 0.012, name: 'Treble Cone', groundM: 1070 };
    const tcAir = resolveOriginAir(tcLat, sport, tcIdx, tcOrigin.lat, tcOrigin.lon, 1070, locateLatticePoint(tcLat, tcOrigin.lat, tcOrigin.lon));
    expect(tcAir.flank).toBe(true);
    expect(tcAir.carveoutFlank).toBe(false);
    expect((tcAir.safeExitMask & ((tcAir.safeExitMask << 4) | (tcAir.safeExitMask >>> 4)))).toBe(0);
    expect(tcAir.safeExitMask & (1 << 0)).not.toBe(0); // East valley open
    expect(tcAir.safeExitMask & (1 << 4)).toBe(0); // West back-wall closed

    const tcSport = suggestXcRoutes(tcLat, tcOrigin, { polar: 'pg-sport' });
    expect(tcSport.summary.unflyableReason).toBeNull();
    expect(tcSport.routes.some(r => r.closed)).toBe(true);
    expect(tcSport.routes.every(r => r.windAdvisory === true)).toBe(true);
    for (const r of tcSport.routes) for (const tp of r.turnpoints) expect(tp.lon).toBeGreaterThanOrEqual(tcLat.lons[tcIdx]! - 1e-4);
    const tcHg = suggestXcRoutes(tcLat, tcOrigin, { polar: 'hang-glider' });
    expect(tcHg.routes.length).toBeGreaterThan(0);

    // Even if western cells (c <= 4) had low 400 m terrain, BOTH thermal (va > 0) AND pure-glide (va === 0) rays from Treble Cone
    // must be blocked westward by `safeExitMask` whenever `alt0 < 2088 + 350 = 2438 m`!
    const westLow = {
      ...tcLat,
      groundM: tcLat.groundM.slice(), crestM: tcLat.crestM.slice(),
      climbMps: tcLat.climbMps.slice(), ceilingM: tcLat.ceilingM.slice(),
      windU: new Float32Array(tcLat.windU.length), windV: new Float32Array(tcLat.windV.length),
      hazard: new Uint8Array(tcLat.hazard.length), windOnlyHazard: new Uint8Array(tcLat.hazard.length)
    };
    for (let i = 0; i < cells; i++) if (i !== tcIdx) { westLow.groundM[i] = 320; westLow.crestM[i] = 320; }
    westLow.crestM[6 * C + 4] = 1500; // west neighbor > lGnd + 150 so safeExitMask points strictly east
    westLow.ceilingM.fill(2250); // < 2088 + 350 = 2438 m!
    const westAir = resolveOriginAir(westLow, sport, tcIdx, tcOrigin.lat, tcOrigin.lon, 1070, locateLatticePoint(westLow, tcOrigin.lat, tcOrigin.lon));
    expect(westAir.safeExitMask & (1 << 4)).toBe(0);
    let dpThermWest = -1, dpThermEast = -1;
    solveXcOpenGrid(westLow, sport, {
      triangleCell: tcIdx, triangleCellCrestM: westAir.effCrest, triangleCellExitMask: westAir.safeExitMask
    }, ({ dpNext }, f, cell) => {
      if (f === 1 && cell === tcIdx) { dpThermEast = dpNext[cell * DIRS + 4]!; dpThermWest = dpNext[cell * DIRS + 12]!; }
      return 0;
    });
    expect(dpThermEast).toBeGreaterThan(20_000);
    expect(dpThermWest).toBe(0); // va > 0 westward thermal ray blocked!
    // Pure-glide (va === 0: climbMps = 0 on tcIdx, ceiling = 2250 -> workM > 600, < 2438 m): east glide succeeds, west glide blocked!
    const glideOnly = { ...westLow, climbMps: westLow.climbMps.slice() };
    for (let f = 0; f < day6.length; f++) glideOnly.climbMps[f * cells + tcIdx] = 0;
    let dpGlideWest = -1, dpGlideEast = -1;
    solveXcOpenGrid(glideOnly, sport, {
      triangleCell: tcIdx, triangleCellCrestM: westAir.effCrest, triangleCellExitMask: westAir.safeExitMask
    }, ({ dpNext }, f, cell) => {
      if (f === 1 && cell === tcIdx) { dpGlideEast = dpNext[cell * DIRS + 4]!; dpGlideWest = dpNext[cell * DIRS + 12]!; }
      return 0;
    });
    expect(dpGlideEast).toBeGreaterThan(5_000);
    expect(dpGlideWest).toBe(0); // va === 0 pure-glide westward ray blocked!
    // Direct flyLeg back-wall check: outbound leg due west across 2088 m back-wall at 2250 m ceiling is rejected by createChainEvaluator
    const westTarget = 6 * C + 2;
    const uTp = { lat: tcOrigin.lat, lon: tcOrigin.lon, groundM: 1070 }, wTp = { lat: westLow.lats[westTarget]!, lon: westLow.lons[westTarget]!, groundM: 320 };
    const dWest = distanceM(uTp, wTp);
    const westEv = createChainEvaluator(westLow, sport, {
      vertices: [
        { tp: uTp, fx: 5.2, fy: 6, clipped: false, distM: 0, azDeg: 0, score: 0 },
        { tp: wTp, fx: 2, fy: 6, clipped: false, distM: dWest, azDeg: 270, score: 1 }
      ],
      pairDistM: Float64Array.of(0, dWest, dWest, 0),
      pairUx: Float32Array.of(0, -1, 1, 0), pairUy: Float32Array.of(0, 0, 0, 0)
    }, tcIdx, 1070, [0, 1, 2, 3, 4, 5]);
    expect(westEv.evalChain([0, 1], 1, 'open')).toBeNull();

    // 2. Genuine 1.5 km upper-ridge cloud shroud (both full & minority 3/16 summit shroud, CLOUD_HILLS = 0 on summit pixels, LCL 2200 m over 2088 m crest) stays hard-blocked,
    //    while a drier CLOUD_MAYBE upper ridge (2605 m LCL) above 321 m shore cumulus (1658 m LCL) keeps 2180 m ceiling without false lowCloudHaz!
    const shroudLat = await buildMapDataXcLattice({
      model: 'wrf-nz-alps-1p5km', buildId: 'tc-shroud', localSolarDate: '2026-12-30',
      nativeGrid: natG, fineGrid: fineG, frames: day6.slice(1, 3), provider: mkTrebleProvider({ summitShroud: true })
    });
    expect(shroudLat.hazard[tcIdx]).toBe(1);
    expect(shroudLat.windOnlyHazard![tcIdx]).toBe(0);
    const minShroudLat = await buildMapDataXcLattice({
      model: 'wrf-nz-alps-1p5km', buildId: 'tc-min-shroud', localSolarDate: '2026-12-30',
      nativeGrid: natG, fineGrid: fineG, frames: day6.slice(1, 3), provider: mkTrebleProvider({ minorityShroud: true })
    });
    expect(minShroudLat.hazard[tcIdx]).toBe(1);
    expect(minShroudLat.windOnlyHazard![tcIdx]).toBe(0);
    const dryRidgeLat = await buildMapDataXcLattice({
      model: 'wrf-nz-alps-1p5km', buildId: 'tc-dry-ridge', localSolarDate: '2026-12-30',
      nativeGrid: natG, fineGrid: fineG, frames: day6.slice(1, 3), provider: mkTrebleProvider({ dryUpperRidge: true })
    });
    expect(dryRidgeLat.ceilingM[tcIdx]).toBe(2180);
    expect(dryRidgeLat.windOnlyHazard![tcIdx]).toBe(1);
    expect(dryRidgeLat.climbMps[tcIdx]).toBeGreaterThanOrEqual(tcLat.climbMps[ cells + tcIdx ]! - 1e-4);

    // 3. Calm-wind cold-pool shower (0.20 mm/h + starHaz + < 30 km/h wind at c=4, r=6) sets conv=1 and keeps Treble Cone windOnlyHazard=0!
    const coldPoolLat = await buildMapDataXcLattice({
      model: 'wrf-nz-alps-1p5km', buildId: 'tc-coldpool', localSolarDate: '2026-12-30',
      nativeGrid: natG, fineGrid: fineG, frames: day6.slice(1, 3), provider: mkTrebleProvider({ calmColdPool: true })
    });
    expect(coldPoolLat.hazard[tcIdx]).toBe(1);
    expect(coldPoolLat.windOnlyHazard![tcIdx]).toBe(0);

    // 4. 45-deg diagonal valley flank (NE valley, SW massif), !covered[nb] domain-rim flank, off-center narrow 1-cell ridge & conical peak
    const diagLat = makeSyntheticLattice({ columns: 9, rows: 9, lat0: -44.7, lon0: 169.1, climbMps: 2.2, ceilingM: 2150, windU: 0, windV: 0 });
    diagLat.groundM.fill(400); diagLat.crestM.fill(400);
    const oMid = 4 * 9 + 4; // north-up synthetic grid: dr = +1 is North, dc = +1 is East -> NE is octant k = 1 (dc=+1, dr=+1), SW is k = 5
    diagLat.groundM[oMid] = 1100; diagLat.crestM[oMid] = 2050;
    for (const [dc, dr] of [[-1, -1], [-1, 0], [0, -1], [-1, 1], [1, -1]] as const) diagLat.crestM[(4 + dr) * 9 + (4 + dc)] = 2200;
    const neFlank = resolveOriginAir(diagLat, sport, oMid, diagLat.lats[oMid]!, diagLat.lons[oMid]!, 1100, { fx: 4, fy: 4 });
    expect(neFlank.flank).toBe(true);
    expect(neFlank.safeExitMask & (1 << oct8(1, 1))).not.toBe(0); // NE valley open
    expect(neFlank.safeExitMask & (1 << oct8(-1, -1))).toBe(0); // SW massif blocked
    expect((neFlank.safeExitMask & ((neFlank.safeExitMask << 4) | (neFlank.safeExitMask >>> 4)))).toBe(0);

    // !covered[nb] domain-rim neighbor with crestM = 0 is ignored (neither triggers bogus flank nor skews repulsion vector)
    const rimLat = makeSyntheticLattice({ columns: 9, rows: 9, lat0: -44.7, lon0: 169.1, climbMps: 2.2, ceilingM: 2150 });
    rimLat.covered.fill(1); rimLat.land.fill(1); rimLat.groundM.fill(1600); rimLat.crestM.fill(1800);
    for (let r = 0; r < 9; r++) { rimLat.covered[r * 9 + 3] = 0; rimLat.crestM[r * 9 + 3] = 0; rimLat.groundM[r * 9 + 3] = 0; }
    rimLat.groundM[oMid] = 1100; rimLat.crestM[oMid] = 2100;
    const rimNoFlank = resolveOriginAir(rimLat, sport, oMid, rimLat.lats[oMid]!, rimLat.lons[oMid]!, 1100, { fx: 4, fy: 4 });
    expect(rimNoFlank.flank).toBe(false);
    expect(rimNoFlank.safeExitMask).toBe(0);
    expect(rimNoFlank.effCrest).toBe(2100);
    // When East covered neighbor (c=5, r=4) is a 500 m valley, uncovered West (c=3, crestM=0) must NOT pull repulsion west
    rimLat.crestM[4 * 9 + 5] = 500;
    const rimEastFlank = resolveOriginAir(rimLat, sport, oMid, rimLat.lats[oMid]!, rimLat.lons[oMid]!, 1100, { fx: 4, fy: 4 });
    expect(rimEastFlank.flank).toBe(true);
    expect(rimEastFlank.safeExitMask).toBe(1 << 0);
    // Upslope launch contour on the mountain half of a one-sided canyon cell (dfx = -0.38 toward back-wall) still opens the East valley!
    const canyonLat = makeSyntheticLattice({ columns: 9, rows: 9, lat0: -44.7, lon0: 169.1, climbMps: 2.2, ceilingM: 2150 });
    canyonLat.covered.fill(1); canyonLat.land.fill(1); canyonLat.groundM.fill(1500); canyonLat.crestM.fill(2200);
    canyonLat.groundM[oMid] = 1070; canyonLat.crestM[oMid] = 2088;
    canyonLat.crestM[4 * 9 + 5] = 1050; // Sole lo exit due East (k = 0)
    canyonLat.crestM[4 * 9 + 3] = 1350; // Non-lo bench due West (< cC, > lGnd + 150)
    const upslopeCanyon = resolveOriginAir(canyonLat, sport, oMid, canyonLat.lats[oMid]!, canyonLat.lons[oMid]!, 1070, { fx: 3.62, fy: 4.35 });
    expect(upslopeCanyon.flank).toBe(true);
    expect(upslopeCanyon.safeExitMask).toBe(1 << 0);
    expect(upslopeCanyon.effCrest).toBe(1070);

    // Narrow 1-cell N-S ridge (c=4 at 2000 m) between West valley (400 m) and East valley (400 m): sub-cell tap opens ONLY tapped side!
    const spineLat = makeSyntheticLattice({ columns: 9, rows: 9, lat0: -44.7, lon0: 169.1, climbMps: 2.2, ceilingM: 1950 });
    spineLat.covered.fill(1); spineLat.land.fill(1); spineLat.groundM.fill(400); spineLat.crestM.fill(400);
    for (let r = 0; r < 9; r++) { spineLat.groundM[r * 9 + 4] = 1050; spineLat.crestM[r * 9 + 4] = 2000; }
    const eastTap = resolveOriginAir(spineLat, sport, oMid, spineLat.lats[oMid]!, spineLat.lons[oMid]!, 1050, { fx: 4.25, fy: 4 });
    const westTap = resolveOriginAir(spineLat, sport, oMid, spineLat.lats[oMid]!, spineLat.lons[oMid]!, 1050, { fx: 3.75, fy: 4 });
    const centerPeak = resolveOriginAir(spineLat, sport, oMid, spineLat.lats[oMid]!, spineLat.lons[oMid]!, 1050, { fx: 4, fy: 4 });
    expect(eastTap.safeExitMask & (1 << 0)).not.toBe(0);
    expect(eastTap.safeExitMask & (1 << 4)).toBe(0);
    expect(westTap.safeExitMask & (1 << 4)).not.toBe(0);
    expect(westTap.safeExitMask & (1 << 0)).toBe(0);
    for (const m of [eastTap.safeExitMask, westTap.safeExitMask, centerPeak.safeExitMask]) {
      expect(m).not.toBe(0);
      expect(m & ((m << 4) | (m >>> 4))).toBe(0);
    }

    // 5. Queenstown - Crown Terrace (lGnd = 600 m on 1600 m flank overlooking 310 m basin under 884 m buffered NZQN CTA = 284 m AGL < 350 m) stays 'hazard'!
    const crownLat: XcLattice = {
      ...diagLat,
      airspace: boxAir([limitBox(diagLat.lats[oMid]! - 0.035, diagLat.lats[oMid]! + 0.035, diagLat.lons[oMid]! - 0.035, diagLat.lons[oMid]! + 0.035, '914 m MSL')])
    };
    crownLat.groundM.fill(310); crownLat.crestM.fill(310);
    crownLat.groundM[oMid] = 600; crownLat.crestM[oMid] = 1600;
    const crownAir = resolveOriginAir(crownLat, sport, oMid, crownLat.lats[oMid]!, crownLat.lons[oMid]!, 600, { fx: 4.3, fy: 4 });
    expect(crownAir.flank).toBe(false);
    for (const p of ['pg-club', 'pg-sport', 'pg-comp', 'hang-glider'] as const) {
      const crownEst = suggestXcRoutes(crownLat, { lat: crownLat.lats[oMid]!, lon: crownLat.lons[oMid]!, name: 'Crown Terrace', groundM: 600 }, { polar: p });
      expect(crownEst.routes).toHaveLength(0);
      expect(crownEst.summary.unflyableReason).toBe('hazard');
    }
  });

  it('flags domainClipped on un-cropped regional borders and !covered edges while keeping interior, cropped windows, covered coastlines, and GFS sub-cells false', () => {
    // 1. Regional non-wrapping lattice (Mt Hutt E-W corridor near eastern wrf-nz-alps-1p5km border, windowClipped.east = false)
    const base = makeSyntheticLattice({ columns: 18, rows: 9, lat0: -43.5, lon0: 171.3, windU: 7.5, windV: 0, climbMps: 2.3, ceilingM: 2800 });
    base.covered.fill(1); base.land.fill(1); base.groundM.fill(500); base.crestM.fill(650);
    for (let c = 0; c < 18; c++) for (const r of [0, 1, 7, 8]) base.crestM[r * 18 + c] = 3200;
    const mtHuttCell = 4 * 18 + 8; // E-W corridor flying east into col 16..17 border
    const mtHuttOrigin = { lat: base.lats[mtHuttCell]!, lon: base.lons[mtHuttCell]!, name: 'Mt Hutt', groundM: 1200 };

    const uncroppedEast: XcLattice = { ...base, windowClipped: { top: true, bottom: true, west: true, east: false } };
    const eastEdgeEst = suggestXcRoutes(uncroppedEast, mtHuttOrigin, { mode: 'open', polar: 'pg-sport' });
    expect(eastEdgeEst.routes.length).toBeGreaterThan(0);
    expect(eastEdgeEst.routes[0]!.domainClipped).toBe(true);

    // Same geometry when the window WAS cropped inside a larger domain (e.g. windowed GFS/ICON where east=true) -> domainClipped: false!
    const croppedAll: XcLattice = { ...base, windowClipped: { top: true, bottom: true, west: true, east: true } };
    const croppedEst = suggestXcRoutes(croppedAll, mtHuttOrigin, { mode: 'open', polar: 'pg-sport' });
    expect(croppedEst.routes.length).toBeGreaterThan(0);
    expect(croppedEst.routes[0]!.domainClipped).toBe(false);

    // Interior flight away from un-cropped borders -> domainClipped: false
    const calmInterior: XcLattice = {
      ...makeSyntheticLattice({ columns: 24, rows: 24, lat0: -43.5, lon0: 171.0, windU: 0, windV: 0, climbMps: 1.5, ceilingM: 2400 }),
      windowClipped: { top: false, bottom: false, west: false, east: false }
    };
    calmInterior.covered.fill(1); calmInterior.land.fill(1); calmInterior.groundM.fill(500); calmInterior.crestM.fill(600);
    // Surround outer ring (<=3 or >=20) with high mountains / zero lift so tasks stay strictly in the interior [5..18]
    for (let r = 0; r < 24; r++) for (let c = 0; c < 24; c++) {
      if (c <= 3 || c >= 20 || r <= 3 || r >= 20) calmInterior.crestM[r * 24 + c] = 3200;
      if (c >= 16) calmInterior.land[r * 24 + c] = 0; // covered sea coastline (covered=1, land=0) at c=16..23!
    }
    const coastTurnOrigin = { lat: calmInterior.lats[12 * 24 + 12]!, lon: calmInterior.lons[12 * 24 + 12]!, groundM: 500 };
    const coastEst = suggestXcRoutes(calmInterior, coastTurnOrigin, { polar: 'pg-sport' });
    expect(coastEst.routes.length).toBeGreaterThan(0);
    expect(coastEst.routes.every(r => r.domainClipped === false)).toBe(true); // covered sea coastline is NOT a model edge!

    // Uncovered neighbor (!covered[nb]) inside a cropped window DOES trigger domainClipped: true
    const uncovInside: XcLattice = { ...croppedAll, covered: croppedAll.covered.slice() };
    for (let r = 0; r < 9; r++) uncovInside.covered[r * 18 + 17] = 0;
    const uncovEst = suggestXcRoutes(uncovInside, mtHuttOrigin, { mode: 'open', polar: 'pg-sport' });
    expect(uncovEst.routes.length).toBeGreaterThan(0);
    expect(uncovEst.routes[0]!.domainClipped).toBe(true);

    // Coarse 22 km wrapped global GFS/ICON lattice with fractional sub-cell vertices -> domainClipped: false
    const gfsCoarse: XcLattice = {
      ...makeSyntheticLattice({ columns: 36, rows: 16, lat0: -44.5, lon0: 170.0, wrapLongitude: true, windU: 1.0, windV: 0, climbMps: 2.1, ceilingM: 2800 }),
      dxM: 22_000, dyM: 24_000, windowClipped: { top: true, bottom: true, west: true, east: true }
    };
    gfsCoarse.covered.fill(1); gfsCoarse.land.fill(1); gfsCoarse.groundM.fill(500); gfsCoarse.crestM.fill(650);
    const gfsCell = 8 * 36 + 18;
    const gfsSolved = solveXcOpenGrid(gfsCoarse, XC_POLAR_PRESETS['pg-sport']);
    const gfsOrigTp = { lat: gfsCoarse.lats[gfsCell]!, lon: lonNear(gfsCoarse.lons[gfsCell]!, 0), groundM: 500 };
    const gfsGraph = buildCandidateGraph(gfsCoarse, gfsSolved, gfsOrigTp, locateLatticePoint(gfsCoarse, gfsOrigTp.lat, gfsOrigTp.lon), [0, 1, 2, 3], XC_POLAR_PRESETS['pg-sport']);
    expect(gfsGraph.vertices.some(v => v.fx !== Math.round(v.fx) || v.fy !== Math.round(v.fy))).toBe(true);
    expect(gfsGraph.vertices.every(v => v.clipped === false)).toBe(true);
  });

  it('maps node-aligned (N-1)*k+1 regional and wrapped GFS N*k fine grids to disjoint Voronoi bounds at -45S without 7-19 km shift', async () => {
    const f1: XcFrameMeta[] = [{ id: 'v0', validTime: '2026-12-30T01:00:00.000Z', validMs: Date.UTC(2026, 11, 30, 1) }];
    const baseFields = [
      { layer: 'overview-terrain-m', ...OVERVIEW_TERRAIN_ENCODING },
      { layer: 'thermal-velocity', ...FIELD_ENCODINGS['thermal-velocity']! },
      { layer: 'surface-lcl-msl', ...FIELD_ENCODINGS['surface-lcl-msl']! },
      { layer: 'star-rating', ...FIELD_ENCODINGS['star-rating']! },
      { layer: 'precip-rate', ...FIELD_ENCODINGS['precip-rate']! },
      { layer: 'wind-gust-10m', ...FIELD_ENCODINGS['wind-gust-10m']! },
      { layer: 'cape-jkg', ...FIELD_ENCODINGS['cape-jkg']! }
    ];
    const runHotspot = async (natG: RegularLatLonGrid, fineG: RegularLatLonGrid, hotLx: number, hotLy: number, win?: { lat: number; lon: number; radiusM: number }) => {
      const liftCols = liftOverviewLayout(fineG, 2).columns, fldCols = fieldLayout(natG, 1).columns;
      const provider: MapDataChunkProvider = {
        async readFrame(frameId) {
          return {
            version: 6, frame: frameId, levels: 1, tileSize: 64, fineTileSize: 64 as const, wind: [], fine: [],
            overview: [{ stride: 1, shards: [] }], lift: [{ stride: 2, shards: [] }],
            fields: baseFields.map(f => ({ layer: f.layer, scale: f.scale, offset: f.offset, levels: [{ stride: 1 }], shards: [] }))
          };
        },
        async readSpans(_fr, kind, _s, size, spans) {
          const map = new Map<number, Uint8Array>();
          for (const sp of spans) for (let id = sp.start; id < sp.start + sp.count; id++) {
            if (kind === 'lift-2') {
              const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
              const tx = (id % liftCols) * LIFT_OVERVIEW_TILE_SIZE, ty = Math.floor(id / liftCols) * LIFT_OVERVIEW_TILE_SIZE;
              for (let i = 0; i < LIFT_OVERVIEW_TILE_SIZE ** 2; i++) {
                const lx = tx + (i % LIFT_OVERVIEW_TILE_SIZE), ly = ty + Math.floor(i / LIFT_OVERVIEW_TILE_SIZE);
                const hot = lx === hotLx && ly === hotLy;
                // Only the single lift-2 texel (hotLx, hotLy) has STATUS_VALID lift (and 2400 m ground spire); all others are STATUS_NO_LIFT at 500 m.
                // Under disjoint Voronoi bounds, EXACTLY ONE XC cell can observe this texel!
                dv.setUint16(i * 6, encodeLift(hot ? 2800 : 500), true);
                dv.setUint16(i * 6 + 2, encodeLift(hot ? 400 : 0), true);
                dv.setUint8(i * 6 + 4, hot ? STATUS_VALID : STATUS_NO_LIFT);
              }
              map.set(id, toBytePlanes(raw, 6));
            } else if (kind === 'overview-1') {
              map.set(id, encodeOverviewMode(new Float32Array(WIND_OVERVIEW_CELLS).fill(2), new Float32Array(WIND_OVERVIEW_CELLS), new Uint8Array(WIND_OVERVIEW_CELLS).fill(STATUS_VALID)));
            } else {
              const fd = baseFields.find(f => `field-${f.layer}` === kind)!;
              const raw = new Uint8Array(size), dv = new DataView(raw.buffer);
              const tx = (id % fldCols) * FIELD_TILE_SIZE;
              for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
                const _x = tx + (i % FIELD_TILE_SIZE);
                let val = 0, fl = STATUS_VALID;
                if (fd.layer === 'overview-terrain-m') val = 500;
                else if (fd.layer === 'thermal-velocity') val = 2.4;
                else if (fd.layer === 'surface-lcl-msl') { val = 2900; fl = STATUS_VALID | CLOUD_LAND | (CLOUD_CUMULUS << CLOUD_TIER_SHIFT); }
                else if (fd.layer === 'star-rating') val = 4.0;
                else if (fd.layer === 'wind-gust-10m') val = 4.0;
                else if (fd.layer === 'cape-jkg') val = 50;
                dv.setUint16(i * 3, Math.round(val * fd.scale) + fd.offset, true);
                dv.setUint8(i * 3 + 2, fl);
              }
              map.set(id, toBytePlanes(raw, 3));
            }
          }
          return map;
        }
      };
      return buildMapDataXcLattice({ model: 'voronoi', buildId: 'v', localSolarDate: '2026-12-30', nativeGrid: natG, fineGrid: fineG, frames: f1, provider, ...(win ? { window: win } : {}) });
    };

    // 1. Regional (N-1)*2+1 grid at -45S (xcS = 2 -> 2x2 lift-2 texels/cell -> span = 2, and 25% of 4 = 1 texel -> climbMps > 0 on the unique owning cell!)
    //    Use width=201 so legacy `201/101 = 1.99` drift would shift x=95 by 1 full texel into the wrong cell if not node-aligned!
    const regNat: RegularLatLonGrid = { kind: 'regular-latlon', width: 101, height: 81, lat0: -43.0, lon0: 168.0, dx: 0.038, dy: -0.027, wrapLongitude: false, earthRadiusM: 6_371_229 };
    const regFine: RegularLatLonGrid = { ...regNat, width: (regNat.width - 1) * 2 + 1, height: (regNat.height - 1) * 2 + 1, dx: 0.019, dy: -0.0135 };
    const hotPt = prepareGridGeometry(fineGFrom(regFine)).gridToGeographic(95 * 2 + 0.5, 65 * 2 + 0.5)!;
    function fineGFrom(g: RegularLatLonGrid) { return g; }
    const regFull = await runHotspot(regNat, regFine, 95, 65);
    const regHits = Array.from(regFull.climbMps).reduce<number[]>((acc, v, i) => (v > 0 && acc.push(i), acc), []);
    expect(regHits).toHaveLength(1); // Strictly disjoint: texel (95, 65) belongs to 1 and only 1 XC cell!
    expect(regHits[0]).toBe(locateLatticePoint(regFull, hotPt.lat, hotPt.lon).cell); // Zero shift at -45S!
    const regWin = await runHotspot(regNat, regFine, 95, 65, { lat: hotPt.lat, lon: hotPt.lon, radiusM: 35_000 });
    const regWinHits = Array.from(regWin.climbMps).reduce<number[]>((acc, v, i) => (v > 0 && acc.push(i), acc), []);
    expect(regWinHits).toHaveLength(1);
    expect(regWinHits[0]).toBe(locateLatticePoint(regWin, hotPt.lat, hotPt.lon).cell);

    // 2. Wrapped global GFS grid: width = N * 2 (wrapped X), height = (M - 1) * 2 + 1 (clamped Y) at -45S, whole-domain AND regional window!
    //    `xcS = 1` (`0.25 deg` ~ 27 km > 6 km targetStepM -> 1x1 native cell = 1x1 lift-2 texel!), where legacy `ky = 145/73 = 1.9863` shifted -45S by 1 texel!
    const gfsNat: RegularLatLonGrid = { kind: 'regular-latlon', width: 144, height: 73, lat0: 90, lon0: -180, dx: 2.5, dy: -2.5, wrapLongitude: true, earthRadiusM: 6_371_229 };
    const gfsFine: RegularLatLonGrid = { ...gfsNat, width: gfsNat.width * 2, height: (gfsNat.height - 1) * 2 + 1, dx: 1.25, dy: -1.25 };
    // -45S is native row ny = 54 (90 - 54 * 2.5 = -45), lon +170E is native col nx = 140 (-180 + 140 * 2.5 = +170)
    const gfsPt = { lat: -45, lon: 170 };
    const gfsFull = await runHotspot(gfsNat, gfsFine, 140, 54);
    const gfsHits = Array.from(gfsFull.climbMps).reduce<number[]>((acc, v, i) => (v > 0 && acc.push(i), acc), []);
    expect(gfsHits).toHaveLength(1);
    expect(gfsHits[0]).toBe(locateLatticePoint(gfsFull, gfsPt.lat, gfsPt.lon).cell);
    // Regional crop window clears `wrapLongitude = false` on the cropped lattice while `natWrap` stays `true` -> exact same disjoint bounds!
    const gfsWin = await runHotspot(gfsNat, gfsFine, 140, 54, { lat: -45, lon: 170, radiusM: 600_000 });
    expect(gfsWin.wrapLongitude).toBe(false);
    const gfsWinHits = Array.from(gfsWin.climbMps).reduce<number[]>((acc, v, i) => (v > 0 && acc.push(i), acc), []);
    expect(gfsWinHits).toHaveLength(1);
    expect(gfsWinHits[0]).toBe(locateLatticePoint(gfsWin, gfsPt.lat, gfsPt.lon).cell);
  });

  it('flies in-between headings along an 18 km walled valley at 22.5 and 337.5 deg', () => {
    const cols = 64, rows = 64, cells = cols * rows, stepM = 6000;
    const lat0 = 45.8, lon0 = 6.2;
    const dLat = stepM / 111_195, dLon = stepM / (111_195 * Math.cos(lat0 * Math.PI / 180));
    const c0 = 32, r0 = 8, startCell = r0 * cols + c0;
    const solveValley = (bearing: number) => {
      const rad = bearing * Math.PI / 180, ux = Math.sin(rad), uy = Math.cos(rad);
      const frames: XcFrameMeta[] = Array.from({ length: 8 }, (_, i) => {
        const validMs = Date.UTC(2026, 6, 15, 10 + i, 0, 0);
        return { id: `f0${10 + i}`, validTime: new Date(validMs).toISOString(), validMs };
      });
      const lats = new Float64Array(cells), lons = new Float64Array(cells);
      const groundM = new Float32Array(cells).fill(600), crestM = new Float32Array(cells).fill(750);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          lats[i] = lat0 + (r - rows / 2) * dLat;
          lons[i] = lon0 + (c - cols / 2) * dLon;
          const eastM = (c - c0) * stepM, northM = (r - r0) * stepM;
          if (Math.abs(eastM * uy - northM * ux) > 9000) crestM[i] = 3500;
        }
      }
      const F = frames.length;
      const lattice: XcLattice = {
        model: 'icon-eu', buildId: 'valley-test', localSolarDate: '2026-07-15',
        columns: cols, rows, dxM: stepM, dyM: stepM,
        rowInvDx: computeRowInvDx(cols, rows, lats, lons, stepM),
        wrapLongitude: false, frames, lats, lons, groundM, crestM,
        covered: new Uint8Array(cells).fill(1), land: new Uint8Array(cells).fill(1),
        ceilingM: new Float32Array(F * cells).fill(2800),
        climbMps: new Float32Array(F * cells).fill(2.0),
        windU: new Float32Array(F * cells), windV: new Float32Array(F * cells),
        hazard: new Uint8Array(F * cells), unavailable: new Uint8Array(F * cells),
        daylight: new Uint8Array(F * cells).fill(1)
      };
      return solveXcOpenGrid(lattice).dayPeakOpenM[startCell]!;
    };

    const open0 = solveValley(0);
    const open225 = solveValley(22.5);
    const open3375 = solveValley(337.5);
    expect(open0).toBeGreaterThan(150_000);
    expect(open225).toBeGreaterThanOrEqual(open0 * 0.9);
    expect(open3375).toBeGreaterThanOrEqual(open0 * 0.9);
  });
});
