/**
 * Space-time `XcLattice` construction from `map-data` pyramids and shared single-cell meteorological evaluation.
 * Whole-domain reach and regional suggestions share a reducer. The archived copy stores inputs to it.
 */
import {
  distanceM, gridSpacingM, lonNear, METRES_PER_DEGREE, prepareGridGeometry, type Grid
} from '@av/contracts/geometry';
import {
  CLOUD_SUPPORT_MASK, STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID,
  SUPPORT_CLOUD_CAPPED, SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED
} from '@av/contracts/layers';
import type { ManifestV5 } from '@av/contracts/publication';
import { InvalidRouteWeather, ROUTE_STEP_M, routeGrid } from '@av/contracts/route-weather';
import { cappedPeakNetClimbMps, cloudBaseM, pilotCeiling } from '@av/contracts/units';
import {
  CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_LAND_MIN_M, CLOUD_SPREADS,
  CLOUD_TIER_MASK, CLOUD_TIER_SHIFT,
  decodeLift, decodeTileMask, FIELD_ENCODINGS, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE,
  fieldKind, fieldLayout, fieldLevelOffsets, fromBytePlanes, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE,
  liftOverviewLayout, OVERVIEW_TERRAIN_CREST_SHIFT, OVERVIEW_TERRAIN_CREST_STEP_M, OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD,
  overviewChunkId, overviewStatus, overviewU, overviewV,
  planarChunks, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT, STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT,
  validateOverviewMode, WIND_INDEX_ENTRIES, WIND_LIFT_MODE, WIND_OVERVIEW_TILE_SIZE, WIND_SPAN_MAX_TILES,
  windOverviewLayout, type TileMask, type WindFrame
} from '@av/contracts/wind-data';
import {
  decodeStarReason, STAR_CHECK_HAZARD_INPUT_MISSING, STAR_CHECK_LOW_CLOUD,
  STAR_CHECK_WIND_PROFILE_MISSING, STAR_FLAG_STORM, STAR_RATING_PARAMETERS
} from '@av/soaring';
import { createGridDaylightTester, DEFAULT_HORIZON_DEG, solarPosition } from '@av/solar';
import type { XcAirspaceIndex } from './airspace.ts';
import {
  EMPTY_SAMPLE, routeInputs, routeTerrain, writeHazards, writeNativeScalar, writePooledScalars, writeRouteCell, ROUTE_FIELDS,
  type FootprintSample, type Lift, type PooledScalar, type RouteField, type RouteScalar, type Wind
} from './route-inputs.ts';
import type { XcFrameMeta } from './solar-day.ts';

/** Matches `polar.minClearanceM` so only cumulus bases below minimum crest clearance trigger hard ridge-shrouding hazards. */
const LOW_CLOUD_CLEARANCE_M = 350;
/** Severe route-blocking thresholds painted as `XC_FRAME_HAZARD` (aligned with Stars v19 `extremeAloftKmh`). */
const SEVERE_RAIN_MM_H = 4;
const SEVERE_WIND_KMH = STAR_RATING_PARAMETERS.extremeAloftKmh;
/** Bit 0: heavy rain (>= 4 mm/h) or extreme gusts/BL wind (>= 60 km/h), shown near flyable XC corridors. */
export const XC_SEVERE_ROUTE = 1;
/** Bit 1: active storm (`precip.storm >= 1`), shown anywhere in daylight. */
export const XC_SEVERE_STORM = 2;
/** `WIND_HEIGHTS[3] = 500 m AGL` (`mode 4` in `overview-{stride}`): mid-BL & valley-glide transport wind. */
const WIND_500M_AGL_MODE = 4;
const RAD = Math.PI / 180;

export interface GridMetricBasis {
  readonly dFxEast: Float32Array;
  readonly dFyEast: Float32Array;
  readonly dFxNorth: Float32Array;
  readonly dFyNorth: Float32Array;
}

export interface XcLattice {
  readonly model: string;
  readonly buildId: string;
  readonly localSolarDate: string;
  readonly columns: number;
  readonly rows: number;
  readonly dxM: number;
  readonly dyM: number;
  /** Signed inverse east-west cell spacing (`eastSign / rowDxM[r]`) per row `0..rows - 1`. */
  readonly rowInvDx: Float32Array;
  readonly wrapLongitude: boolean;
  readonly frames: readonly XcFrameMeta[];
  readonly lats: Float64Array;
  readonly lons: Float64Array;
  readonly groundM: Float32Array;
  readonly crestM: Float32Array;
  readonly covered: Uint8Array;
  readonly land: Uint8Array;
  readonly ceilingM: Float32Array;
  readonly climbMps: Float32Array;
  readonly windU: Float32Array;
  readonly windV: Float32Array;
  readonly hazard: Uint8Array;
  /** `1` where `hazard` comes solely from non-extreme model wind/gust thresholds (no storm, heavy rain, or low-cloud shrouding). */
  readonly windOnlyHazard?: Uint8Array;
  /** Bitmask (`XC_SEVERE_ROUTE | XC_SEVERE_STORM`) for daylight cells with genuinely severe weather; omits low-cloud shrouding and non-extreme wind. */
  readonly severeHazard?: Uint8Array;
  /** `1` where `severeHazard` is `0` and any severe-hazard input (`precip`, `gust`, `wind`, `cape`, or `star` hazard input) is missing/unavailable. */
  readonly severeUnavailable?: Uint8Array;
  /** `1` where critical meteorological or hazard inputs are missing or `STATUS_UNAVAILABLE`. */
  readonly unavailable: Uint8Array;
  readonly daylight: Uint8Array;
  /** Optional OpenAIP controlled/no-go airspace index enforcing airport CTR avoidance and CTA/TMA ceiling caps. */
  readonly airspace?: XcAirspaceIndex;
  /** Exact projection from geographic `(lat, lon)` to fractional lattice coordinates `(fx, fy)`. */
  readonly projectToLattice?: (lat: number, lon: number) => { readonly fx: number; readonly fy: number } | null;
  /** Optional `2x2` Jacobian inverse mapping geographic `(eastM, northM)` displacements into `(dfx, dfy)`. */
  readonly metricBasis?: GridMetricBasis;
}

export interface LatticeLocation {
  readonly cell: number;
  readonly fx: number;
  readonly fy: number;
  readonly clipped: boolean;
}

/** Signed per-row `eastSign / dxM(r)` accounting for latitude convergence on geographic and projected grids. */
export function computeRowInvDx(columns: number, rows: number, lats: Float64Array, lons: Float64Array, fallbackDxM: number): Float32Array {
  const out = new Float32Array(rows);
  const eastSign = columns > 1 && lonNear(lons[1]!, lons[0]!) < lons[0]! ? -1 : 1;
  for (let r = 0; r < rows; r++) {
    const base = r * columns;
    let rowDx = fallbackDxM;
    if (columns > 1) {
      const spanCols = Math.min(columns - 1, 8);
      const c0 = Math.max(0, (columns >> 1) - (spanCols >> 1)), c1 = Math.min(columns - 1, c0 + spanCols);
      if (c1 > c0) {
        const d = distanceM({ lat: lats[base + c0]!, lon: lons[base + c0]! }, { lat: lats[base + c1]!, lon: lons[base + c1]! }) / (c1 - c0);
        if (d > 50) rowDx = d;
      } else {
        rowDx = Math.max(50, Math.abs(lonNear(lons[base + 1]!, lons[base]!) - lons[base]!) * METRES_PER_DEGREE * Math.max(0.08, Math.cos(lats[base]! * RAD)));
      }
    }
    out[r] = eastSign / Math.max(50, rowDx);
  }
  return out;
}

const basisCache = new WeakMap<XcLattice, GridMetricBasis>();

