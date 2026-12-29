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
  decodeLift, decodeTileMask, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE,
  fieldKind, fieldLayout, fieldLevelOffsets, fromBytePlanes, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE,
  LIFT_VALUE_OFFSET, liftOverviewLayout, OVERVIEW_TERRAIN_CREST_SHIFT, OVERVIEW_TERRAIN_CREST_STEP_M, OVERVIEW_TERRAIN_FIELD,
  overviewChunkId, overviewStatus, overviewU, overviewV,
  planarChunks, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT, STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT,
  validateOverviewMode, WIND_INDEX_ENTRIES, WIND_LIFT_MODE, WIND_OVERVIEW_TILE_SIZE, WIND_SPAN_MAX_TILES,
  windOverviewLayout, type TileMask, type WindFrame
} from '@av/contracts/wind-data';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import { createRegularGridDaylightTester, DEFAULT_HORIZON_DEG, solarPosition } from '@av/solar';
import type { XcAirspaceIndex } from './airspace.ts';
import type { RouteFrameCapture } from './capture-route.ts';
import { MAX_ALOFT_WIND_CEILING_MPS } from './polar.ts';
import {
  EMPTY_SAMPLE, routeInputs, ROUTE_FIELDS, WIND_500M_AGL_MODE,
  type FootprintSample, type Lift, type PooledScalar, type RouteField, type RouteScalar, type Wind
} from './route-inputs.ts';
import type { XcFrameMeta } from './solar-day.ts';

/** Matches `polar.minClearanceM` so only cumulus bases below minimum crest clearance trigger hard ridge-shrouding hazards. */
const LOW_CLOUD_CLEARANCE_M = 350;
/** Severe route-blocking thresholds painted as `XC_FRAME_HAZARD` (aligned with Stars v19 `extremeAloftKmh`). */
const SEVERE_RAIN_MM_H = 4;
const SEVERE_WIND_KMH = STAR_RATING_PARAMETERS.extremeAloftKmh;
/** Bit 0: heavy rain (>= 4 mm/h), severe 10 m gusts (>= 60 km/h), or aloft gales (> max polar 1.5x trim, 75 km/h), shown near flyable XC corridors. */
export const XC_SEVERE_ROUTE = 1;
/** Bit 1: active storm (`precip.storm >= 1`), shown anywhere in daylight. */
export const XC_SEVERE_STORM = 2;
/** Per-cell-frame hazard cause bitmask populated on windowed lattices for `unflyableDetail` classification. */
export const XC_HAZ_STORM = 1;
export const XC_HAZ_RAIN = 2;
export const XC_HAZ_LOW_CLOUD = 4;
export const XC_HAZ_GUST = 8;
export const XC_HAZ_WIND_ALOFT = 16;
export const XC_HAZ_STAR = 32;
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
  /** Optional per-cell-frame cause bitmask (`XC_HAZ_*`), populated on windowed `/route-estimate` lattices. */
  readonly hazardMask?: Uint8Array;
  /** `1` where `hazard` comes solely from non-extreme model wind/gust thresholds (no storm, heavy rain, or low-cloud shrouding). */
  readonly windOnlyHazard?: Uint8Array;
  /** `0.25 m/s`-quantized `max(speed500m, speedTop)` per frame-cell so directional shear cannot hide behind a vector-mean BL wind. */
  readonly windLayerQ?: Uint8Array;
  /** `0.25 m/s`-quantized 10 m surface gust speed per frame-cell, enforced against the polar ceiling at terminal launch and goal landings. */
  readonly windTermQ?: Uint8Array;
  /** Bitmask (`XC_SEVERE_ROUTE | XC_SEVERE_STORM`) for daylight cells with genuinely severe weather; omits low-cloud shrouding and non-extreme wind. */
  readonly severeHazard?: Uint8Array;
  /** `1` where `severeHazard` is `0` and `unavailable` is `1` (missing/unavailable forecast inputs). */
  readonly severeUnavailable?: Uint8Array;
  /** `1` where critical meteorological or hazard inputs are missing or `STATUS_UNAVAILABLE`. */
  readonly unavailable: Uint8Array;
  readonly daylight: Uint8Array;
  /** Optional OpenAIP controlled/no-go airspace index enforcing airport CTR avoidance and CTA/TMA ceiling caps. */
  readonly airspace?: XcAirspaceIndex;
  /** Optional precomputed legal per-cell airspace ceiling (m MSL) from `prepareSolvedLattice`. */
  readonly airCapM?: Float32Array;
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
        rowDx = Math.max(50, d);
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

const isKnown = (st: number): boolean => st === STATUS_VALID || st === STATUS_NO_LIFT;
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

// Inland windows read `star-rating` and `wind-gust-10m` at coarse strides (`stride <= 4`, within `FLOOR_CELLS`).
// Known v6 wire-format limit: a coarse `wind-gust-10m` cell has one uint16 + 2-bit status, so if an extreme gust and
// `STATUS_UNAVAILABLE` coexist in the same coarse block, conservative unavailability writes `STATUS_UNAVAILABLE` (value 0);
// XC still blocks safely via `unavailable = 1`, while `severeHazard` downgrades to `severeUnavailable` unless another field is severe.
const EDGE_HAZ: ReadonlySet<string> = new Set(['star-rating', 'wind-gust-10m']);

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
  readonly capture?: RouteFrameCapture;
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