/** Per-cell `2x2` Jacobian inverse mapping geographic `(dEastM, dNorthM)` into lattice `(dfx, dfy)`, cached per lattice. */
export function getLatticeMetricBasis(lattice: XcLattice): GridMetricBasis {
  if (lattice.metricBasis) return lattice.metricBasis;
  const cached = basisCache.get(lattice);
  if (cached) return cached;
  const { columns: C, rows: R, lats, lons, wrapLongitude, dyM, rowInvDx, projectToLattice } = lattice;
  const cells = C * R;
  const dFxEast = new Float32Array(cells), dFyEast = new Float32Array(cells);
  const dFxNorth = new Float32Array(cells), dFyNorth = new Float32Array(cells);
  const northSign = R > 1 && lats[C]! < lats[0]! ? -1 : 1;
  const fallbackNorth = northSign / Math.max(50, dyM);
  const probeStepM = 1000, dLatProbe = probeStepM / METRES_PER_DEGREE;

  for (let r = 0; r < R; r++) {
    const rPrev = Math.max(0, r - 1), rNext = Math.min(R - 1, r + 1), dr = Math.max(1, rNext - rPrev);
    for (let c = 0; c < C; c++) {
      const idx = r * C + c, lat0 = lats[idx]!, lon0 = lons[idx]!, cosLat = Math.max(0.05, Math.cos(lat0 * RAD));
      if (projectToLattice && Math.abs(lat0) < 89.5) {
        const dLon = probeStepM / (METRES_PER_DEGREE * cosLat);
        const pE = projectToLattice(lat0, lon0 + dLon), pW = projectToLattice(lat0, lon0 - dLon);
        const pN = projectToLattice(lat0 + dLatProbe, lon0), pS = projectToLattice(lat0 - dLatProbe, lon0);
        if (pE && pW && pN && pS && Number.isFinite(pE.fx + pW.fx + pN.fx + pS.fx + pE.fy + pW.fy + pN.fy + pS.fy)) {
          const wrapD = (v: number) => wrapLongitude ? (v > C * 0.5 ? v - C : v < -C * 0.5 ? v + C : v) : v;
          const s = 0.5 / probeStepM;
          dFxEast[idx] = wrapD(pE.fx - pW.fx) * s; dFyEast[idx] = (pE.fy - pW.fy) * s;
          dFxNorth[idx] = wrapD(pN.fx - pS.fx) * s; dFyNorth[idx] = (pN.fy - pS.fy) * s;
          continue;
        }
      }
      const cPrev = wrapLongitude && C > 2 ? (c - 1 + C) % C : Math.max(0, c - 1);
      const cNext = wrapLongitude && C > 2 ? (c + 1) % C : Math.min(C - 1, c + 1);
      const dc = wrapLongitude && C > 2 ? 2 : Math.max(1, cNext - cPrev);
      const ec = C > 1 ? ((lonNear(lons[r * C + cNext]!, lon0) - lonNear(lons[r * C + cPrev]!, lon0)) / dc) * METRES_PER_DEGREE * cosLat : 1 / rowInvDx[r]!;
      const nc = C > 1 ? ((lats[r * C + cNext]! - lats[r * C + cPrev]!) / dc) * METRES_PER_DEGREE : 0;
      const er = R > 1 ? ((lonNear(lons[rNext * C + c]!, lon0) - lonNear(lons[rPrev * C + c]!, lon0)) / dr) * METRES_PER_DEGREE * cosLat : 0;
      const nr = R > 1 ? ((lats[rNext * C + c]! - lats[rPrev * C + c]!) / dr) * METRES_PER_DEGREE : 1 / fallbackNorth;
      const det = ec * nr - er * nc;
      if (Math.abs(det) > 2500) {
        dFxEast[idx] = nr / det; dFyEast[idx] = -nc / det; dFxNorth[idx] = -er / det; dFyNorth[idx] = ec / det;
      } else {
        dFxEast[idx] = rowInvDx[r]!; dFyNorth[idx] = fallbackNorth;
      }
    }
  }
  const basis = { dFxEast, dFyEast, dFxNorth, dFyNorth };
  basisCache.set(lattice, basis);
  return basis;
}

interface XcCellHourInput {
  readonly day: boolean;
  readonly msl: number | null;
  readonly mslSt: number;
  readonly agl: number | null;
  readonly wVal: number | null;
  readonly wSt: number;
  readonly wSup: number;
  readonly lcl: number | null;
  readonly lclSt: number;
  readonly gust: number | null;
  readonly gustSt: number;
  readonly prec: number | null;
  readonly precSt: number;
  readonly starSt: number;
  readonly starHaz?: number;
  readonly starMiss?: boolean;
  readonly reason: number | null;
  readonly storm: number | null;
  readonly stormSt: number;
  readonly capeMiss?: boolean;
  readonly windOk: boolean;
  readonly gRef: number;
  readonly gustCap?: number;
}

const isKnown = (st: number): boolean => st === STATUS_VALID || st === STATUS_NO_LIFT;

/** Shared meteorological evaluation for one `(frame, cell)`, treating any missing or unavailable required input as `unavailable`. */
function evaluateXcCellHour(inp: XcCellHourInput) {
  const dec = inp.reason !== null && Number.isFinite(inp.reason) ? decodeStarReason(Math.round(inp.reason)) : null;
  const miss = !inp.windOk || !isKnown(inp.mslSt) || !isKnown(inp.wSt) || !isKnown(inp.lclSt)
    || !isKnown(inp.starSt) || !isKnown(inp.gustSt) || !isKnown(inp.precSt)
    || Boolean(inp.capeMiss) || Boolean(inp.starMiss)
    || (dec !== null && (dec.checks & (STAR_CHECK_HAZARD_INPUT_MISSING | STAR_CHECK_WIND_PROFILE_MISSING)) !== 0);
  const gCap = inp.gustCap ?? STAR_RATING_PARAMETERS.gustHazardKmh;
  const lowCloud = dec !== null && ((dec.checks & STAR_CHECK_LOW_CLOUD) !== 0 || dec.factor === 'low-cloud');
  let hazard = inp.starSt === STATUS_NO_LIFT || (inp.starHaz ?? 0) >= 1
    || (inp.stormSt === STATUS_VALID && inp.storm !== null && inp.storm >= 1)
    || (dec !== null && (dec.flags & STAR_FLAG_STORM) !== 0)
    || (inp.prec !== null && inp.prec >= STAR_RATING_PARAMETERS.rainHazardMmPerHour)
    || (inp.gust !== null && inp.gust * 3.6 >= gCap);
  let ceilingM = NaN, climbMps = 0;

  if (!miss && inp.day && inp.mslSt === STATUS_VALID && inp.msl !== null && inp.agl !== null && inp.agl > 0) {
    const base = cloudBaseM(inp.lclSt === STATUS_VALID ? inp.lcl : null, inp.wSup);
    const ceil = pilotCeiling(inp.msl, base)?.m ?? null;
    if (ceil !== null) {
      ceilingM = ceil;
      const workM = ceil - (Number.isFinite(inp.gRef) ? inp.gRef : inp.msl - inp.agl);
      if (lowCloud && workM < LOW_CLOUD_CLEARANCE_M) hazard = true;
      else if (workM > 200 && inp.wSt === STATUS_VALID && inp.wVal !== null && inp.wVal > 0) {
        const peak = cappedPeakNetClimbMps(inp.wVal, inp.msl, inp.agl, base) ?? 0;
        climbMps = peak * 0.72 * Math.min(1, Math.max(0, (workM - 200) / 550)) * ((inp.wSup & SUPPORT_OVERDEVELOPED) !== 0 ? 0.62 : 1);
      }
    }
  }
  return { hazard, unavailable: !hazard && miss, missing: miss, ceilingM, climbMps };
}

/**
 * Locate `(lat, lon)` in `lattice`, returning exact fractional `(fx, fy)` and the physically nearest cell center.
 * Uses `lattice.projectToLattice` on projected NWP grids (`HRDPS`, `RRFS`, `WRF`, `ICON`) and multi-scale spherical search
 * plus `2x2` Jacobian inversion on arbitrary grids.
 */
export function locateLatticePoint(lattice: XcLattice, lat: number, lon: number): LatticeLocation {
  const { columns: C, rows: R, lats, lons, wrapLongitude: wrap, projectToLattice: projFn } = lattice;
  const tgt = { lat, lon };
  const distAt = (i: number) => distanceM(tgt, { lat: lats[i]!, lon: lons[i]! });
  const finish = (cell: number, rx: number, ry: number): LatticeLocation => ({
    cell,
    fx: wrap ? (((rx % C) + C) % C) : Math.max(0, Math.min(C - 1, rx)),
    fy: Math.max(0, Math.min(R - 1, ry)),
    clipped: (!wrap && (rx < -0.5 || rx > C - 0.5)) || ry < -0.5 || ry > R - 0.5
  });

  if (projFn) {
    const p = projFn(lat, lon);
    if (p && Number.isFinite(p.fx) && Number.isFinite(p.fy)) {
      const c0 = wrap ? (((Math.round(p.fx) % C) + C) % C) : Math.max(0, Math.min(C - 1, Math.round(p.fx)));
      const r0 = Math.max(0, Math.min(R - 1, Math.round(p.fy)));
      let best = r0 * C + c0, bestD = distAt(best);
      for (let dr = -1; dr <= 1; dr++) {
        const nr = r0 + dr;
        if (nr < 0 || nr >= R) continue;
        for (let dc = -1; dc <= 1; dc++) {
          let nc = c0 + dc;
          if (wrap) nc = ((nc % C) + C) % C;
          else if (nc < 0 || nc >= C) continue;
          const idx = nr * C + nc, d = distAt(idx);
          if (d < bestD) { bestD = d; best = idx; }
        }
      }
      return finish(best, p.fx, p.fy);
    }
  }

  let bc = C >> 1, br = R >> 1, best = br * C + bc, bestD = distAt(best);
  const sxN = Math.min(C, 9), syN = Math.min(R, 9);
  for (let sy = 0; sy < syN; sy++) {
    const r = Math.min(R - 1, Math.round((sy * (R - 1)) / Math.max(1, syN - 1)));
    for (let sx = 0; sx < sxN; sx++) {
      const c = Math.min(C - 1, Math.round((sx * (C - 1)) / Math.max(1, sxN - 1)));
      const idx = r * C + c, d = distAt(idx);
      if (d < bestD) { bestD = d; best = idx; bc = c; br = r; }
    }
  }
  for (let step = Math.max(1, Math.ceil(Math.max(C, R) / 16)); ; step = Math.max(1, step >> 1)) {
    let moved = true;
    while (moved) {
      moved = false;
      for (let dr = -1; dr <= 1; dr++) {
        const nr = br + dr * step;
        if (nr < 0 || nr >= R) continue;
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          let nc = bc + dc * step;
          if (wrap) nc = ((nc % C) + C) % C;
          else if (nc < 0 || nc >= C) continue;
          const idx = nr * C + nc, d = distAt(idx);
          if (d < bestD - 0.01) { bestD = d; best = idx; bc = nc; br = nr; moved = true; }
        }
      }
    }
    if (step === 1) break;
  }

  const b = getLatticeMetricBasis(lattice), cLat = lats[best]!, cLon = lons[best]!;
  const dN = (lat - cLat) * METRES_PER_DEGREE;
  const dE = (lonNear(lon, cLon) - cLon) * METRES_PER_DEGREE * Math.max(0.05, Math.cos(cLat * RAD));
  return finish(best, bc + dE * b.dFxEast[best]! + dN * b.dFxNorth[best]!, br + dE * b.dFyEast[best]! + dN * b.dFyNorth[best]!);
}