function spanGroups(ids: Iterable<number>, maxTiles = WIND_SPAN_MAX_TILES, gap = 32): ChunkSpan[] {
  const sorted = [...new Set(ids)].filter(id => id >= 0).sort((a, b) => a - b), spans: ChunkSpan[] = [];
  for (const id of sorted) {
    const prev = spans.at(-1);
    if (prev && Math.floor(id / WIND_INDEX_ENTRIES) === Math.floor(prev.start / WIND_INDEX_ENTRIES)
      && id - (prev.start + prev.count) <= gap && id - prev.start + 1 <= maxTiles) {
      spans[spans.length - 1] = { start: prev.start, count: id - prev.start + 1 };
    } else spans.push({ start: id, count: 1 });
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

function winSlots(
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

const CREST_SH = OVERVIEW_TERRAIN_CREST_SHIFT, CREST_STEP = OVERVIEW_TERRAIN_CREST_STEP_M;
const CL_MASK = CLOUD_TIER_MASK, CL_SH = CLOUD_TIER_SHIFT;
const PR_MASK = PRECIP_STORM_MASK, PR_SH = PRECIP_STORM_SHIFT;

/** Pools a scalar field across native footprint `[nx0..nx1] x [ny0..ny1]`, retaining valid extrema, enum maxima, and missing status. */
function poolFootprint(
  f: FieldDecodedLevel | RouteScalar | PooledScalar | undefined, cell: number,
  nx0: number, nx1: number, ny0: number, ny1: number, cx: number, cy: number, lclTerr?: FieldDecodedLevel
): FootprintSample {
  if (!f) return EMPTY_SAMPLE;
  if ('sample' in f) return f.sample(cell);
  const [cVal, cFl] = decodeField(f, 'code' in f ? f.code(cell)
    : fieldCode(f, clampIdx(Math.floor(cx / f.stride), f.width - 1), clampIdx(Math.floor(cy / f.stride), f.height - 1)));
  const cSt = cFl & STATUS_MASK;
  let val = cSt === STATUS_VALID ? cVal : null, max = val, min = val, minClr: number | null = null;
  let crest = val !== null ? val + ((cFl >> CREST_SH) & 0x3f) * CREST_STEP : null;
  let ok = cSt === STATUS_VALID, noLift = cSt === STATUS_NO_LIFT, unav = cSt === STATUS_UNAVAILABLE, out = cSt === STATUS_OUTSIDE;
  let orFl = cFl & ~STATUS_MASK, tier = isKnown(cSt) ? ((cFl & CL_MASK) >> CL_SH) : 0;
  let haz15 = (cFl >> STAR_HAZARD_SHIFT) & 0x0f, storm = (cFl & PR_MASK) >> PR_SH;

  if (!('code' in f) && (nx1 > nx0 || ny1 > ny0)) {
    const lx0 = clampIdx(Math.floor(nx0 / f.stride), f.width - 1), lx1 = Math.min(f.width - 1, Math.max(lx0, Math.floor(nx1 / f.stride)));
    const ly0 = clampIdx(Math.floor(ny0 / f.stride), f.height - 1), ly1 = Math.min(f.height - 1, Math.max(ly0, Math.floor(ny1 / f.stride)));
    let sum = 0, cnt = 0, allC = -Infinity, allV = 0, allClr = Infinity, allMiss = false;
    let cuSum = 0, cuCnt = 0, cuC = -Infinity, cuV = 0, cuClr = Infinity, cuMiss = false;
    for (let ly = ly0; ly <= ly1; ly++) for (let lx = lx0; lx <= lx1; lx++) {
      const [v, fl] = decodeField(f, fieldCode(f, lx, ly)), st = fl & STATUS_MASK;
      if (st === STATUS_VALID) {
        ok = true;
        if (v !== null) {
          sum += v; cnt++;
          if (max === null || v > max) max = v;
          const vc = v + ((fl >> CREST_SH) & 0x3f) * CREST_STEP;
          if (crest === null || vc > crest) crest = vc;
          if (min === null || v < min) min = v;
          if (lclTerr) {
            const tx = lclTerr.stride === f.stride ? Math.min(lclTerr.width - 1, lx) : clampIdx(Math.floor(lx * f.stride / lclTerr.stride), lclTerr.width - 1);
            const ty = lclTerr.stride === f.stride ? Math.min(lclTerr.height - 1, ly) : clampIdx(Math.floor(ly * f.stride / lclTerr.stride), lclTerr.height - 1);
            const [tv, tfl] = decodeField(lclTerr, fieldCode(lclTerr, tx, ty));
            const pxC = (tfl & STATUS_MASK) === STATUS_VALID && tv !== null ? tv + ((tfl >> CREST_SH) & 0x3f) * CREST_STEP : NaN;
            if (Number.isFinite(pxC)) {
              const clr = v - pxC;
              if (clr < allClr) allClr = clr;
              if (pxC > allC || (pxC === allC && v < allV)) { allC = pxC; allV = v; }
            } else allMiss = true;
            if (((fl & CL_MASK) >> CL_SH) >= CLOUD_CUMULUS) {
              cuSum += v; cuCnt++;
              if (Number.isFinite(pxC)) {
                const clr = v - pxC;
                if (clr < cuClr) cuClr = clr;
                if (pxC > cuC || (pxC === cuC && v < cuV)) { cuC = pxC; cuV = v; }
              } else cuMiss = true;
            }
          }
        }
      } else if (st === STATUS_NO_LIFT) noLift = true;
      else if (st === STATUS_UNAVAILABLE) unav = true;
      else out = true;
      orFl |= fl & ~STATUS_MASK;
      if (isKnown(st)) tier = Math.max(tier, (fl & CL_MASK) >> CL_SH);
      haz15 = Math.max(haz15, (fl >> STAR_HAZARD_SHIFT) & 0x0f);
      storm = Math.max(storm, (fl & PR_MASK) >> PR_SH);
    }
    if (lclTerr && cnt > 0) {
      if (cuCnt > 0) {
        val = Number.isFinite(cuC) ? cuV : cuSum / cuCnt;
        minClr = cuMiss || !Number.isFinite(cuClr) ? null : Math.fround(cuClr);
      } else {
        val = Number.isFinite(allC) ? allV : sum / cnt;
        minClr = allMiss || !Number.isFinite(allClr) ? null : Math.fround(allClr);
      }
    } else if (val === null && cnt > 0) val = sum / cnt;
  }
  const st = unav ? STATUS_UNAVAILABLE : ok ? STATUS_VALID : noLift ? STATUS_NO_LIFT : out ? STATUS_OUTSIDE : STATUS_UNAVAILABLE;
  return { val, max, crest, min, minClr, st, cFl, orFl, tier, haz15, storm, noLift };
}

/** Populates per-frame daylight via exact separable `@av/solar` on regular lat/lon grids and edge-spanning `sin(elevation)` bilinear interpolation on projected grids. */
function fillLatticeDaylight(
  { columns, rows, lats, lons, frames, daylight }: XcLattice,
  nativeGrid: Grid, xcStride: number, colNx: Float64Array, rowNy: Float64Array
): void {
  const F = frames.length, cells = columns * rows;
  if (nativeGrid.kind === 'regular-latlon') {
    const lat0 = nativeGrid.lat0 + rowNy[0]! * nativeGrid.dy, lon0 = nativeGrid.lon0 + colNx[0]! * nativeGrid.dx;
    const dx = nativeGrid.dx * xcStride, dy = nativeGrid.dy * xcStride;
    const rOk = Uint8Array.from({ length: rows }, (_, r) => Math.abs((lat0 + r * dy) - lats[r * columns]!) <= 1e-9 ? 1 : 0);
    const cOk = Uint8Array.from({ length: columns }, (_, c) => Math.abs(lonNear((lon0 + c * dx) - lons[c]!, 0)) <= 1e-9 ? 1 : 0);
    const grid = { kind: 'regular-latlon' as const, width: columns, height: rows, lat0, lon0, dx, dy };
    for (let f = 0; f < F; f++) {
      const ms = frames[f]!.validMs;
      if (!Number.isFinite(ms)) continue;
      const isDay = createRegularGridDaylightTester(grid, [ms]), off = f * cells;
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
  const span = (len: number, n: number) => Int32Array.from({ length: n }, (_, s) => (n > 1 ? Math.round((s * (len - 1)) / (n - 1)) : 0));
  const sR = span(rows, sunR), sC = span(columns, sunC);
  const sinH = Math.sin(DEFAULT_HORIZON_DEG * RAD);
  for (let f = 0; f < F; f++) {
    const ms = frames[f]!.validMs;
    if (!Number.isFinite(ms)) continue;
    const off = f * cells;
    for (let sr = 0; sr < sunR; sr++) for (let sc = 0; sc < sunC; sc++) {
      const i = sR[sr]! * columns + sC[sc]!;
      sun[sr * sunC + sc] = Math.sin(solarPosition(lats[i]!, lonNear(lons[i]!, 0), ms).elevationDeg * RAD);
    }
    for (let r = 0, sr = 0; r < rows; r++) {
      while (sr + 1 < sunR - 1 && sR[sr + 1]! <= r) sr++;
      const sr1 = Math.min(sunR - 1, sr + 1), wy = sR[sr1]! > sR[sr]! ? (r - sR[sr]!) / (sR[sr1]! - sR[sr]!) : 0;
      const r0 = sr * sunC, r1 = sr1 * sunC, base = off + r * columns;
      for (let c = 0, sc = 0; c < columns; c++) {
        while (sc + 1 < sunC - 1 && sC[sc + 1]! <= c) sc++;
        const sc1 = Math.min(sunC - 1, sc + 1), wx = sC[sc1]! > sC[sc]! ? (c - sC[sc]!) / (sC[sc1]! - sC[sc]!) : 0;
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
  const { model = 'synthetic', buildId = 'build', localSolarDate = '1970-01-01', nativeGrid: natG, fineGrid: fineG, frames, provider, signal } = opts;
  const F = frames.length, targetStepM = opts.targetStepM ?? ROUTE_STEP_M;
  const nativeStepM = Math.max(500, gridSpacingM(natG)), fineStepM = Math.max(200, gridSpacingM(fineG));
  const { stride: xcStride, width: totalCols, height: totalRows, cellBytes } = routeGrid(natG, targetStepM);
  const natGeom = prepareGridGeometry(natG);
  const fineK = fineG.width / natG.width, fineKy = fineG.height / natG.height, centerHalf = (xcStride - 1) * 0.5;

  let c0 = 0, r0 = 0, columns = totalCols, rows = totalRows;
  let wrapLongitude = natG.wrapLongitude && totalCols * xcStride >= natG.width, refLon = 0;

  if (opts.window) {
    const { lat, lon, radiusM } = opts.window;
    refLon = lon;
    const at = natGeom.geographicToGrid(lat, lon);
    if (!at) throw new RangeError('Window origin outside projection');
    const gx = natG.wrapLongitude ? ((at.x % natG.width) + natG.width) % natG.width : at.x;
    const cCol = Math.round((gx - centerHalf) / xcStride), cRow = Math.round((at.y - centerHalf) / xcStride);
    const cosLat = natG.kind === 'regular-latlon' ? Math.max(0.18, Math.cos(lat * RAD)) : 1;
    const radR = Math.max(4, Math.ceil(radiusM / (nativeStepM * xcStride)));
    const radC = Math.max(4, Math.ceil(radiusM / (nativeStepM * cosLat * xcStride)));
    const rMin = Math.max(0, cRow - radR), rMax = Math.min(totalRows - 1, cRow + radR);
    r0 = rMin; rows = Math.max(2, rMax - rMin + 1);
    if (natG.wrapLongitude) {
      if (2 * radC + 1 >= totalCols) { c0 = 0; columns = totalCols; wrapLongitude = true; }
      else { c0 = cCol - radC; columns = 2 * radC + 1; wrapLongitude = false; }
    } else {
      const cMin = Math.max(0, cCol - radC), cMax = Math.min(totalCols - 1, cCol + radC);
      c0 = cMin; columns = Math.max(2, cMax - cMin + 1); wrapLongitude = false;
    }
  }

  const w = natG.width, rem = w - (totalCols - 1) * xcStride, uPrev = (totalCols - 2) * xcStride;
  const projectToLattice = (lat: number, lon: number): { readonly fx: number; readonly fy: number } | null => {
    const g = natGeom.geographicToGrid(lat, lon);
    if (!g) return null;
    if (natG.wrapLongitude && rem > 0) {
      const u = (((g.x - centerHalf) % w) + w) % w;
      let fx = u <= uPrev ? u / xcStride : totalCols - 2 + (u - uPrev) / (0.5 * (xcStride + rem));
      if (!wrapLongitude) fx = columns * 0.5 + ((((fx - c0 + (totalCols - columns) * 0.5) % totalCols) + totalCols) % totalCols) - totalCols * 0.5;
      return { fx, fy: (g.y - (r0 * xcStride + centerHalf)) / xcStride };
    }
    let gx = g.x;
    if (natG.wrapLongitude) {
      const refGx = (c0 + columns * 0.5) * xcStride + centerHalf;
      gx = refGx + ((((gx - refGx + w / 2) % w) + w) % w) - w / 2;
    }
    return { fx: (gx - (c0 * xcStride + centerHalf)) / xcStride, fy: (g.y - (r0 * xcStride + centerHalf)) / xcStride };
  };

  const full = !opts.window;
  const cells = columns * rows;
  // Coordinates and metric basis, ground and masks, then four fields and eight (nine windowed) flags/quantized bytes per frame.
  const active = Math.min(F, opts.frameConcurrency ?? 4);
  const estBytes = cells * (32 + 19 + 2 * active + F * (16 + (full ? 8 : 9)))
    + (columns + rows) * (20 + 12 * active) + 4 * (rows + Math.min(columns, 120) * Math.min(rows, 60));
  const releaseAlloc = opts.onAllocateBytes?.(estBytes);
  try {
    const mkAxis = (n: number, base: number, mod: number, lim: number) => {
      const a0 = new Int32Array(n), a1 = new Int32Array(n), ac = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const idx = mod > 0 ? (((base + i) % mod) + mod) % mod : base + i;
        const v0 = Math.min(lim - 1, idx * xcStride), v1 = Math.max(v0, Math.min(lim - 1, idx * xcStride + xcStride - 1));
        a0[i] = v0; a1[i] = v1; ac[i] = 0.5 * (v0 + v1);
      }
      return [a0, a1, ac] as const;
    };
    const [colNx0, colNx1, colNx] = mkAxis(columns, c0, natG.wrapLongitude ? totalCols : 0, natG.width);
    const [rowNy0, rowNy1, rowNy] = mkAxis(rows, r0, 0, natG.height);

    const lats = new Float64Array(cells), lons = new Float64Array(cells);
    for (let r = 0; r < rows; r++) {
      const ny = rowNy[r]!;
      for (let c = 0; c < columns; c++) {
        const nx = colNx[c]!, pt = natGeom.gridToGeographic(nx, ny) ?? { lat: 0, lon: 0 }, idx = r * columns + c;
        lats[idx] = pt.lat;
        lons[idx] = opts.window ? lonNear(pt.lon, refLon) : natG.kind === 'regular-latlon' ? natG.lon0 + nx * natG.dx : pt.lon;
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
    const hazardMask = full ? undefined : new Uint8Array(F * cells);
    const windLayerQ = new Uint8Array(F * cells), windTermQ = new Uint8Array(F * cells);
    const severeHazard = new Uint8Array(F * cells), severeUnavailable = new Uint8Array(F * cells);
    const unavailable = new Uint8Array(F * cells), daylight = new Uint8Array(F * cells);

    const baseLattice: XcLattice = {
      model, buildId, localSolarDate, columns, rows, dxM, dyM, rowInvDx, wrapLongitude, frames,
      lats, lons, groundM, crestM, covered, land, ceilingM, climbMps, windU, windV,
      hazard, ...(hazardMask ? { hazardMask } : {}), windOnlyHazard, windLayerQ, windTermQ, severeHazard, severeUnavailable, unavailable, daylight, projectToLattice,
      ...(opts.airspace ? { airspace: opts.airspace } : {})
    };
    let metricBasis: GridMetricBasis;
    if (natG.kind === 'regular-latlon') {
      const dFxEast = new Float32Array(cells), dFyEast = new Float32Array(cells);
      const dFxNorth = new Float32Array(cells), dFyNorth = new Float32Array(cells);
      const invDx = 1 / (natG.dx * xcStride * METRES_PER_DEGREE);
      dFyNorth.fill(1 / (natG.dy * xcStride * METRES_PER_DEGREE));
      for (let r = 0; r < rows; r++) dFxEast.fill(invDx / Math.max(0.05, Math.cos(lats[r * columns]! * RAD)), r * columns, (r + 1) * columns);
      metricBasis = { dFxEast, dFyEast, dFxNorth, dFyNorth };
    } else {
      metricBasis = getLatticeMetricBasis(baseLattice);
    }

    if (!F) {
      groundM.fill(0);
      crestM.fill(0);
      return { ...baseLattice, metricBasis };
    }

    fillLatticeDaylight(baseLattice, natG, xcStride, colNx, rowNy);

    const capture = full && targetStepM === ROUTE_STEP_M ? opts.capture : undefined;
    const read = !full && targetStepM === ROUTE_STEP_M ? await opts.readRouteWindow?.(
      colNx0.map(x => Math.floor(x / xcStride)), rowNy0.map(y => Math.floor(y / xcStride))
    ) : undefined;
    const decode = async (frame: number) => {
      const bytes = await read!(frame);
      if (bytes.length !== cells * cellBytes) throw new InvalidRouteWeather('Incomplete route weather window');
      return routeInputs(bytes, cellBytes);
    };
    let initial = read ? await decode(0) : undefined;
    const firstFrame = read ? undefined : await provider.readFrame(frames[0]!.id, signal);
    const liftS = firstFrame
      ? chooseStride(firstFrame.lift.map(l => l.stride), fineStepM, Math.min(targetStepM, Math.max(1500, fineStepM * 2))) : 0;
    const ovS = (firstFrame?.overview ?? []).map(o => o.stride);
    const windS = ovS.length ? chooseStride(ovS, nativeStepM, targetStepM) : 0;
    const gap = full ? WIND_INDEX_ENTRIES : 2, maxSpan = full ? WIND_INDEX_ENTRIES : WIND_SPAN_MAX_TILES;
    const fConc = opts.fieldConcurrency ?? (full ? 3 : 2);
    const reqCape = !!read || Boolean(opts.expectCape) || (firstFrame?.fields ?? []).some(fd => fd.layer === 'cape-jkg');
    const gustLim = opts.gustHazardKmh ?? STAR_RATING_PARAMETERS.gustHazardKmh;
    const rainLim = STAR_RATING_PARAMETERS.rainHazardMmPerHour, moistLim = STAR_RATING_PARAMETERS.stormMoistRainMmPerHour;

    const loadLvl = async (
      frame: WindFrame, fd: NonNullable<WindFrame['fields']>[number], force1: boolean, fSig: AbortSignal | undefined
    ): Promise<FieldDecodedLevel> => {
      const tS = force1 ? 1 : chooseStride(fd.levels.map(l => l.stride), nativeStepM, targetStepM);
      const eIdx = fd.levels.findIndex(l => l.stride === tS), lIdx = eIdx >= 0 ? eIdx : 0, lvl = fd.levels[lIdx]!;
      const offs = fieldLevelOffsets(natG, fd.levels), base = offs[lIdx]!, cnt = offs[lIdx + 1]! - base;
      const lay = fieldLayout(natG, lvl.stride, cnt), mask = decodeTileMask(lvl.mask, lay.total);
      let want: Set<number>;
      if (full) {
        want = new Set<number>();
        for (let s = 0; s < cnt; s++) want.add(base + s);
      } else want = winSlots(colNx0, colNx1, rowNy0, rowNy1, lvl.stride, lay.width, lay.height, lay.columns, FIELD_TILE_SIZE, mask, base);
      const sp = want.size ? spanGroups(want, maxSpan, gap) : [];
      const chunks = sp.length ? await provider.readSpans(frame, fieldKind(fd.layer), fd.shards, FIELD_CHUNK_BYTES, sp, fSig) : new Map<number, Uint8Array>();
      return { scale: fd.scale, offset: fd.offset, stride: lvl.stride, width: lay.width, height: lay.height, columns: lay.columns, mask, baseChunk: base, chunks, cache: new Map() };
    };

    const sGnd = new Float32Array(cells).fill(NaN), lGnd0 = new Float32Array(cells).fill(NaN), lclLand = new Uint8Array(cells);
    const terrFd = firstFrame && terrainField(firstFrame);
    const staticTerr = firstFrame && terrFd ? await loadLvl(firstFrame, terrFd, true, signal) : undefined;
    const terrain = initial?.terrain ?? staticTerr;
    if (terrain) {
      for (let r = 0; r < rows; r++) {
        const ny0 = rowNy0[r]!, ny1 = rowNy1[r]!, ny = rowNy[r]!;
        for (let c = 0; c < columns; c++) {
          const cell = r * columns + c, ts = poolFootprint(terrain, cell, colNx0[c]!, colNx1[c]!, ny0, ny1, colNx[c]!, ny);
          if (ts.st === STATUS_VALID && ts.val !== null) sGnd[cell] = groundM[cell] = crestM[cell] = ts.val;
          const top = ts.crest ?? ts.max;
          if (top !== null && top > crestM[cell]!) crestM[cell] = top;
        }
      }
    }

    const mapInputs = async (fr: XcFrameMeta, f: number, fSig: AbortSignal) => {
      const frame = f === 0 ? firstFrame! : await provider.readFrame(fr.id, fSig), planar = planarChunks(frame);
      const lLvl = frame.lift.find(l => l.stride === liftS) ?? frame.lift[0]!;
      const lLay = liftOverviewLayout(fineG, lLvl.stride);
      const lMask = decodeTileMask(lLvl.stride === 2 ? frame.fineMask : lLvl.mask, lLay.total);
      const mkFine = (n0: Int32Array, n1: Int32Array, nc: Float64Array, k: number, gMax: number, lMax: number) => {
        const len = n0.length, b0 = new Int32Array(len), b1 = new Int32Array(len), bc = new Int32Array(len);
        for (let i = 0; i < len; i++) {
          const f0 = Math.min(gMax - 1, Math.max(0, Math.floor(n0[i]! * k)));
          const f1 = Math.min(gMax - 1, Math.max(f0, Math.ceil((n1[i]! + 1) * k) - 1));
          const fc = Math.min(gMax - 1, Math.max(0, Math.round(nc[i]! * k)));
          b0[i] = Math.min(lMax - 1, Math.floor(f0 / lLvl.stride));
          b1[i] = Math.min(lMax - 1, Math.floor(f1 / lLvl.stride));
          bc[i] = Math.min(lMax - 1, Math.floor(fc / lLvl.stride));
        }
        return [b0, b1, bc] as const;
      };
      const [cLx0, cLx1, cLxC] = mkFine(colNx0, colNx1, colNx, fineK, fineG.width, lLay.width);
      const [cLy0, cLy1, cLyC] = mkFine(rowNy0, rowNy1, rowNy, fineKy, fineG.height, lLay.height);
      const lTs = LIFT_OVERVIEW_TILE_SIZE, lCb = LIFT_OVERVIEW_CELL_BYTES, wTs = WIND_OVERVIEW_TILE_SIZE;
      let lWant: Set<number>;
      if (full) {
        lWant = new Set<number>();
        for (let s = 0, cnt = lMask?.count ?? lLay.total; s < cnt; s++) lWant.add(s);
      } else lWant = winSlots(cLx0, cLx1, cLy0, cLy1, 1, lLay.width, lLay.height, lLay.columns, lTs, lMask, 0);
      if (!lWant.size) return;

      const lChunks = await provider.readSpans(frame, `lift-${lLvl.stride}`, lLvl.shards, lLay.chunkBytes, spanGroups(lWant, maxSpan, gap), fSig);
      const lCache = new Map<number, DataView>();
      const getLift = (lx: number, ly: number): [number, number, number] => {
        const log = Math.floor(ly / lTs) * lLay.columns + Math.floor(lx / lTs), slot = lMask ? lMask.slot(log) : log;
        if (slot < 0) return [0, 0, STATUS_OUTSIDE];
        let v = lCache.get(slot);
        if (!v) {
          const raw = lChunks.get(slot);
          if (!raw) return [0, 0, STATUS_UNAVAILABLE];
          const b = planar ? fromBytePlanes(raw, lCb) : raw;
          v = new DataView(b.buffer, b.byteOffset, b.byteLength);
          lCache.set(slot, v);
        }
        const pos = ((ly % lTs) * lTs + (lx % lTs)) * lCb, st = v.getUint8(pos + 4) & STATUS_MASK;
        return isKnown(st) ? [decodeLift(v.getUint16(pos, true)), decodeLift(v.getUint16(pos + 2, true)), st] : [0, 0, st];
      };

      let wLay: ReturnType<typeof windOverviewLayout> | null = null, wChunks: ReadonlyMap<number, Uint8Array> | null = null;
      const wCache = new Map<number, DataView>();
      const wLvl = windS ? frame.overview?.find(o => o.stride === windS) ?? frame.overview?.[0] : undefined;
      if (wLvl) {
        wLay = windOverviewLayout(natG, wLvl.stride, frame.version);
        const wCols = Math.ceil(wLay.width / wTs), wWant = new Set<number>();
        if (full) {
          for (let t = 0; t < wLay.tiles; t++) { wWant.add(overviewChunkId(WIND_500M_AGL_MODE, t, wLay.tiles)); wWant.add(overviewChunkId(WIND_LIFT_MODE, t, wLay.tiles)); }
        } else {
          for (let r = 0; r < rows; r++) {
            const rb = Math.floor(Math.min(wLay.height - 1, Math.floor(rowNy[r]! / wLvl.stride)) / wTs) * wCols;
            for (let c = 0; c < columns; c++) {
              const wt = rb + Math.floor(Math.min(wLay.width - 1, Math.floor(colNx[c]! / wLvl.stride)) / wTs);
              wWant.add(overviewChunkId(WIND_500M_AGL_MODE, wt, wLay.tiles)); wWant.add(overviewChunkId(WIND_LIFT_MODE, wt, wLay.tiles));
            }
          }
        }
        wChunks = await provider.readSpans(frame, `overview-${wLvl.stride}`, wLvl.shards, wLay.chunkBytes, spanGroups(wWant, maxSpan, gap), fSig);
      }

      const fMap = new Map<RouteField, FieldDecodedLevel>();
      const fList = (frame.fields ?? []).filter((fd): fd is NonNullable<WindFrame['fields']>[number] & { layer: RouteField } =>
        (ROUTE_FIELDS as readonly string[]).includes(fd.layer)
      );
      const out = (x: number, y: number) => getLift(x, y)[2] === STATUS_OUTSIDE;
      const edge = (c: number, r: number) => out(cLx0[c]!, cLy0[r]!) || out(cLx1[c]!, cLy0[r]!)
        || out(cLx0[c]!, cLy1[r]!) || out(cLx1[c]!, cLy1[r]!);
      let atEdge = full;
      for (let r = 0; r < rows && !atEdge; r++) for (let c = 0; c < columns; c++) if (edge(c, r)) { atEdge = true; break; }
      await runBounded(fList, fConc, fSig, async (fd, s) => {
        fMap.set(fd.layer, await loadLvl(frame, fd, fd.layer === 'precip-rate' || fd.layer === 'surface-lcl-msl' || (atEdge && EDGE_HAZ.has(fd.layer)), s));
      });

      const interior = capture && xcStride > 1 ? new Map<RouteField, FieldDecodedLevel>() : undefined;
      let failure: Error | undefined;
      if (interior) {
        try {
          await runBounded(fList.filter(fd => EDGE_HAZ.has(fd.layer)), fConc, fSig, async (fd, s) => {
            interior.set(fd.layer, await loadLvl(frame, fd, false, s));
          });
        } catch (err) {
          fSig.throwIfAborted();
          failure = err instanceof Error ? err : new Error('Failed to read route weather', { cause: err });
        }
      }

      const wCols = wLay ? Math.ceil(wLay.width / wTs) : 0;
      const readWind = (mode: number, wTile: number, wCell: number): [number, number, number] => {
        if (!wLay || !wChunks) return [0, 0, STATUS_UNAVAILABLE];
        const cid = overviewChunkId(mode, wTile, wLay.tiles);
        let wv = wCache.get(cid);
        if (!wv) {
          const raw = wChunks.get(cid);
          if (!raw) return [0, 0, STATUS_UNAVAILABLE];
          wv = validateOverviewMode(raw); wCache.set(cid, wv);
        }
        const st = overviewStatus(wv, wCell);
        return st === STATUS_VALID ? [overviewU(wv, wCell), overviewV(wv, wCell), STATUS_VALID] : [0, 0, st];
      };

      const lift = (_cell: number, c: number, r: number): Lift | undefined => {
        const lx0 = cLx0[c]!, lx1 = cLx1[c]!, ly0 = cLy0[r]!, ly1 = cLy1[r]!;
        const [msl, agl, st] = getLift(cLxC[c]!, cLyC[r]!);
        let miss = st === STATUS_UNAVAILABLE, maxG = isKnown(st) ? msl - agl : -Infinity;
        if (lx1 > lx0 || ly1 > ly0) {
          if (xcStride > 1) {
            let valid = 0, noLift = 0, bM = 0, bA = 0, bG = -Infinity, nlM = 0, nlA = 0, nlG = -Infinity;
            for (let y = ly0; y <= ly1; y++) for (let x = lx0; x <= lx1; x++) {
              const [m, a, s] = getLift(x, y);
              if (s === STATUS_UNAVAILABLE) miss = true;
              else if (s === STATUS_VALID) {
                const g = m - a;
                if (g > maxG) maxG = g;
                valid++;
                if (g > bG || (g === bG && m < bM)) { bG = g; bM = m; bA = a; }
              } else if (s === STATUS_NO_LIFT) {
                const g = m - a;
                if (g > maxG) maxG = g;
                noLift++;
                if (g > nlG) { nlG = g; nlM = m; nlA = a; }
              }
            }
            if (!miss && maxG === -Infinity) return;
            if (st === STATUS_OUTSIDE) return [msl, agl, st, maxG, miss];
            if (valid > 0 && valid >= noLift) return [bM, bA, STATUS_VALID, maxG, miss];
            if (noLift > 0) {
              const g = st === STATUS_NO_LIFT || st === STATUS_VALID ? msl - agl : nlG;
              return g >= -LIFT_VALUE_OFFSET && g <= 0xffff - LIFT_VALUE_OFFSET
                ? [g, 0, STATUS_NO_LIFT, maxG, miss] : [nlM, nlA, STATUS_NO_LIFT, maxG, miss];
            }
            return [msl, agl, st, maxG, miss];
          }
          for (let y = ly0; y <= ly1; y++) for (let x = lx0; x <= lx1; x++) {
            const [m, a, s] = getLift(x, y);
            if (s === STATUS_UNAVAILABLE) miss = true; else if (isKnown(s)) maxG = Math.max(maxG, m - a);
          }
        }
        if (!miss && maxG === -Infinity) return;
        return [msl, agl, st, maxG, miss];
      };
      const wind = (_cell: number, mode: number, nx: number, ny: number): Wind => {
        if (!wLay || !wLvl) return [0, 0, STATUS_UNAVAILABLE];
        const wx = Math.min(wLay.width - 1, Math.floor(nx / wLvl.stride)), wy = Math.min(wLay.height - 1, Math.floor(ny / wLvl.stride));
        return readWind(mode, Math.floor(wy / wTs) * wCols + Math.floor(wx / wTs), (wy % wTs) * wTs + (wx % wTs));
      };
      return { frame, fields: fMap, lift, wind, interior, failure, edge };
    };

    const radR = Math.max(1, Math.ceil(21_000 / Math.max(500, dyM)));
    const maxRadC = wrapLongitude ? columns >> 1 : Math.max(0, columns - 1);
    const radCAt = (r: number) => Math.min(maxRadC, Math.max(1, Math.ceil(21_000 * Math.abs(rowInvDx[r]!))));
    const cTop = !full && r0 > 0, cBot = !full && r0 + rows < totalRows;
    const cW = !full && !wrapLongitude && (natG.wrapLongitude || c0 > 0);
    const cE = !full && !wrapLongitude && (natG.wrapLongitude || c0 + columns < totalCols);

    const readFrame = async (fr: XcFrameMeta, f: number, fSig: AbortSignal, prev: Promise<void>) => {
      const inputs = read ? initial ?? await decode(f) : await mapInputs(fr, f, fSig);
      initial = undefined;
      await prev;
      fSig.throwIfAborted();
      const archive = capture?.(f, columns, cellBytes, sGnd, crestM, staticTerr, inputs && 'frame' in inputs ? inputs : undefined, fieldCode);
      if (!inputs) return archive?.save();
      const { fields } = inputs;
      const wR = fields.get('thermal-velocity'), lR = fields.get('surface-lcl-msl'), sR = fields.get('star-rating');
      const pR = fields.get('precip-rate'), gR = fields.get('wind-gust-10m'), cR = fields.get('cape-jkg');
      const fOff = f * cells, conv = new Uint8Array(cells), localHard = new Uint8Array(cells);

      for (let r = 0; r < rows; r++) {
        const ny0 = rowNy0[r]!, ny1 = rowNy1[r]!, ny = rowNy[r]!;
        const rClip = (cTop && r < radR) || (cBot && r >= rows - radR), rRadC = cW || cE ? radCAt(r) : 0;
        for (let c = 0; c < columns; c++) {
          const cell = r * columns + c, fc = fOff + cell, nx0 = colNx0[c]!, nx1 = colNx1[c]!, nx = colNx[c]!;
          const lift = inputs.lift(cell, c, r);
          if (!lift) continue;
          const [mslVal, cAgl, cLiftSt, maxFineG, missing] = lift;
          if (!Number.isFinite(lGnd0[cell]!) && isKnown(cLiftSt)) lGnd0[cell] = mslVal - cAgl;
          const aglVal = cLiftSt === STATUS_VALID ? cAgl : 0, mslSt = missing ? STATUS_UNAVAILABLE : cLiftSt;
          archive?.write?.(cell, lift, nx, ny, c, r);
          if (maxFineG > crestM[cell]!) crestM[cell] = maxFineG;
          const cCrest = Number.isFinite(crestM[cell]!) ? crestM[cell]! : (Number.isFinite(sGnd[cell]!) ? sGnd[cell]! : 0);

          const lcl = poolFootprint(lR, cell, nx0, nx1, ny0, ny1, nx, ny, xcStride > 1 ? staticTerr : undefined);
          const star = poolFootprint(sR, cell, nx0, nx1, ny0, ny1, nx, ny);
          const prec = poolFootprint(pR, cell, nx0, nx1, ny0, ny1, nx, ny);
          const gust = poolFootprint(gR, cell, nx0, nx1, ny0, ny1, nx, ny);
          const wStar = poolFootprint(wR, cell, nx0, nx1, ny0, ny1, nx, ny);
          const cape = reqCape ? poolFootprint(cR, cell, nx0, nx1, ny0, ny1, nx, ny) : null;
          archive?.pooled?.(cell, lcl, star, gust, wStar, prec, cape!, fld => poolFootprint(fld, cell, nx0, nx1, ny0, ny1, nx, ny));

          if (!lclLand[cell] && isKnown(lcl.cFl & STATUS_MASK) && (lcl.cFl & CLOUD_LAND) !== 0) lclLand[cell] = 1;
          const starHaz = star.noLift || star.st === STATUS_NO_LIFT || star.haz15 >= 1;
          const starMiss = (star.orFl & STAR_HAZARD_MISSING) !== 0, capeMiss = cape !== null && !isKnown(cape.st);
          const lowHills = (lcl.orFl & CLOUD_HILLS) !== 0 && (lcl.tier >= CLOUD_CUMULUS || (wStar.orFl & SUPPORT_CLOUD_CAPPED) !== 0);
          const lowByLcl = lowHills && (lcl.minClr !== null ? lcl.minClr < LOW_CLOUD_CLEARANCE_M : lcl.min !== null && lcl.min - cCrest < LOW_CLOUD_CLEARANCE_M);
          const storm = prec.storm >= 1, rain = prec.max ?? -Infinity, gustKmh = gust.max !== null ? gust.max * 3.6 : -Infinity;
          const rainHaz = rain >= rainLim, gustHaz = gustKmh >= gustLim;
          const cellHaz = starHaz || storm || rainHaz || gustHaz;
          const convPrec = storm || rainHaz
            || (rain >= moistLim && (cape === null || capeMiss || (cape.max ?? 180) >= 180 || starHaz));

          if (cLiftSt === STATUS_OUTSIDE) {
            if (convPrec) conv[cell] = 1;
            if (cellHaz || lowByLcl) {
              covered[cell] = 1;
              hazard[fc] = 1;
              if (gust.max !== null && gust.max > 0) windTermQ[fc] = Math.min(255, Math.ceil(gust.max * 4));
              if (hazardMask) {
                hazardMask[fc] = (storm ? XC_HAZ_STORM : 0) | (rainHaz ? XC_HAZ_RAIN : 0)
                  | (lowByLcl ? XC_HAZ_LOW_CLOUD : 0) | (gustHaz ? XC_HAZ_GUST : 0) | (starHaz ? XC_HAZ_STAR : 0);
              }
              localHard[cell] = 1;
              if (!isKnown(prec.st) || starMiss) conv[cell] = 1;
              const fMiss = !isKnown(prec.st) || !isKnown(gust.st) || starMiss || capeMiss;
              if (fMiss) unavailable[fc] = 1;
              if (daylight[fc]) {
                const bits = (storm ? XC_SEVERE_STORM : 0) | (rain >= SEVERE_RAIN_MM_H || gustKmh >= SEVERE_WIND_KMH ? XC_SEVERE_ROUTE : 0);
                if (bits) severeHazard[fc] = bits;
                else if (fMiss) severeUnavailable[fc] = 1;
              }
            }
            continue;
          }

          covered[cell] = 1;
          let windOk = false;
          const [u500, v500, st500] = inputs.wind(cell, WIND_500M_AGL_MODE, nx, ny);
          const [uTop, vTop, stTop] = mslSt === STATUS_VALID && (aglVal >= 650 || (xcStride > 1 && Number.isFinite(sGnd[cell]!) && mslVal - sGnd[cell]! >= 650))
            ? inputs.wind(cell, WIND_LIFT_MODE, nx, ny) : [0, 0, STATUS_NO_LIFT];
          if (st500 !== STATUS_UNAVAILABLE && stTop !== STATUS_UNAVAILABLE && (st500 === STATUS_VALID || stTop === STATUS_VALID)) {
            const both = st500 === STATUS_VALID && stTop === STATUS_VALID;
            windU[fc] = both ? 0.5 * (u500 + uTop) : st500 === STATUS_VALID ? u500 : uTop;
            windV[fc] = both ? 0.5 * (v500 + vTop) : st500 === STATUS_VALID ? v500 : vTop;
            windOk = true;
          }
          const maxLayerMps = Math.max(
            st500 === STATUS_VALID ? Math.hypot(u500, v500) : 0,
            stTop === STATUS_VALID ? Math.hypot(uTop, vTop) : 0
          );
          windLayerQ[fc] = Math.min(255, Math.ceil(maxLayerMps * 4));
          windTermQ[fc] = gust.max !== null && gust.max > 0 ? Math.min(255, Math.ceil(gust.max * 4)) : 0;

          const cloudSup = lcl.tier === CLOUD_SPREADS ? SUPPORT_OVERDEVELOPED : lcl.tier === CLOUD_CUMULUS ? SUPPORT_CUMULUS : 0;
          const wSup = (wStar.orFl & CLOUD_SUPPORT_MASK) | cloudSup;
          const miss = !windOk || !isKnown(mslSt) || !isKnown(wStar.st) || !isKnown(lcl.st)
            || !isKnown(star.st) || !isKnown(gust.st) || !isKnown(prec.st) || capeMiss || starMiss;
          let cellCeil = NaN, cellClimb = 0;
          if (!miss && daylight[fc] === 1 && mslSt === STATUS_VALID && aglVal > 0) {
            const base = cloudBaseM(lcl.st === STATUS_VALID ? lcl.val : null, wSup);
            const ceil = pilotCeiling(mslVal, base)?.m ?? null;
            if (ceil !== null) {
              cellCeil = ceil;
              const workM = ceil - cCrest;
              if (workM > 200 && wStar.st === STATUS_VALID && wStar.val !== null && wStar.val > 0) {
                const peak = cappedPeakNetClimbMps(wStar.val, mslVal, aglVal, base) ?? 0;
                cellClimb = peak * 0.72 * Math.min(1, Math.max(0, (workM - 200) / 550)) * ((wSup & SUPPORT_OVERDEVELOPED) !== 0 ? 0.62 : 1);
              }
            }
          }
          const lowCloudHaz = lowByLcl || (lowHills && Number.isFinite(cellCeil) && cellCeil - cCrest < LOW_CLOUD_CLEARANCE_M);
          const effAloftMps = windOk ? Math.max(Math.hypot(windU[fc]!, windV[fc]!), maxLayerMps) : 0;
          const aloftWindHaz = windOk && effAloftMps * 3.6 >= SEVERE_WIND_KMH;
          const sevWind = gustKmh >= SEVERE_WIND_KMH || (windOk && effAloftMps > MAX_ALOFT_WIND_CEILING_MPS);
          const sevRoute = rain >= SEVERE_RAIN_MM_H || sevWind;
          if (convPrec || lowCloudHaz || sevWind || miss || (starHaz && (rClip || (cW && c < rRadC) || (cE && c >= columns - rRadC)))) localHard[cell] = 1;
          if (convPrec) conv[cell] = 1;
          const sevBits = daylight[fc] ? ((storm ? XC_SEVERE_STORM : 0) | (sevRoute ? XC_SEVERE_ROUTE : 0)) : 0;
          if (sevBits) severeHazard[fc] = sevBits;
          else if (miss) severeUnavailable[fc] = 1;
          if (cellHaz || lowCloudHaz || aloftWindHaz || sevWind) hazard[fc] = 1;
          if (hazardMask) {
            const aloftBit = aloftWindHaz || (windOk && effAloftMps > MAX_ALOFT_WIND_CEILING_MPS);
            hazardMask[fc] = (storm ? XC_HAZ_STORM : 0) | (rainHaz ? XC_HAZ_RAIN : 0)
              | (lowCloudHaz ? XC_HAZ_LOW_CLOUD : 0) | (gustHaz ? XC_HAZ_GUST : 0)
              | (aloftBit ? XC_HAZ_WIND_ALOFT : 0) | (starHaz ? XC_HAZ_STAR : 0);
          }
          if (miss) unavailable[fc] = 1;
          if (Number.isFinite(cellCeil)) ceilingM[fc] = cellCeil;
          climbMps[fc] = cellClimb;
        }
      }
      const vert = new Uint8Array(cells);
      for (let c = 0; c < columns; c++) {
        let s = 0;
        for (let r = 0; r <= Math.min(rows - 1, radR); r++) s += conv[r * columns + c]!;
        for (let r = 0; r < rows; r++) {
          if (s) vert[r * columns + c] = 1;
          if (r >= radR) s -= conv[(r - radR) * columns + c]!;
          if (r + radR + 1 < rows) s += conv[(r + radR + 1) * columns + c]!;
        }
      }
      const wrap = wrapLongitude && columns > 1;
      for (let r = 0; r < rows; r++) {
        const rb = r * columns, radC = radCAt(r);
        const fullRow = wrap && radC * 2 + 1 >= columns;
        let s = 0;
        for (let k = fullRow ? 0 : wrap ? -radC : 0, hi = fullRow ? columns - 1 : Math.min(columns - 1, radC); k <= hi; k++) {
          s += vert[rb + (k < 0 ? k + columns : k)]!;
        }
        for (let c = 0; c < columns; c++) {
          const cell = rb + c, fc = fOff + cell;
          if (!s && hazard[fc] && !unavailable[fc] && !localHard[cell] && !severeHazard[fc]) windOnlyHazard[fc] = 1;
          if (fullRow) continue;
          const lo = c - radC, hi = c + radC + 1;
          if (lo >= 0) s -= vert[rb + lo]!;
          else if (wrap) s -= vert[rb + lo + columns]!;
          if (hi < columns) s += vert[rb + hi]!;
          else if (wrap) s += vert[rb + hi - columns]!;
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
      if (!covered[i]) { groundM[i] = crestM[i] = 0; continue; }
      const gCenter = Number.isFinite(sGnd[i]!) ? sGnd[i]! : Number.isFinite(lGnd0[i]!) ? lGnd0[i]! : 0;
      groundM[i] = gCenter;
      if (!Number.isFinite(crestM[i]!) || crestM[i]! < gCenter) crestM[i] = gCenter;
      if (opts.landMask) {
        const r = (i / columns) | 0;
        land[i] = opts.landMask(lats[i]!, lons[i]!, colNx[i - r * columns]!, rowNy[r]!) ? 1 : 0;
      } else if (lclLand[i] || gCenter > CLOUD_LAND_MIN_M * 0.5 || gCenter < -0.6) {
        land[i] = 1;
      }
    }

    return { ...baseLattice, metricBasis };
  } finally {
    releaseAlloc?.();
  }
}