const EDGE_SENSITIVE_HAZARD_FIELDS: ReadonlySet<string> = new Set(['star-rating', 'wind-gust-10m']);

export interface ChunkSpan {
  readonly start: number;
  readonly count: number;
}

export interface MapDataChunkProvider {
  readFrame(frameId: string, signal?: AbortSignal): Promise<WindFrame>;
  readSpans(
    frame: WindFrame,
    kind: string,
    shards: WindFrame['wind'],
    chunkBytes: number,
    spans: readonly ChunkSpan[],
    signal?: AbortSignal
  ): Promise<ReadonlyMap<number, Uint8Array>>;
}

/** Both archived reach and live suggestions use the published build's hazard inputs. */
export function xcHazardInputs({ layers, methods }: ManifestV5['descriptors']) {
  const star = layers['star-rating']?.methodId;
  const gust = star ? methods[star]?.parameters?.gustHazardKmh : undefined;
  return {
    gustHazardKmh: typeof gust === 'number' && Number.isFinite(gust) ? gust : undefined,
    expectCape: Boolean(layers['cape-jkg'])
  };
}

interface BuildMapDataXcLatticeOptions {
  readonly model: string;
  readonly buildId: string;
  readonly localSolarDate: string;
  readonly nativeGrid: Grid;
  readonly fineGrid: Grid;
  readonly frames: readonly XcFrameMeta[];
  readonly provider: MapDataChunkProvider;
  readonly gustHazardKmh?: number;
  readonly expectCape?: boolean;
  readonly targetStepM?: number;
  readonly frameConcurrency?: number;
  readonly fieldConcurrency?: number;
  readonly landMask?: (lat: number, lon: number, nx: number, ny: number) => boolean;
  readonly airspace?: XcAirspaceIndex;
  readonly window?: { readonly lat: number; readonly lon: number; readonly radiusM: number };
  /** Called synchronously after projection, before any weather read, to overlap airspace I/O. */
  readonly onWindow?: (grid: Pick<XcLattice, 'lats' | 'lons'>) => void;
  readonly capture?: ReturnType<typeof captureRouteFrames>;
  /** Read each selected frame once in order. XC columns may wrap at the antimeridian. */
  readonly readRouteWindow?: (xs: Int32Array, ys: Int32Array) => Promise<((frame: number) => Promise<Uint8Array>) | undefined>;
  readonly onAllocateBytes?: (bytes: number) => (() => void) | void;
  readonly signal?: AbortSignal;
}

function chooseStride(strides: readonly number[], baseStepM: number, targetStepM: number): number {
  let best = strides[0]!, bestErr = Infinity;
  for (const s of strides) {
    const err = Math.abs(Math.log((baseStepM * s) / targetStepM));
    if (err < bestErr) { bestErr = err; best = s; }
  }
  return best;
}

function groupChunkSpans(wantedIds: Iterable<number>, maxSpanTiles = WIND_SPAN_MAX_TILES, mergeGap = 32): ChunkSpan[] {
  const sorted = [...new Set(wantedIds)].filter(id => id >= 0).sort((a, b) => a - b);
  const spans: ChunkSpan[] = [];
  for (const id of sorted) {
    const page = Math.floor(id / WIND_INDEX_ENTRIES);
    const prev = spans.at(-1);
    if (prev) {
      const prevEnd = prev.start + prev.count;
      const prevPage = Math.floor(prev.start / WIND_INDEX_ENTRIES);
      if (page === prevPage && id - prevEnd <= mergeGap && (id - prev.start + 1) <= maxSpanTiles) {
        spans[spans.length - 1] = { start: prev.start, count: id - prev.start + 1 };
        continue;
      }
    }
    spans.push({ start: id, count: 1 });
  }
  return spans;
}

/** Runs `items` with bounded concurrency, immediately aborting and draining sibling workers on the first error. */
export async function runBounded<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  fn: (item: T, workSignal: AbortSignal) => Promise<void>
): Promise<void> {
  if (!items.length) return;
  signal?.throwIfAborted();
  const scope = new AbortController();
  const workSig = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal;
  let next = 0, firstErr: unknown, failed = false;
  await Promise.allSettled(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (!failed && next < items.length) {
      if (workSig.aborted) {
        if (!failed) { failed = true; firstErr = workSig.reason ?? new DOMException('Aborted', 'AbortError'); }
        break;
      }
      const idx = next++;
      try {
        await fn(items[idx]!, workSig);
      } catch (err) {
        if (!failed) { failed = true; firstErr = err; scope.abort(err); }
        break;
      }
    }
  }));
  if (failed) throw firstErr;
}

const clampIdx = (v: number, hi: number) => Math.min(hi, Math.max(0, v));

function collectWindowSlots(
  x0s: Int32Array, x1s: Int32Array, y0s: Int32Array, y1s: Int32Array,
  s: number, w: number, h: number, cols: number, ts: number, mask: TileMask | null, base: number
): Set<number> {
  const out = new Set<number>();
  for (let r = 0; r < y0s.length; r++) {
    const ty0 = Math.floor(clampIdx(Math.floor(y0s[r]! / s), h - 1) / ts), ty1 = Math.floor(clampIdx(Math.floor(y1s[r]! / s), h - 1) / ts);
    for (let ty = ty0; ty <= ty1; ty++) {
      const rb = ty * cols;
      for (let c = 0; c < x0s.length; c++) {
        const tx0 = Math.floor(clampIdx(Math.floor(x0s[c]! / s), w - 1) / ts), tx1 = Math.floor(clampIdx(Math.floor(x1s[c]! / s), w - 1) / ts);
        for (let tx = tx0; tx <= tx1; tx++) {
          const slot = mask ? mask.slot(rb + tx) : rb + tx;
          if (slot >= 0) out.add(base + slot);
        }
      }
    }
  }
  return out;
}

interface FieldDecodedLevel {
  readonly scale: number;
  readonly offset: number;
  readonly stride: number;
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  readonly mask: TileMask | null;
  readonly baseChunk: number;
  readonly chunks: ReadonlyMap<number, Uint8Array>;
  readonly cache: Map<number, DataView>;
}

const terrainField = (frame: WindFrame) => frame.fields?.find(fd => fd.layer === OVERVIEW_TERRAIN_FIELD);

interface NativeInputs {
  readonly frame: WindFrame;
  readonly fields: ReadonlyMap<RouteField, FieldDecodedLevel>;
  readonly interior?: ReadonlyMap<RouteField, FieldDecodedLevel>;
  readonly failure?: Error;
  edge(c: number, r: number): boolean;
  wind(cell: number, mode: number, nx: number, ny: number): Wind;
}

/**
 * Stage complete XC frames in forecast order. Every frame may start a route window, so terrain and the
 * selected wind, lift and scalar strides must agree. Undefined withdraws the entire copy on the first mismatch.
 */
export function captureRouteFrames(save: (index: number, bytes: Uint8Array | undefined, error?: unknown) => Promise<void>) {
  let supported = true, layout: string | undefined, template: Uint8Array | undefined;
  const withdraw = (index: number, failure?: Error) => {
    supported = false;
    return { write: undefined, pooled: undefined, save: () => save(index, undefined, failure) };
  };
  return (
    index: number, columns: number, cellBytes: number, ground: Float32Array, crest: Float32Array,
    terrain?: FieldDecodedLevel, inputs?: NativeInputs
  ) => {
    if (!supported) return;
    if (inputs?.failure) return withdraw(index, inputs.failure);
    if (!inputs || !terrain || terrain.stride !== 1
      || terrain.scale !== OVERVIEW_TERRAIN_ENCODING.scale || terrain.offset !== OVERVIEW_TERRAIN_ENCODING.offset) return withdraw(index);
    const { frame, fields, wind, interior, edge } = inputs;
    const key = JSON.stringify([terrainField(frame), frame.lift.map(l => l.stride), frame.overview?.map(l => l.stride)]);
    layout ??= key;
    if (layout !== key || !frame.overview?.length || !ROUTE_FIELDS.every(layer => {
      const reader = fields.get(layer), enc = FIELD_ENCODINGS[layer]!;
      return reader && (interior || reader.stride === 1) && reader.scale === enc.scale && reader.offset === enc.offset;
    })) return withdraw(index);
    template ??= routeTerrain(cellBytes, ground, crest, cell => fieldCode(terrain, cell % columns, Math.floor(cell / columns)));
    const bytes = template.slice(), output = new DataView(bytes.buffer);
    const scalars = ROUTE_FIELDS.map(layer => fields.get(layer)!);
    return {
      write(cell: number, lift: Lift, nx: number, ny: number, c: number, r: number) {
        if (!interior) {
          for (let i = 0; i < scalars.length; i++) writeNativeScalar(output, cell, i, fieldCode(scalars[i]!, nx, ny));
        }
        writeRouteCell(output, cell, lift, wind(cell, WIND_500M_AGL_MODE, nx, ny), wind(cell, WIND_LIFT_MODE, nx, ny),
          cellBytes, !!interior && edge(c, r));
      },
      pooled: interior && ((cell: number, lcl: FootprintSample, star: FootprintSample, gust: FootprintSample,
        thermal: FootprintSample, precip: FootprintSample, cape: FootprintSample, sample: (field: FieldDecodedLevel) => FootprintSample) => {
        writePooledScalars(output, cell, thermal, precip, cape);
        writeHazards(output, cell, true, lcl, star, gust);
        writeHazards(output, cell, false, lcl, sample(interior.get('star-rating')!), sample(interior.get('wind-gust-10m')!));
      }),
      save: () => save(index, bytes)
    };
  };
}

function fieldSlotAtTexel(f: Pick<FieldDecodedLevel, 'columns' | 'mask'>, lx: number, ly: number): number {
  const logical = Math.floor(ly / FIELD_TILE_SIZE) * f.columns + Math.floor(lx / FIELD_TILE_SIZE);
  return f.mask ? f.mask.slot(logical) : logical;
}

function fieldCode(f: FieldDecodedLevel, lx: number, ly: number): number {
  const slot = fieldSlotAtTexel(f, lx, ly);
  if (slot < 0) return STATUS_OUTSIDE << 16;
  let view = f.cache.get(slot);
  if (!view) {
    const raw = f.chunks.get(f.baseChunk + slot);
    if (!raw) return STATUS_UNAVAILABLE << 16;
    const interleaved = fromBytePlanes(raw, FIELD_CELL_BYTES);
    view = new DataView(interleaved.buffer, interleaved.byteOffset, interleaved.byteLength);
    f.cache.set(slot, view);
  }
  const pos = ((ly % FIELD_TILE_SIZE) * FIELD_TILE_SIZE + (lx % FIELD_TILE_SIZE)) * FIELD_CELL_BYTES;
  return view.getUint16(pos, true) | view.getUint8(pos + 2) << 16;
}

function decodeField(f: FieldDecodedLevel | RouteScalar, code: number): [number | null, number] {
  const flags = code >>> 16, status = flags & STATUS_MASK;
  if (status !== STATUS_VALID && status !== STATUS_NO_LIFT) return [null, flags];
  return [((code & 0xffff) - f.offset) / f.scale, flags];
}

/** Pools a scalar field across native footprint `[nx0..nx1] x [ny0..ny1]`, retaining valid extrema, enum maxima, and missing status. */
function poolFootprint(f: FieldDecodedLevel | RouteScalar | PooledScalar | undefined, cell: number, nx0: number, nx1: number, ny0: number, ny1: number, cx: number, cy: number): FootprintSample {
  if (!f) return EMPTY_SAMPLE;
  if ('sample' in f) return f.sample(cell);
  const [cVal, cFl] = decodeField(f, 'code' in f ? f.code(cell)
    : fieldCode(f, clampIdx(Math.floor(cx / f.stride), f.width - 1), clampIdx(Math.floor(cy / f.stride), f.height - 1)));
  const cSt = cFl & STATUS_MASK;
  let val = cSt === STATUS_VALID ? cVal : null, max = val, min = val;
  let crest = val !== null ? val + ((cFl >> OVERVIEW_TERRAIN_CREST_SHIFT) & 0x3f) * OVERVIEW_TERRAIN_CREST_STEP_M : null;
  let ok = cSt === STATUS_VALID, noLift = cSt === STATUS_NO_LIFT, unav = cSt === STATUS_UNAVAILABLE, out = cSt === STATUS_OUTSIDE;
  let orFl = cFl & ~STATUS_MASK;
  let tier = isKnown(cSt) ? ((cFl & CLOUD_TIER_MASK) >> CLOUD_TIER_SHIFT) : 0;
  let haz15 = (cFl >> STAR_HAZARD_SHIFT) & 0x0f;
  let storm = (cFl & PRECIP_STORM_MASK) >> PRECIP_STORM_SHIFT;

  if (!('code' in f) && (nx1 > nx0 || ny1 > ny0)) {
    const lx0 = clampIdx(Math.floor(nx0 / f.stride), f.width - 1), lx1 = Math.min(f.width - 1, Math.max(lx0, Math.floor(nx1 / f.stride)));
    const ly0 = clampIdx(Math.floor(ny0 / f.stride), f.height - 1), ly1 = Math.min(f.height - 1, Math.max(ly0, Math.floor(ny1 / f.stride)));
    let sum = 0, cnt = 0;
    for (let ly = ly0; ly <= ly1; ly++) {
      for (let lx = lx0; lx <= lx1; lx++) {
        const [v, fl] = decodeField(f, fieldCode(f, lx, ly)), st = fl & STATUS_MASK;
        if (st === STATUS_VALID) {
          ok = true;
          if (v !== null) {
            sum += v; cnt++;
            if (max === null || v > max) max = v;
            const vc = v + ((fl >> OVERVIEW_TERRAIN_CREST_SHIFT) & 0x3f) * OVERVIEW_TERRAIN_CREST_STEP_M;
            if (crest === null || vc > crest) crest = vc;
            if (min === null || v < min) min = v;
          }
        } else if (st === STATUS_NO_LIFT) noLift = true;
        else if (st === STATUS_UNAVAILABLE) unav = true;
        else out = true;
        orFl |= fl & ~STATUS_MASK;
        if (isKnown(st)) tier = Math.max(tier, (fl & CLOUD_TIER_MASK) >> CLOUD_TIER_SHIFT);
        haz15 = Math.max(haz15, (fl >> STAR_HAZARD_SHIFT) & 0x0f);
        storm = Math.max(storm, (fl & PRECIP_STORM_MASK) >> PRECIP_STORM_SHIFT);
      }
    }
    if (val === null && cnt > 0) val = sum / cnt;
  }
  const st = unav ? STATUS_UNAVAILABLE : ok ? STATUS_VALID : noLift ? STATUS_NO_LIFT : out ? STATUS_OUTSIDE : STATUS_UNAVAILABLE;
  return { val, max, crest, min, st, cFl, orFl, tier, haz15, storm, noLift };
}

/** Populates per-frame daylight via exact separable `@av/solar` on regular lat/lon grids and edge-spanning `sin(elevation)` bilinear interpolation on projected grids. */
function fillLatticeDaylight(
  { columns, rows, wrapLongitude, lats, lons, frames, daylight }: XcLattice,
  nativeGrid: Grid, xcStride: number, colNx: Float64Array, rowNy: Float64Array
): void {
  const F = frames.length, cells = columns * rows;
  if (nativeGrid.kind === 'regular-latlon') {
    const lat0 = nativeGrid.lat0 + rowNy[0]! * nativeGrid.dy, lon0 = nativeGrid.lon0 + colNx[0]! * nativeGrid.dx;
    const dx = nativeGrid.dx * xcStride, dy = nativeGrid.dy * xcStride;
    const rOk = rowNy.map((_, r) => Math.abs((lat0 + r * dy) - lats[r * columns]!) <= 1e-9 ? 1 : 0);
    const cOk = colNx.map((_, c) => Math.abs(lonNear((lon0 + c * dx) - lons[c]!, 0)) <= 1e-9 ? 1 : 0);
    const grid = { kind: 'regular-latlon' as const, width: columns, height: rows, lat0, lon0, dx, dy };
    for (let f = 0; f < F; f++) {
      const ms = frames[f]!.validMs;
      if (!Number.isFinite(ms)) continue;
      const isDay = createGridDaylightTester(grid, [ms]), off = f * cells;
      for (let r = 0; r < rows; r++) {
        const okR = rOk[r]!, rOff = r * columns;
        for (let c = 0; c < columns; c++) {
          const i = rOff + c;
          daylight[off + i] = (okR && cOk[c] ? isDay(i) : solarPosition(lats[i]!, lonNear(lons[i]!, 0), ms).isDaylight) ? 1 : 0;
        }
      }
    }
    return;
  }

  const sunC = Math.min(columns, 120), sunR = Math.min(rows, 60), sun = new Float32Array(sunC * sunR);
  const span = (len: number, n: number, wrap: boolean) => Int32Array.from({ length: n }, (_, s) =>
    wrap ? Math.min(len - 1, Math.round((s * len) / n)) : n > 1 ? Math.round((s * (len - 1)) / (n - 1)) : 0
  );
  const sR = span(rows, sunR, false), sC = span(columns, sunC, wrapLongitude);
  const sinH = Math.sin(DEFAULT_HORIZON_DEG * RAD);
  for (let f = 0; f < F; f++) {
    const ms = frames[f]!.validMs, off = f * cells;
    for (let sr = 0; sr < sunR; sr++) for (let sc = 0; sc < sunC; sc++) {
      const i = sR[sr]! * columns + sC[sc]!;
      sun[sr * sunC + sc] = Math.sin(solarPosition(lats[i]!, lonNear(lons[i]!, 0), ms).elevationDeg * RAD);
    }
    for (let r = 0, sr = 0; r < rows; r++) {
      while (sr + 1 < sunR - 1 && sR[sr + 1]! <= r) sr++;
      const sr1 = Math.min(sunR - 1, sr + 1), wy = sR[sr1]! > sR[sr]! ? (r - sR[sr]!) / (sR[sr1]! - sR[sr]!) : 0;
      const r0 = sr * sunC, r1 = sr1 * sunC, base = off + r * columns;
      for (let c = 0, sc = 0; c < columns; c++) {
        while (sc + 1 < (wrapLongitude ? sunC : sunC - 1) && sC[sc + 1]! <= c) sc++;
        const sc1 = wrapLongitude ? (sc + 1) % sunC : Math.min(sunC - 1, sc + 1);
        const a = sC[sc]!, b = wrapLongitude && sc + 1 >= sunC ? columns : sC[sc1]!, wx = b > a ? (c - a) / (b - a) : 0;
        const v0 = sun[r0 + sc]! + wx * (sun[r0 + sc1]! - sun[r0 + sc]!);
        const v1 = sun[r1 + sc]! + wx * (sun[r1 + sc1]! - sun[r1 + sc]!);
        daylight[base + c] = v0 + wy * (v1 - v0) > sinH ? 1 : 0;
      }
    }
  }
}

/**
 * Streams whole-domain or windowed `map-data` pyramids into a uniform `XcLattice`:
 * - Pre-reads static `overview-terrain-m` once at `stride = 1` and max-pools `stride = 2` fine-lift terrain into `crestM` deterministically.
 * - Reads `precip-rate`, `star-rating`, `wind-gust-10m`, and `surface-lcl-msl` at `stride = 1` so 1-cell storms and domain-edge hazards are preserved.
 * - Attaches exact `projectToLattice` and `2x2` Jacobian `metricBasis` for projected and rotated grids.
 */
export async function buildMapDataXcLattice(opts: BuildMapDataXcLatticeOptions): Promise<XcLattice> {
  const { model = 'synthetic', buildId = 'build', localSolarDate = '1970-01-01', nativeGrid, fineGrid, frames, provider, signal } = opts;
  const F = frames.length;
  const targetStepM = opts.targetStepM ?? ROUTE_STEP_M;
  const nativeStepM = Math.max(500, gridSpacingM(nativeGrid));
  const fineStepM = Math.max(200, gridSpacingM(fineGrid));
  const { stride: xcStride, width: totalCols, height: totalRows, cellBytes } = routeGrid(nativeGrid, targetStepM);
  const natGeom = prepareGridGeometry(nativeGrid);
  const fineK = fineGrid.width / nativeGrid.width;
  const fineKy = fineGrid.height / nativeGrid.height;
  // Exact geometric midpoint of pooled block `[c * xcStride .. c * xcStride + xcStride - 1]` so Voronoi boundaries fall at `(c + 1) * xcStride - 0.5`
  const centerHalf = (xcStride - 1) * 0.5;

  let c0 = 0, r0 = 0, columns = totalCols, rows = totalRows;
  let wrapLongitude = nativeGrid.wrapLongitude && totalCols * xcStride >= nativeGrid.width;
  let refLon = 0;

  if (opts.window) {
    const { lat, lon, radiusM } = opts.window;
    refLon = lon;
    const at = natGeom.geographicToGrid(lat, lon);
    if (!at) throw new RangeError('Window origin outside projection');
    const gx = nativeGrid.wrapLongitude ? ((at.x % nativeGrid.width) + nativeGrid.width) % nativeGrid.width : at.x;
    const centerCol = Math.round((gx - centerHalf) / xcStride);
    const centerRow = Math.round((at.y - centerHalf) / xcStride);
    const cosLat = nativeGrid.kind === 'regular-latlon' ? Math.max(0.18, Math.cos(lat * RAD)) : 1;
    const radRows = Math.max(4, Math.ceil(radiusM / (nativeStepM * xcStride)));
    const radCols = Math.max(4, Math.ceil(radiusM / (nativeStepM * cosLat * xcStride)));
    const rMin = Math.max(0, centerRow - radRows), rMax = Math.min(totalRows - 1, centerRow + radRows);
    r0 = rMin;
    rows = Math.max(2, rMax - rMin + 1);
    if (nativeGrid.wrapLongitude) {
      if (2 * radCols + 1 >= totalCols) {
        c0 = 0; columns = totalCols; wrapLongitude = true;
      } else {
        c0 = centerCol - radCols; columns = 2 * radCols + 1; wrapLongitude = false;
      }
    } else {
      const cMin = Math.max(0, centerCol - radCols), cMax = Math.min(totalCols - 1, centerCol + radCols);
      c0 = cMin; columns = Math.max(2, cMax - cMin + 1); wrapLongitude = false;
    }
  }

  const projectToLattice = (lat: number, lon: number): { readonly fx: number; readonly fy: number } | null => {
    const g = natGeom.geographicToGrid(lat, lon);
    if (!g) return null;
    let gx = g.x;
    if (nativeGrid.wrapLongitude) {
      const refGx = (c0 + columns * 0.5) * xcStride + centerHalf;
      const w = nativeGrid.width;
      gx = refGx + ((((gx - refGx + w / 2) % w) + w) % w) - w / 2;
    }
    return {
      fx: (gx - (c0 * xcStride + centerHalf)) / xcStride,
      fy: (g.y - (r0 * xcStride + centerHalf)) / xcStride
    };
  };

  const cells = columns * rows;
  const estBytes = cells * (16 + 26) + F * cells * (16 + 6);
  const releaseAlloc = opts.onAllocateBytes?.(estBytes);
  try {
    const colNx0 = new Int32Array(columns), colNx1 = new Int32Array(columns), colNx = new Float64Array(columns);
    const rowNy0 = new Int32Array(rows), rowNy1 = new Int32Array(rows), rowNy = new Float64Array(rows);
    for (let c = 0; c < columns; c++) {
      const coarseC = nativeGrid.wrapLongitude ? (((c0 + c) % totalCols) + totalCols) % totalCols : c0 + c;
      const x0 = Math.min(nativeGrid.width - 1, coarseC * xcStride);
      const x1 = Math.min(nativeGrid.width - 1, coarseC * xcStride + xcStride - 1);
      colNx0[c] = x0;
      colNx1[c] = Math.max(x0, x1);
      colNx[c] = 0.5 * (x0 + colNx1[c]!);
    }
    for (let r = 0; r < rows; r++) {
      const y0 = Math.min(nativeGrid.height - 1, (r0 + r) * xcStride);
      const y1 = Math.min(nativeGrid.height - 1, (r0 + r) * xcStride + xcStride - 1);
      rowNy0[r] = y0;
      rowNy1[r] = Math.max(y0, y1);
      rowNy[r] = 0.5 * (y0 + rowNy1[r]!);
    }

    const lats = new Float64Array(cells), lons = new Float64Array(cells);
    for (let r = 0; r < rows; r++) {
      const ny = rowNy[r]!;
      for (let c = 0; c < columns; c++) {
        const nx = colNx[c]!;
        const pt = natGeom.gridToGeographic(nx, ny) ?? { lat: 0, lon: 0 };
        const idx = r * columns + c;
        lats[idx] = pt.lat;
        if (opts.window) {
          lons[idx] = lonNear(pt.lon, refLon);
        } else {
          lons[idx] = nativeGrid.kind === 'regular-latlon' ? nativeGrid.lon0 + nx * nativeGrid.dx : pt.lon;
        }
      }
    }

    opts.onWindow?.({ lats, lons });
    const midR = rows >> 1, midC = columns >> 1, midIdx = midR * columns + midC;
    const dxM = columns > 1 ? Math.max(500, distanceM({ lat: lats[midIdx]!, lon: lons[midIdx]! }, { lat: lats[midIdx + (midC + 1 < columns ? 1 : -1)]!, lon: lons[midIdx + (midC + 1 < columns ? 1 : -1)]! })) : targetStepM;
    const dyM = rows > 1 ? Math.max(500, distanceM({ lat: lats[midIdx]!, lon: lons[midIdx]! }, { lat: lats[midIdx + (midR + 1 < rows ? columns : -columns)]!, lon: lons[midIdx + (midR + 1 < rows ? columns : -columns)]! })) : targetStepM;
    const rowInvDx = computeRowInvDx(columns, rows, lats, lons, dxM);

    const groundM = new Float32Array(cells).fill(NaN), crestM = new Float32Array(cells).fill(-Infinity);
    const covered = new Uint8Array(cells), land = new Uint8Array(cells);
    const ceilingM = new Float32Array(F * cells).fill(NaN), climbMps = new Float32Array(F * cells);
    const windU = new Float32Array(F * cells), windV = new Float32Array(F * cells);
    const hazard = new Uint8Array(F * cells), windOnlyHazard = new Uint8Array(F * cells);
    const severeHazard = new Uint8Array(F * cells), severeUnavailable = new Uint8Array(F * cells);
    const unavailable = new Uint8Array(F * cells), daylight = new Uint8Array(F * cells);

    const baseLattice: XcLattice = {
      model, buildId, localSolarDate, columns, rows, dxM, dyM, rowInvDx, wrapLongitude, frames,
      lats, lons, groundM, crestM, covered, land, ceilingM, climbMps, windU, windV,
      hazard, windOnlyHazard, severeHazard, severeUnavailable, unavailable, daylight, projectToLattice,
      ...(opts.airspace ? { airspace: opts.airspace } : {})
    };
    const metricBasis = getLatticeMetricBasis(baseLattice);

    if (!F) {
      groundM.fill(0);
      crestM.fill(0);
      return { ...baseLattice, metricBasis };
    }

    fillLatticeDaylight(baseLattice, nativeGrid, xcStride, colNx, rowNy);

    const wholeDomain = !opts.window;
    const capture = wholeDomain && targetStepM === ROUTE_STEP_M ? opts.capture : undefined;
    const read = !wholeDomain && targetStepM === ROUTE_STEP_M ? await opts.readRouteWindow?.(
      colNx0.map(x => Math.floor(x / xcStride)), rowNy0.map(y => Math.floor(y / xcStride))
    ) : undefined;
    const decode = async (frame: number) => {
      const bytes = await read!(frame);
      if (bytes.length !== cells * cellBytes) throw new InvalidRouteWeather('Incomplete route weather window');
      return routeInputs(bytes, cellBytes);
    };
    let initial = read ? await decode(0) : undefined;
    const firstFrame = read ? undefined : await provider.readFrame(frames[0]!.id, signal);
    const targetLiftStride = firstFrame
      ? chooseStride(firstFrame.lift.map(l => l.stride), fineStepM, Math.min(targetStepM, Math.max(1500, fineStepM * 2))) : 0;
    const overviewStrides = (firstFrame?.overview ?? []).map(o => o.stride);
    const targetWindStride = overviewStrides.length ? chooseStride(overviewStrides, nativeStepM, targetStepM) : 0;
    const mergeGap = wholeDomain ? WIND_INDEX_ENTRIES : 2;
    const maxSpan = wholeDomain ? WIND_INDEX_ENTRIES : WIND_SPAN_MAX_TILES;
    const fieldConc = opts.fieldConcurrency ?? (wholeDomain ? 3 : 2);
    const requireCape = !!read || Boolean(opts.expectCape) || (firstFrame?.fields ?? []).some(fd => fd.layer === 'cape-jkg');
    const gustLimitKmh = opts.gustHazardKmh ?? STAR_RATING_PARAMETERS.gustHazardKmh;

    const loadFieldLevel = async (
      frame: WindFrame,
      fd: NonNullable<WindFrame['fields']>[number],
      forceNativeStride: boolean,
      fieldSig: AbortSignal | undefined
    ): Promise<FieldDecodedLevel> => {
      const targetS = forceNativeStride ? 1 : chooseStride(fd.levels.map(l => l.stride), nativeStepM, targetStepM);
      const exactIdx = fd.levels.findIndex(l => l.stride === targetS);
      const lvlIdx = exactIdx >= 0 ? exactIdx : 0;
      const lvl = fd.levels[lvlIdx]!;
      const offsets = fieldLevelOffsets(nativeGrid, fd.levels);
      const baseChunk = offsets[lvlIdx]!, count = offsets[lvlIdx + 1]! - baseChunk;
      const lay = fieldLayout(nativeGrid, lvl.stride, count);
      const mask = decodeTileMask(lvl.mask, lay.total);
      let wantedIds: Set<number>;
      if (wholeDomain) {
        wantedIds = new Set<number>();
        for (let s = 0; s < count; s++) wantedIds.add(baseChunk + s);
      } else {
        wantedIds = collectWindowSlots(colNx0, colNx1, rowNy0, rowNy1, lvl.stride, lay.width, lay.height, lay.columns, FIELD_TILE_SIZE, mask, baseChunk);
      }
      const spans = wantedIds.size ? groupChunkSpans(wantedIds, maxSpan, mergeGap) : [];
      const chunks = spans.length
        ? await provider.readSpans(frame, fieldKind(fd.layer), fd.shards, FIELD_CHUNK_BYTES, spans, fieldSig)
        : new Map<number, Uint8Array>();
      return {
        scale: fd.scale, offset: fd.offset, stride: lvl.stride,
        width: lay.width, height: lay.height, columns: lay.columns,
        mask, baseChunk, chunks, cache: new Map()
      };
    };

    // Pre-read static `overview-terrain-m` once at `stride = 1` before concurrent frame workers run:
    // eliminates `(F - 1)` redundant R2 reads, avoids `2x2`/`4x4` pyramid mean-flattening, and removes async `groundM` races.
    const staticGroundM = new Float32Array(cells).fill(NaN);
    const firstLiftGroundM = new Float32Array(cells).fill(NaN);
    const lclLandHint = new Uint8Array(cells);
    const terrFd = firstFrame && terrainField(firstFrame);
    const staticTerr = firstFrame && terrFd ? await loadFieldLevel(firstFrame, terrFd, true, signal) : undefined;
    const terrain = initial?.terrain ?? staticTerr;
    if (terrain) {
      for (let r = 0; r < rows; r++) {
        const ny0 = rowNy0[r]!, ny1 = rowNy1[r]!, ny = rowNy[r]!;
        for (let c = 0; c < columns; c++) {
          const cell = r * columns + c;
          const ts = poolFootprint(terrain, cell, colNx0[c]!, colNx1[c]!, ny0, ny1, colNx[c]!, ny);
          if (ts.st === STATUS_VALID && ts.val !== null) {
            staticGroundM[cell] = ts.val;
            groundM[cell] = ts.val;
            crestM[cell] = ts.val;
          }
          const crestTop = ts.crest ?? ts.max;
          if (crestTop !== null && crestTop > crestM[cell]!) crestM[cell] = crestTop;
        }
      }
    }

    const mapInputs = async (fr: XcFrameMeta, f: number, frameSig: AbortSignal) => {
      const frame = f === 0 ? firstFrame! : await provider.readFrame(fr.id, frameSig);
      const isPlanar = planarChunks(frame);

      // 1. Lift chunks covering every fine-lift texel in each cell's footprint `[lx0..lx1] x [ly0..ly1]`
      const liftLevel = frame.lift.find(l => l.stride === targetLiftStride) ?? frame.lift[0]!;
      const liftLay = liftOverviewLayout(fineGrid, liftLevel.stride);
      const liftMask = decodeTileMask(liftLevel.stride === 2 ? frame.fineMask : liftLevel.mask, liftLay.total);

      const cellLx0 = new Int32Array(columns), cellLx1 = new Int32Array(columns), cellLxC = new Int32Array(columns);
      for (let c = 0; c < columns; c++) {
        const fx0 = Math.min(fineGrid.width - 1, Math.max(0, Math.floor(colNx0[c]! * fineK)));
        const fx1 = Math.min(fineGrid.width - 1, Math.max(fx0, Math.ceil((colNx1[c]! + 1) * fineK) - 1));
        const fxc = Math.min(fineGrid.width - 1, Math.max(0, Math.round(colNx[c]! * fineK)));
        cellLx0[c] = Math.min(liftLay.width - 1, Math.floor(fx0 / liftLevel.stride));
        cellLx1[c] = Math.min(liftLay.width - 1, Math.floor(fx1 / liftLevel.stride));
        cellLxC[c] = Math.min(liftLay.width - 1, Math.floor(fxc / liftLevel.stride));
      }
      const cellLy0 = new Int32Array(rows), cellLy1 = new Int32Array(rows), cellLyC = new Int32Array(rows);
      for (let r = 0; r < rows; r++) {
        const fy0 = Math.min(fineGrid.height - 1, Math.max(0, Math.floor(rowNy0[r]! * fineKy)));
        const fy1 = Math.min(fineGrid.height - 1, Math.max(fy0, Math.ceil((rowNy1[r]! + 1) * fineKy) - 1));
        const fyc = Math.min(fineGrid.height - 1, Math.max(0, Math.round(rowNy[r]! * fineKy)));
        cellLy0[r] = Math.min(liftLay.height - 1, Math.floor(fy0 / liftLevel.stride));
        cellLy1[r] = Math.min(liftLay.height - 1, Math.floor(fy1 / liftLevel.stride));
        cellLyC[r] = Math.min(liftLay.height - 1, Math.floor(fyc / liftLevel.stride));
      }

      let lWant: Set<number>;
      if (wholeDomain) {
        lWant = new Set<number>();
        for (let s = 0, cnt = liftMask?.count ?? liftLay.total; s < cnt; s++) lWant.add(s);
      } else {
        lWant = collectWindowSlots(cellLx0, cellLx1, cellLy0, cellLy1, 1, liftLay.width, liftLay.height, liftLay.columns, LIFT_OVERVIEW_TILE_SIZE, liftMask, 0);
      }
      if (!lWant.size) return;

      const liftChunks = await provider.readSpans(
        frame, `lift-${liftLevel.stride}`, liftLevel.shards, liftLay.chunkBytes, groupChunkSpans(lWant, maxSpan, mergeGap), frameSig
      );
      const liftCache = new Map<number, DataView>();
      const getLiftCell = (lx: number, ly: number): [number, number, number] => {
        const log = Math.floor(ly / LIFT_OVERVIEW_TILE_SIZE) * liftLay.columns + Math.floor(lx / LIFT_OVERVIEW_TILE_SIZE);
        const slot = liftMask ? liftMask.slot(log) : log;
        if (slot < 0) return [0, 0, STATUS_OUTSIDE];
        let v = liftCache.get(slot);
        if (!v) {
          const raw = liftChunks.get(slot);
          if (!raw) return [0, 0, STATUS_UNAVAILABLE];
          const b = isPlanar ? fromBytePlanes(raw, LIFT_OVERVIEW_CELL_BYTES) : raw;
          v = new DataView(b.buffer, b.byteOffset, b.byteLength);
          liftCache.set(slot, v);
        }
        const pos = ((ly % LIFT_OVERVIEW_TILE_SIZE) * LIFT_OVERVIEW_TILE_SIZE + (lx % LIFT_OVERVIEW_TILE_SIZE)) * LIFT_OVERVIEW_CELL_BYTES;
        const st = v.getUint8(pos + 4) & STATUS_MASK;
        return st === STATUS_VALID || st === STATUS_NO_LIFT ? [decodeLift(v.getUint16(pos, true)), decodeLift(v.getUint16(pos + 2, true)), st] : [0, 0, st];
      };

      let windLay: ReturnType<typeof windOverviewLayout> | null = null;
      let windChunks: ReadonlyMap<number, Uint8Array> | null = null;
      const windCache = new Map<number, DataView>();
      const windLevel = targetWindStride ? frame.overview?.find(o => o.stride === targetWindStride) ?? frame.overview?.[0] : undefined;
      if (windLevel) {
        windLay = windOverviewLayout(nativeGrid, windLevel.stride, frame.version);
        const wCols = Math.ceil(windLay.width / WIND_OVERVIEW_TILE_SIZE), wWant = new Set<number>();
        if (wholeDomain) {
          for (let t = 0; t < windLay.tiles; t++) {
            wWant.add(overviewChunkId(WIND_500M_AGL_MODE, t, windLay.tiles));
            wWant.add(overviewChunkId(WIND_LIFT_MODE, t, windLay.tiles));
          }
        } else {
          for (let r = 0; r < rows; r++) {
            const wy = Math.min(windLay.height - 1, Math.floor(rowNy[r]! / windLevel.stride));
            const rb = Math.floor(wy / WIND_OVERVIEW_TILE_SIZE) * wCols;
            for (let c = 0; c < columns; c++) {
              const wt = rb + Math.floor(Math.min(windLay.width - 1, Math.floor(colNx[c]! / windLevel.stride)) / WIND_OVERVIEW_TILE_SIZE);
              wWant.add(overviewChunkId(WIND_500M_AGL_MODE, wt, windLay.tiles));
              wWant.add(overviewChunkId(WIND_LIFT_MODE, wt, windLay.tiles));
            }
          }
        }
        windChunks = await provider.readSpans(
          frame, `overview-${windLevel.stride}`, windLevel.shards, windLay.chunkBytes, groupChunkSpans(wWant, maxSpan, mergeGap), frameSig
        );
      }

      const fieldReaders = new Map<RouteField, FieldDecodedLevel>();
      const activeFields = (frame.fields ?? []).filter((fd): fd is NonNullable<WindFrame['fields']>[number] & { layer: RouteField } =>
        (ROUTE_FIELDS as readonly string[]).includes(fd.layer)
      );
      const out = (x: number, y: number) => getLiftCell(x, y)[2] === STATUS_OUTSIDE;
      const edge = (c: number, r: number) => out(cellLx0[c]!, cellLy0[r]!) || out(cellLx1[c]!, cellLy0[r]!)
        || out(cellLx0[c]!, cellLy1[r]!) || out(cellLx1[c]!, cellLy1[r]!);
      let atEdge = wholeDomain;
      for (let r = 0; r < rows && !atEdge; r++) {
        for (let c = 0; c < columns; c++) if (edge(c, r)) { atEdge = true; break; }
      }
      await runBounded(activeFields, fieldConc, frameSig, async (fd, fSig) => {
        const force1 = fd.layer === 'precip-rate' || fd.layer === 'surface-lcl-msl' || (atEdge && EDGE_SENSITIVE_HAZARD_FIELDS.has(fd.layer));
        fieldReaders.set(fd.layer, await loadFieldLevel(frame, fd, force1, fSig));
      });

      // Reach uses native hazard inputs. Only the optional archive needs the additional interior levels.
      const interior = capture && xcStride > 1 ? new Map<RouteField, FieldDecodedLevel>() : undefined;
      let failure: Error | undefined;
      if (interior) {
        try {
          await runBounded(activeFields.filter(fd => EDGE_SENSITIVE_HAZARD_FIELDS.has(fd.layer)), fieldConc, frameSig, async (fd, fSig) => {
            interior.set(fd.layer, await loadFieldLevel(frame, fd, false, fSig));
          });
        } catch (error) {
          frameSig.throwIfAborted();
          failure = error instanceof Error ? error : new Error('Failed to read route weather', { cause: error });
        }
      }

      const wCols = windLay ? Math.ceil(windLay.width / WIND_OVERVIEW_TILE_SIZE) : 0;
      const readWindMode = (mode: number, wTile: number, wCell: number): [number, number, number] => {
        if (!windLay || !windChunks) return [0, 0, STATUS_UNAVAILABLE];
        const cid = overviewChunkId(mode, wTile, windLay.tiles);
        let wView = windCache.get(cid);
        if (!wView) {
          const raw = windChunks.get(cid);
          if (!raw) return [0, 0, STATUS_UNAVAILABLE];
          wView = validateOverviewMode(raw);
          windCache.set(cid, wView);
        }
        const st = overviewStatus(wView, wCell);
        return st === STATUS_VALID ? [overviewU(wView, wCell), overviewV(wView, wCell), STATUS_VALID] : [0, 0, st];
      };

      const lift = (_cell: number, c: number, r: number): Lift | undefined => {
        const lx0 = cellLx0[c]!, lx1 = cellLx1[c]!, ly0 = cellLy0[r]!, ly1 = cellLy1[r]!;
        const [msl, agl, status] = getLiftCell(cellLxC[c]!, cellLyC[r]!);
        let missing = status === STATUS_UNAVAILABLE;
        let maxGround = isKnown(status) ? msl - agl : -Infinity;
        if (lx1 > lx0 || ly1 > ly0) {
          for (let y = ly0; y <= ly1; y++) {
            for (let x = lx0; x <= lx1; x++) {
              const [m, a, st] = getLiftCell(x, y);
              if (st === STATUS_UNAVAILABLE) missing = true;
              else if (isKnown(st)) maxGround = Math.max(maxGround, m - a);
            }
          }
        }
        if (!missing && maxGround === -Infinity) return;
        return [msl, agl, status, maxGround, missing];
      };
      const wind = (_cell: number, mode: number, nx: number, ny: number): Wind => {
        if (!windLay || !windLevel) return [0, 0, STATUS_UNAVAILABLE];
        const wx = Math.min(windLay.width - 1, Math.floor(nx / windLevel.stride));
        const wy = Math.min(windLay.height - 1, Math.floor(ny / windLevel.stride));
        const tile = Math.floor(wy / WIND_OVERVIEW_TILE_SIZE) * wCols + Math.floor(wx / WIND_OVERVIEW_TILE_SIZE);
        const index = (wy % WIND_OVERVIEW_TILE_SIZE) * WIND_OVERVIEW_TILE_SIZE + (wx % WIND_OVERVIEW_TILE_SIZE);
        return readWindMode(mode, tile, index);
      };
      return { frame, fields: fieldReaders, lift, wind, interior, failure, edge };
    };

    const readFrame = async (fr: XcFrameMeta, f: number, frameSig: AbortSignal, previous: Promise<void>) => {
      const inputs = read ? initial ?? await decode(f) : await mapInputs(fr, f, frameSig);
      initial = undefined;
      // Overlap I/O, then fold crests in forecast order. A faster later frame must never alter this hour's low-cloud test.
      await previous;
      frameSig.throwIfAborted();
      const archive = capture?.(f, columns, cellBytes, staticGroundM, crestM, staticTerr, inputs && 'frame' in inputs ? inputs : undefined);
      if (!inputs) return archive?.save();
      const { fields } = inputs;
      const wStarReader = fields.get('thermal-velocity');
      const lclReader = fields.get('surface-lcl-msl');
      const starReader = fields.get('star-rating');
      const precipReader = fields.get('precip-rate');
      const gustReader = fields.get('wind-gust-10m');
      const capeReader = fields.get('cape-jkg');
      const fOff = f * cells;
      const convective = new Uint8Array(cells);
      const localHard = new Uint8Array(cells);

      for (let r = 0; r < rows; r++) {
        const ny0 = rowNy0[r]!, ny1 = rowNy1[r]!, ny = rowNy[r]!;
        for (let c = 0; c < columns; c++) {
          const cell = r * columns + c, fc = fOff + cell;
          const nx0 = colNx0[c]!, nx1 = colNx1[c]!, nx = colNx[c]!;
          const lift = inputs.lift(cell, c, r);
          if (!lift) continue;
          const [mslVal, cAgl, cLiftSt, maxFineGround, missing] = lift;
          if (!Number.isFinite(firstLiftGroundM[cell]!) && isKnown(cLiftSt)) firstLiftGroundM[cell] = mslVal - cAgl;
          const aglVal = cLiftSt === STATUS_VALID ? cAgl : 0;
          const mslStatus = missing ? STATUS_UNAVAILABLE : cLiftSt;
          archive?.write?.(cell, lift, nx, ny, c, r);
          if (maxFineGround > crestM[cell]!) crestM[cell] = maxFineGround;
          const cellCrest = Number.isFinite(crestM[cell]!) ? crestM[cell]! : (Number.isFinite(staticGroundM[cell]!) ? staticGroundM[cell]! : 0);

          const lcl = poolFootprint(lclReader, cell, nx0, nx1, ny0, ny1, nx, ny);
          const star = poolFootprint(starReader, cell, nx0, nx1, ny0, ny1, nx, ny);
          const precip = poolFootprint(precipReader, cell, nx0, nx1, ny0, ny1, nx, ny);
          const gust = poolFootprint(gustReader, cell, nx0, nx1, ny0, ny1, nx, ny);
          const wStar = poolFootprint(wStarReader, cell, nx0, nx1, ny0, ny1, nx, ny);
          const cape = requireCape ? poolFootprint(capeReader, cell, nx0, nx1, ny0, ny1, nx, ny) : null;
          archive?.pooled?.(cell, lcl, star, gust, wStar, precip, cape!, field => poolFootprint(field, cell, nx0, nx1, ny0, ny1, nx, ny));

          if (!lclLandHint[cell] && isKnown(lcl.cFl & STATUS_MASK) && (lcl.cFl & CLOUD_LAND) !== 0) lclLandHint[cell] = 1;

          const starSt = star.noLift ? STATUS_NO_LIFT : star.st;
          const lowHills = (lcl.orFl & CLOUD_HILLS) !== 0 && (lcl.tier >= CLOUD_CUMULUS || (wStar.orFl & SUPPORT_CLOUD_CAPPED) !== 0);
          const lowHillsByLcl = lowHills && lcl.min !== null && lcl.min - cellCrest < LOW_CLOUD_CLEARANCE_M;
          const convPrecip = precip.storm >= 1
            || (precip.max !== null && precip.max >= STAR_RATING_PARAMETERS.rainHazardMmPerHour)
            || (precip.max !== null && precip.max >= STAR_RATING_PARAMETERS.stormMoistRainMmPerHour
              && (cape === null || !isKnown(cape.st) || (cape.max ?? 0) >= 180 || starSt === STATUS_NO_LIFT || star.haz15 >= 1));

          if (cLiftSt === STATUS_OUTSIDE) {
            const fringeHaz = starSt === STATUS_NO_LIFT || star.haz15 >= 1 || precip.storm >= 1
              || (precip.max !== null && precip.max >= STAR_RATING_PARAMETERS.rainHazardMmPerHour)
              || (gust.max !== null && gust.max * 3.6 >= gustLimitKmh) || lowHillsByLcl;
            if (fringeHaz) {
              covered[cell] = 1;
              hazard[fc] = 1;
              localHard[cell] = 1;
              if (convPrecip) convective[cell] = 1;
              if (daylight[fc]) {
                const bits = (precip.storm >= 1 ? XC_SEVERE_STORM : 0)
                  | ((precip.max !== null && precip.max >= SEVERE_RAIN_MM_H) || (gust.max !== null && gust.max * 3.6 >= SEVERE_WIND_KMH) ? XC_SEVERE_ROUTE : 0);
                if (bits) severeHazard[fc] = bits;
                else if (!isKnown(precip.st) || !isKnown(gust.st) || (star.orFl & STAR_HAZARD_MISSING) !== 0) severeUnavailable[fc] = 1;
              }
            }
            continue;
          }

          covered[cell] = 1;

          let windOk = false;
          const [u500, v500, st500] = inputs.wind(cell, WIND_500M_AGL_MODE, nx, ny);
          const [uTop, vTop, stTop] = mslStatus === STATUS_VALID && aglVal >= 650
            ? inputs.wind(cell, WIND_LIFT_MODE, nx, ny) : [0, 0, STATUS_NO_LIFT];
          if (st500 !== STATUS_UNAVAILABLE && stTop !== STATUS_UNAVAILABLE && (st500 === STATUS_VALID || stTop === STATUS_VALID)) {
            const both = st500 === STATUS_VALID && stTop === STATUS_VALID;
            windU[fc] = both ? 0.5 * (u500 + uTop) : st500 === STATUS_VALID ? u500 : uTop;
            windV[fc] = both ? 0.5 * (v500 + vTop) : st500 === STATUS_VALID ? v500 : vTop;
            windOk = true;
          }

          const cloudSup = lcl.tier === CLOUD_SPREADS ? SUPPORT_OVERDEVELOPED : lcl.tier === CLOUD_CUMULUS ? SUPPORT_CUMULUS : 0;
          const wSup = (wStar.orFl & CLOUD_SUPPORT_MASK) | cloudSup;

          const met = evaluateXcCellHour({
            day: daylight[fc] === 1,
            msl: mslVal, mslSt: mslStatus, agl: aglVal,
            wVal: wStar.val, wSt: wStar.st, wSup,
            lcl: lcl.val, lclSt: lcl.st,
            gust: gust.max, gustSt: gust.st,
            prec: precip.max, precSt: precip.st,
            starSt,
            starHaz: star.haz15,
            starMiss: (star.orFl & STAR_HAZARD_MISSING) !== 0,
            reason: null,
            storm: precip.storm,
            stormSt: precip.storm > 0 ? STATUS_VALID : STATUS_NO_LIFT,
            capeMiss: cape !== null && !isKnown(cape.st),
            windOk,
            gRef: cellCrest,
            gustCap: opts.gustHazardKmh
          });
          const lowCloudHaz = lowHillsByLcl || (lowHills && Number.isFinite(met.ceilingM) && met.ceilingM - cellCrest < LOW_CLOUD_CLEARANCE_M);
          const severeStorm = precip.storm >= 1;
          const severeWind = (gust.max !== null && gust.max * 3.6 >= SEVERE_WIND_KMH)
            || (windOk && Math.hypot(windU[fc]!, windV[fc]!) * 3.6 >= SEVERE_WIND_KMH);
          const severeRoute = (precip.max !== null && precip.max >= SEVERE_RAIN_MM_H) || severeWind;
          if (convPrecip || lowCloudHaz || severeWind || met.missing) localHard[cell] = 1;
          if (convPrecip) convective[cell] = 1;
          const severeBits = daylight[fc] ? ((severeStorm ? XC_SEVERE_STORM : 0) | (severeRoute ? XC_SEVERE_ROUTE : 0)) : 0;
          if (severeBits) severeHazard[fc] = severeBits;
          else if (
            met.unavailable || !windOk || !isKnown(precip.st) || !isKnown(gust.st)
            || (cape !== null && !isKnown(cape.st)) || (star.orFl & STAR_HAZARD_MISSING) !== 0
          ) {
            severeUnavailable[fc] = 1;
          }
          if (met.hazard || lowCloudHaz || severeWind) hazard[fc] = 1;
          else if (met.unavailable) unavailable[fc] = 1;
          if (Number.isFinite(met.ceilingM)) ceilingM[fc] = met.ceilingM;
          climbMps[fc] = met.climbMps;
        }
      }
      const radR = Math.max(1, Math.ceil(21_000 / Math.max(500, dyM)));
      const maxRadC = wrapLongitude ? (columns >> 1) : Math.max(0, columns - 1);
      for (let r = 0; r < rows; r++) {
        const rLo = Math.max(0, r - radR), rHi = Math.min(rows - 1, r + radR);
        const radC = Math.min(maxRadC, Math.max(1, Math.ceil(21_000 * Math.abs(rowInvDx[r]!))));
        for (let c = 0; c < columns; c++) {
          const cell = r * columns + c, fc = fOff + cell;
          if (!hazard[fc] || unavailable[fc] || localHard[cell]) continue;
          let nearHard = false;
          for (let nr = rLo; nr <= rHi && !nearHard; nr++) {
            for (let dc = -radC; dc <= radC; dc++) {
              let nc = c + dc;
              if (wrapLongitude) nc = ((nc % columns) + columns) % columns;
              else if (nc < 0 || nc >= columns) continue;
              if (convective[nr * columns + nc]) { nearHard = true; break; }
            }
          }
          if (!nearHard) windOnlyHazard[fc] = 1;
        }
      }
      if (archive) await archive.save();
    };
    let previous = Promise.resolve();
    await runBounded(frames.map((fr, f) => ({ fr, f })), read ? 1 : opts.frameConcurrency ?? 4, signal, ({ fr, f }, frameSig) => {
      previous = readFrame(fr, f, frameSig, previous);
      return previous;
    });

    for (let i = 0; i < cells; i++) {
      if (!covered[i]) {
        groundM[i] = 0;
        crestM[i] = 0;
        continue;
      }
      const gCenter = Number.isFinite(staticGroundM[i]!)
        ? staticGroundM[i]!
        : Number.isFinite(firstLiftGroundM[i]!)
          ? firstLiftGroundM[i]!
          : 0;
      groundM[i] = gCenter;
      if (!Number.isFinite(crestM[i]!) || crestM[i]! < gCenter) crestM[i] = gCenter;
      if (opts.landMask) {
        const r = (i / columns) | 0, c = i - r * columns;
        land[i] = opts.landMask(lats[i]!, lons[i]!, colNx[c]!, rowNy[r]!) ? 1 : 0;
      } else if (lclLandHint[i] || gCenter > CLOUD_LAND_MIN_M * 0.5) {
        land[i] = 1;
      }
    }

    return { ...baseLattice, metricBasis };
  } finally {
    releaseAlloc?.();
  }
}
