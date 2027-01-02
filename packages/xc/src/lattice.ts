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
import { InvalidRouteWeather, ROUTE_STEP_M, routeGrid, type RouteWeatherVersion } from '@av/contracts/route-weather';
import { KPH_PER_MPS, cappedPeakNetClimbMps, cloudBaseM, pilotCeiling } from '@av/contracts/units';
import {
  CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_HILLS_RELIEF_M, CLOUD_LAND, CLOUD_LAND_MIN_M, CLOUD_MAYBE, CLOUD_SPREADS,
  CLOUD_TIER_MASK, CLOUD_TIER_SHIFT,
  decodeLift, decodeTileMask, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE,
  fieldKind, fieldLayout, fieldLevelOffsets, fromBytePlanes, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE,
  LIFT_VALUE_OFFSET, liftOverviewLayout, OVERVIEW_TERRAIN_CREST_SHIFT, OVERVIEW_TERRAIN_CREST_STEP_M, OVERVIEW_TERRAIN_FIELD,
  overviewChunkId, overviewStatus, overviewU, overviewV,
  PRECIP_STORM_MASK, PRECIP_STORM_SHIFT, STAR_HAZARD_MAX, STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT,
  validateOverviewMode, WIND_INDEX_ENTRIES, WIND_LIFT_MODE, WIND_OVERVIEW_TILE_SIZE, WIND_SPAN_MAX_TILES,
  windOverviewLayout, type TileMask, type WindFrame
} from '@av/contracts/wind-data';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import { createRegularGridDaylightTester, DEFAULT_HORIZON_DEG, solarPosition } from '@av/solar';
import type { XcAirspaceIndex } from './airspace.ts';
import type { RouteFrameCapture } from './capture-route.ts';
import { BELOW_SEA_LAND_M, SEVERE_WIND_KMH, WIND_CODES_PER_MPS } from './flight.ts';
import { MAX_ALOFT_WIND_CEILING_MPS } from './polar.ts';
import {
  EMPTY_SAMPLE, routeInputs, ROUTE_FIELDS, WIND_500M_AGL_MODE,
  type FootprintSample, type Lift, type PooledScalar, type RouteField, type RouteScalar, type Wind
} from './route-inputs.ts';
import type { XcFrameMeta } from './solar-day.ts';

// docs/science.md#xc-reach. These are XC reductions of the model columns (#1580).
const LOW_CLOUD_CLEARANCE_M = 350, MIN_TOP_WIND_AGL_M = 650;
const MAX_TERRAIN_OFFSET_M = 150, MIN_WORK_M = 200, FULL_WORK_M = 750;
const PEAK_CLIMB_SHARE = 0.72, SPREAD_CLIMB_FACTOR = 0.62;
const atLeastQuarter = (n: number, total: number) => n * 4 >= total;
const atLeastHalf = (n: number, total: number) => n * 2 >= total;

// #1828 keeps wind-only relaxation away from convective rain, including the star hazard neighbourhood.
const CONVECTION_BUFFER_M = 21_000, CALM_LIMIT_KMH = 30;
const RAIN_CAPE_JKG = 25, MOIST_CAPE_JKG = 180, STAR_RAIN_MM_H = 0.5;
const windCode = (mps: number) => Math.min(255, Math.ceil(mps * WIND_CODES_PER_MPS));

const SEVERE_RAIN_MM_H = 4;
export const XC_SEVERE_ROUTE = 1;
export const XC_SEVERE_STORM = 2;
/** Per-cell-frame hazard cause bitmask populated on windowed lattices for `unflyableDetail` classification. */
export const XC_HAZ_STORM = 1;
export const XC_HAZ_RAIN = 2;
export const XC_HAZ_LOW_CLOUD = 4;
export const XC_HAZ_GUST = 8;
export const XC_HAZ_WIND_ALOFT = 16;
export const XC_HAZ_STAR = 32;
const RAD = Math.PI / 180, MPD = METRES_PER_DEGREE;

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
  /** Valid time of the run's last frame where it is after `frames`. Without it, the forecast ends at the last frame. */
  readonly horizonMs?: number;
  readonly lats: Float64Array;
  readonly lons: Float64Array;
  readonly groundM: Float32Array;
  /** The cell's lowest fine ground, at most `groundM`: SFC and AGL airspace floors count from it (#1987). Absent: `groundM`. */
  readonly lowGroundM?: Float32Array;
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
  /** Per-side flags indicating whether a sub-domain crop window clipped inside the full NWP domain. */
  readonly windowClipped?: { readonly top: boolean; readonly bottom: boolean; readonly west: boolean; readonly east: boolean };
}

export const wrapDx = (d: number, C: number, wrap: boolean): number =>
  wrap ? ((((d + C * 0.5) % C) + C) % C) - C * 0.5 : d;

export const oct8 = (dx: number, dy: number): number =>
  Math.round(Math.atan2(dy, dx) / (Math.PI * 0.25)) & 7;

/** Reads each selected frame of a route-weather copy, in order; `version` names the copy's layout (default `v4`). */
export type RouteWindowReader = ((frame: number) => Promise<Uint8Array>) & { readonly version?: RouteWeatherVersion };

export interface LatticeLocation {
  readonly cell: number;
  readonly fx: number;
  readonly fy: number;
  readonly clipped: boolean;
}

export function computeRowInvDx(C: number, R: number, lats: Float64Array, lons: Float64Array, fbDxM: number): Float32Array {
  const out = new Float32Array(R), sgn = C > 1 && lonNear(lons[1]!, lons[0]!) < lons[0]! ? -1 : 1;
  for (let r = 0; r < R; r++) {
    const b = r * C;
    let dx = fbDxM;
    if (C > 1) {
      const sp = Math.min(C - 1, 8), c0 = Math.max(0, (C >> 1) - (sp >> 1)), c1 = Math.min(C - 1, c0 + sp);
      dx = c1 > c0
        ? Math.max(50, distanceM({ lat: lats[b + c0]!, lon: lons[b + c0]! }, { lat: lats[b + c1]!, lon: lons[b + c1]! }) / (c1 - c0))
        : Math.max(50, Math.abs(lonNear(lons[b + 1]!, lons[b]!) - lons[b]!) * MPD * Math.max(0.08, Math.cos(lats[b]! * RAD)));
    }
    out[r] = sgn / Math.max(50, dx);
  }
  return out;
}

const basisCache = new WeakMap<XcLattice, GridMetricBasis>();

/** Per-cell `2x2` Jacobian inverse mapping geographic `(dEastM, dNorthM)` into lattice `(dfx, dfy)`, cached per lattice. */
export function getLatticeMetricBasis(lattice: XcLattice): GridMetricBasis {
  if (lattice.metricBasis) return lattice.metricBasis;
  const hit = basisCache.get(lattice);
  if (hit) return hit;
  const C = lattice.columns, R = lattice.rows, { lats, lons, wrapLongitude: wrap, dyM, rowInvDx, projectToLattice: proj } = lattice;
  const cells = C * R, dFxEast = new Float32Array(cells), dFyEast = new Float32Array(cells);
  const dFxNorth = new Float32Array(cells), dFyNorth = new Float32Array(cells);
  const fbN = (R > 1 && lats[C]! < lats[0]! ? -1 : 1) / Math.max(50, dyM), dLatP = 1000 / MPD;

  for (let r = 0; r < R; r++) {
    const rP = Math.max(0, r - 1), rN = Math.min(R - 1, r + 1), dr = Math.max(1, rN - rP);
    for (let c = 0; c < C; c++) {
      const i = r * C + c, lat0 = lats[i]!, lon0 = lons[i]!, cosL = Math.max(0.05, Math.cos(lat0 * RAD));
      if (proj && Math.abs(lat0) < 89.5) {
        const dLon = 1000 / (MPD * cosL), pE = proj(lat0, lon0 + dLon), pW = proj(lat0, lon0 - dLon);
        const pN = proj(lat0 + dLatP, lon0), pS = proj(lat0 - dLatP, lon0);
        if (pE && pW && pN && pS && Number.isFinite(pE.fx + pW.fx + pN.fx + pS.fx + pE.fy + pW.fy + pN.fy + pS.fy)) {
          dFxEast[i] = wrapDx(pE.fx - pW.fx, C, wrap) * 5e-4; dFyEast[i] = (pE.fy - pW.fy) * 5e-4;
          dFxNorth[i] = wrapDx(pN.fx - pS.fx, C, wrap) * 5e-4; dFyNorth[i] = (pN.fy - pS.fy) * 5e-4;
          continue;
        }
      }
      const cP = wrap && C > 2 ? (c - 1 + C) % C : Math.max(0, c - 1), cN = wrap && C > 2 ? (c + 1) % C : Math.min(C - 1, c + 1);
      const dc = wrap && C > 2 ? 2 : Math.max(1, cN - cP);
      const ec = C > 1 ? ((lonNear(lons[r * C + cN]!, lon0) - lonNear(lons[r * C + cP]!, lon0)) / dc) * MPD * cosL : 1 / rowInvDx[r]!;
      const nc = C > 1 ? ((lats[r * C + cN]! - lats[r * C + cP]!) / dc) * MPD : 0;
      const er = R > 1 ? ((lonNear(lons[rN * C + c]!, lon0) - lonNear(lons[rP * C + c]!, lon0)) / dr) * MPD * cosL : 0;
      const nr = R > 1 ? ((lats[rN * C + c]! - lats[rP * C + c]!) / dr) * MPD : 1 / fbN;
      const det = ec * nr - er * nc;
      if (Math.abs(det) > 2500) { dFxEast[i] = nr / det; dFyEast[i] = -nc / det; dFxNorth[i] = -er / det; dFyNorth[i] = ec / det; }
      else { dFxEast[i] = rowInvDx[r]!; dFyNorth[i] = fbN; }
    }
  }
  const basis = { dFxEast, dFyEast, dFxNorth, dFyNorth };
  basisCache.set(lattice, basis);
  return basis;
}

const isKnown = (st: number): boolean => st === STATUS_VALID || st === STATUS_NO_LIFT;

export function locateLatticePoint(lattice: XcLattice, lat: number, lon: number): LatticeLocation {
  const C = lattice.columns, R = lattice.rows, { lats, lons, wrapLongitude: wrap, projectToLattice: proj } = lattice;
  const tgt = { lat, lon }, distAt = (i: number) => distanceM(tgt, { lat: lats[i]!, lon: lons[i]! });
  const fin = (cell: number, rx: number, ry: number): LatticeLocation => ({
    cell, fx: wrap ? (((rx % C) + C) % C) : Math.max(0, Math.min(C - 1, rx)), fy: Math.max(0, Math.min(R - 1, ry)),
    clipped: (!wrap && (rx < -0.5 || rx > C - 0.5)) || ry < -0.5 || ry > R - 0.5
  });
  if (proj) {
    const p = proj(lat, lon);
    if (p && Number.isFinite(p.fx) && Number.isFinite(p.fy)) {
      const c0 = wrap ? (((Math.round(p.fx) % C) + C) % C) : clampIdx(Math.round(p.fx), C - 1), r0 = clampIdx(Math.round(p.fy), R - 1);
      let best = r0 * C + c0, bestD = distAt(best);
      for (let dr = -1; dr <= 1; dr++) {
        const nr = r0 + dr;
        if (nr < 0 || nr >= R) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const nc = wrap ? (((c0 + dc) % C) + C) % C : c0 + dc;
          if (nc < 0 || nc >= C) continue;
          const idx = nr * C + nc, d = distAt(idx);
          if (d < bestD) { bestD = d; best = idx; }
        }
      }
      return fin(best, p.fx, p.fy);
    }
  }
  let bc = C >> 1, br = R >> 1, best = br * C + bc, bestD = distAt(best);
  const sxN = Math.min(C, 9), syN = Math.min(R, 9);
  for (let sy = 0; sy < syN; sy++) {
    const r = Math.min(R - 1, Math.round((sy * (R - 1)) / Math.max(1, syN - 1)));
    for (let sx = 0; sx < sxN; sx++) {
      const c = Math.min(C - 1, Math.round((sx * (C - 1)) / Math.max(1, sxN - 1))), idx = r * C + c, d = distAt(idx);
      if (d < bestD) { bestD = d; best = idx; bc = c; br = r; }
    }
  }
  for (let step = Math.max(1, Math.ceil(Math.max(C, R) / 16)); ; step = Math.max(1, step >> 1)) {
    for (let moved = true; moved;) {
      moved = false;
      for (let dr = -1; dr <= 1; dr++) {
        const nr = br + dr * step;
        if (nr < 0 || nr >= R) continue;
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const nc = wrap ? (((bc + dc * step) % C) + C) % C : bc + dc * step;
          if (nc < 0 || nc >= C) continue;
          const idx = nr * C + nc, d = distAt(idx);
          if (d < bestD - 0.01) { bestD = d; best = idx; bc = nc; br = nr; moved = true; }
        }
      }
    }
    if (step === 1) break;
  }
  const b = getLatticeMetricBasis(lattice), cLat = lats[best]!, cLon = lons[best]!;
  const dN = (lat - cLat) * MPD, dE = (lonNear(lon, cLon) - cLon) * MPD * Math.max(0.05, Math.cos(cLat * RAD));
  return fin(best, bc + dE * b.dFxEast[best]! + dN * b.dFxNorth[best]!, br + dE * b.dFyEast[best]! + dN * b.dFyNorth[best]!);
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
  /** `XcLattice.horizonMs`: set when `frames` is a slice of the run. */
  readonly horizonMs?: number;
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
  readonly readRouteWindow?: (xs: Int32Array, ys: Int32Array) => Promise<RouteWindowReader | undefined>;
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

function fieldCode(f: FieldDecodedLevel, lx: number, ly: number): number {
  const log = Math.floor(ly / FIELD_TILE_SIZE) * f.columns + Math.floor(lx / FIELD_TILE_SIZE);
  const slot = f.mask ? f.mask.slot(log) : log;
  if (slot < 0) return STATUS_OUTSIDE << 16;
  let v = f.cache.get(slot);
  if (!v) {
    const raw = f.chunks.get(f.baseChunk + slot);
    if (!raw) return STATUS_UNAVAILABLE << 16;
    const b = fromBytePlanes(raw, FIELD_CELL_BYTES);
    v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    f.cache.set(slot, v);
  }
  const pos = ((ly % FIELD_TILE_SIZE) * FIELD_TILE_SIZE + (lx % FIELD_TILE_SIZE)) * FIELD_CELL_BYTES;
  return v.getUint16(pos, true) | v.getUint8(pos + 2) << 16;
}

function decodeField(f: FieldDecodedLevel | RouteScalar, code: number): [number | null, number] {
  const fl = code >>> 16;
  return isKnown(fl & STATUS_MASK) ? [((code & 0xffff) - f.offset) / f.scale, fl] : [null, fl];
}

const CREST_SH = OVERVIEW_TERRAIN_CREST_SHIFT, CREST_STEP = OVERVIEW_TERRAIN_CREST_STEP_M;
const CL_MASK = CLOUD_TIER_MASK, CL_SH = CLOUD_TIER_SHIFT;
const PR_MASK = PRECIP_STORM_MASK, PR_SH = PRECIP_STORM_SHIFT;

// Module-scoped pooling scratch buffers: safe only while poolFootprint and inputs.lift remain strictly synchronous and non-reentrant.
let scratch = new Float64Array(64);
const ensure = (n: number) => { if (scratch.length < n) scratch = new Float64Array(n * 2); };
const kth = (n: number, nx: number, ny: number) => scratch.subarray(0, n).sort()[n - Math.min(n, Math.max(1, (Math.min(nx, ny) + 2) >> 1))]!;

const sCnt = new Int32Array(2), sTier = new Int32Array(2), sHills = new Uint8Array(2), sMiss = new Uint8Array(2);
const sSum = new Float64Array(2), sC = new Float64Array(2), sV = new Float64Array(2), sClr = new Float64Array(2), sMin = new Float64Array(2);
const cuCnt = new Int32Array(2), odCnt = new Int32Array(2), cuMiss = new Uint8Array(2);
const cuSum = new Float64Array(2), cuC = new Float64Array(2), cuV = new Float64Array(2), cuClr = new Float64Array(2);

function addLcl(g: number, v: number, pT: number, fl: number, pxC: number): void {
  sCnt[g]!++;
  sSum[g]! += v;
  if (v < sMin[g]!) sMin[g] = v;
  if (pT > sTier[g]!) sTier[g] = pT;
  if (fl & CLOUD_HILLS) sHills[g] = 1;
  if (Number.isFinite(pxC)) {
    const clr = v - pxC;
    if (clr < sClr[g]!) sClr[g] = clr;
    if (pxC > sC[g]! || (pxC === sC[g]! && v < sV[g]!)) { sC[g] = pxC; sV[g] = v; }
  } else sMiss[g] = 1;
  if (pT >= CLOUD_CUMULUS) {
    cuCnt[g]!++;
    cuSum[g]! += v;
    if (pT === CLOUD_SPREADS) odCnt[g]!++;
    if (Number.isFinite(pxC)) {
      const clr = v - pxC;
      if (clr < cuClr[g]!) cuClr[g] = clr;
      if (pxC > cuC[g]! || (pxC === cuC[g]! && v < cuV[g]!)) { cuC[g] = pxC; cuV[g] = v; }
    } else cuMiss[g] = 1;
  }
}

/** Pools a scalar field across native footprint `[nx0..nx1] x [ny0..ny1]`, retaining valid extrema, enum maxima, and missing status. */
function poolFootprint(
  f: FieldDecodedLevel | RouteScalar | PooledScalar | undefined, cell: number,
  nx0: number, nx1: number, ny0: number, ny1: number, cx: number, cy: number,
  kind?: 'terr' | 'wstar' | 'lcl', tR?: FieldDecodedLevel, wR?: FieldDecodedLevel | RouteScalar | PooledScalar
): FootprintSample {
  if (!f) return EMPTY_SAMPLE;
  if ('sample' in f) return f.sample(cell);
  const [cVal, rawCFl] = decodeField(f, 'code' in f ? f.code(cell)
    : fieldCode(f, clampIdx(Math.floor(cx / f.stride), f.width - 1), clampIdx(Math.floor(cy / f.stride), f.height - 1)));
  const cSt = rawCFl & STATUS_MASK;
  let cFl = rawCFl, val = cSt === STATUS_VALID ? cVal : null, max = val, min = val, minClr: number | null = null;
  let crest = val !== null ? val + ((cFl >> CREST_SH) & 0x3f) * CREST_STEP : null;
  let ok = cSt === STATUS_VALID, noLift = cSt === STATUS_NO_LIFT, unav = cSt === STATUS_UNAVAILABLE, out = cSt === STATUS_OUTSIDE;
  let orFl = cFl & ~STATUS_MASK, tier = isKnown(cSt) ? ((cFl & CL_MASK) >> CL_SH) : 0;
  let haz15 = (cFl >> STAR_HAZARD_SHIFT) & STAR_HAZARD_MAX, storm = (cFl & PR_MASK) >> PR_SH;

  if (!('code' in f) && (nx1 > nx0 || ny1 > ny0)) {
    const lx0 = clampIdx(Math.floor(nx0 / f.stride), f.width - 1), lx1 = Math.min(f.width - 1, Math.max(lx0, Math.floor(nx1 / f.stride)));
    const ly0 = clampIdx(Math.floor(ny0 / f.stride), f.height - 1), ly1 = Math.min(f.height - 1, Math.max(ly0, Math.floor(ny1 / f.stride)));
    const xs = lx1 - lx0 + 1, ys = ly1 - ly0 + 1, isLcl = kind === 'lcl';
    if (kind === 'terr' || isLcl) ensure(Math.max(xs * ys, (nx1 - nx0 + 1) * (ny1 - ny0 + 1)));
    const t1 = isLcl && tR ? tR : undefined;
    const w1 = isLcl && wR && !('code' in wR) && !('sample' in wR) && wR.stride === 1 ? wR : undefined;
    let minG = Infinity, tCnt = 0;
    if (t1 && t1.stride === 1) {
      for (let y = clampIdx(ny0, t1.height - 1), y1 = clampIdx(ny1, t1.height - 1); y <= y1; y++)
        for (let x = clampIdx(nx0, t1.width - 1), x1 = clampIdx(nx1, t1.width - 1); x <= x1; x++) {
          const [gv, gf] = decodeField(t1, fieldCode(t1, x, y));
          if ((gf & STATUS_MASK) === STATUS_VALID && gv !== null) {
            scratch[tCnt++] = gv + ((gf >> CREST_SH) & 0x3f) * CREST_STEP;
            if (gv < minG) minG = gv;
          }
        }
    }
    const tCrest = tCnt > 0 ? kth(tCnt, nx1 - nx0 + 1, ny1 - ny0 + 1) : -Infinity;
    if (isLcl) {
      min = null; tier = 0; orFl &= ~CLOUD_HILLS;
      sCnt.fill(0); sTier.fill(0); sHills.fill(0); sMiss.fill(0); sSum.fill(0); sC.fill(-Infinity); sV.fill(0); sClr.fill(Infinity); sMin.fill(Infinity);
      cuCnt.fill(0); odCnt.fill(0); cuMiss.fill(0); cuSum.fill(0); cuC.fill(-Infinity); cuV.fill(0); cuClr.fill(Infinity);
    }
    let sum = 0, cnt = 0, lCnt = 0, lSum = 0, sSum0 = 0, pCnt = 0, pSum = 0, cuN = 0, odN = 0, ccN = 0, nlT = 0;
    for (let ly = ly0; ly <= ly1; ly++) for (let lx = lx0; lx <= lx1; lx++) {
      const [v, fl] = decodeField(f, fieldCode(f, lx, ly)), st = fl & STATUS_MASK, pT = (fl & CL_MASK) >> CL_SH;
      if (st === STATUS_VALID && v !== null) {
        ok = true; sum += v; cnt++;
        if (max === null || v > max) max = v;
        const vc = v + ((fl >> CREST_SH) & 0x3f) * CREST_STEP;
        if (crest === null || vc > crest) crest = vc;
        if (min === null || v < min) min = v;
        if (kind === 'terr') {
          scratch[cnt - 1] = vc;
          if (v > CLOUD_LAND_MIN_M * 0.5 || v < BELOW_SEA_LAND_M) { lCnt++; lSum += v; } else sSum0 += v;
        } else if (kind === 'wstar') {
          if (v > 0) {
            pCnt++; pSum += v;
            if (fl & SUPPORT_CUMULUS) cuN++;
            if (fl & SUPPORT_OVERDEVELOPED) odN++;
            if (fl & SUPPORT_CLOUD_CAPPED) ccN++;
          }
        } else if (isLcl) {
          if (fl & CLOUD_LAND) lCnt++;
          const [wv, wf] = w1 ? decodeField(w1, fieldCode(w1, clampIdx(lx, w1.width - 1), clampIdx(ly, w1.height - 1))) : [null, 0];
          const conv = w1 !== undefined && (wf & STATUS_MASK) === STATUS_VALID && wv !== null && wv > 0;
          let pxC = NaN;
          if (t1) {
            const tx = t1.stride === f.stride ? Math.min(t1.width - 1, lx) : clampIdx(Math.floor(lx * f.stride / t1.stride), t1.width - 1);
            const ty = t1.stride === f.stride ? Math.min(t1.height - 1, ly) : clampIdx(Math.floor(ly * f.stride / t1.stride), t1.height - 1);
            const [tv, tfl] = decodeField(t1, fieldCode(t1, tx, ty));
            if ((tfl & STATUS_MASK) === STATUS_VALID && tv !== null) pxC = tv + ((tfl >> CREST_SH) & 0x3f) * CREST_STEP;
          }
          if (conv) addLcl(0, v, pT, fl, pxC);
          addLcl(1, v, pT, fl, pxC);
        }
      } else if (st === STATUS_NO_LIFT) noLift = true;
      else if (st === STATUS_UNAVAILABLE) unav = true;
      else out = true;
      orFl |= fl & ~(STATUS_MASK | (isLcl ? CLOUD_HILLS : 0));
      if (!isLcl && isKnown(st)) tier = Math.max(tier, pT);
      else if (isLcl && st === STATUS_NO_LIFT) nlT = Math.max(nlT, pT);
      haz15 = Math.max(haz15, (fl >> STAR_HAZARD_SHIFT) & STAR_HAZARD_MAX);
      storm = Math.max(storm, (fl & PR_MASK) >> PR_SH);
    }
    const fSt = unav ? STATUS_UNAVAILABLE : ok ? STATUS_VALID : noLift ? STATUS_NO_LIFT : out ? STATUS_OUTSIDE : STATUS_UNAVAILABLE;
    if (kind === 'terr' && cnt > 0) {
      val = atLeastQuarter(lCnt, cnt) ? lSum / lCnt : cnt > lCnt ? sSum0 / (cnt - lCnt) : sum / cnt;
      crest = Math.max(val, kth(cnt, xs, ys));
    } else if (kind === 'wstar' && cnt > 0) {
      val = atLeastQuarter(pCnt, cnt) ? pSum / pCnt : sum / cnt;
      if (pCnt > 0) orFl = (orFl & ~CLOUD_SUPPORT_MASK) | (atLeastHalf(cuN, pCnt) ? SUPPORT_CUMULUS : 0) | (atLeastHalf(odN, pCnt) ? SUPPORT_OVERDEVELOPED : 0) | (atLeastHalf(ccN, pCnt) ? SUPPORT_CLOUD_CAPPED : 0);
    } else if (isLcl) {
      if (cnt > 0) {
        const g = sCnt[0]! > 0 ? 0 : 1, hasCu = cuCnt[g]! > 0;
        tier = sTier[g]!;
        if (sMin[g]! < Infinity) min = sMin[g]!;
        if (t1) {
          minClr = (hasCu ? cuMiss[g] || !Number.isFinite(cuClr[g]!) : sMiss[g] || !Number.isFinite(sClr[g]!))
            ? null : Math.fround(hasCu ? cuClr[g]! : sClr[g]!);
        }
        const useCu = hasCu && atLeastHalf(cuCnt[g]!, sCnt[g]!) && !(tCnt > 0 && cuC[g]! < tCrest && sC[g]! > cuC[g]! && sV[g]! > cuV[g]!);
        if (useCu) {
          val = Number.isFinite(cuC[g]!) ? cuV[g]! : cuSum[g]! / cuCnt[g]!;
          const pT = atLeastHalf(odCnt[g]!, cuCnt[g]!) ? CLOUD_SPREADS : CLOUD_CUMULUS;
          cFl = (fSt & STATUS_MASK) | (pT << CL_SH) | (atLeastQuarter(lCnt, cnt) ? CLOUD_LAND : 0);
        } else {
          val = Number.isFinite(sC[g]!) ? sV[g]! : sSum[g]! / sCnt[g]!;
          cFl = (fSt & STATUS_MASK) | (Math.min(CLOUD_MAYBE, tier) << CL_SH) | (atLeastQuarter(lCnt, cnt) ? CLOUD_LAND : 0);
        }
        if (sHills[g] || (tCnt > 0 && tCrest - minG >= CLOUD_HILLS_RELIEF_M && tier >= CLOUD_CUMULUS)) orFl |= CLOUD_HILLS;
      } else tier = nlT;
    } else if (val === null && cnt > 0) val = sum / cnt;
  }
  const st = unav ? STATUS_UNAVAILABLE : ok ? STATUS_VALID : noLift ? STATUS_NO_LIFT : out ? STATUS_OUTSIDE : STATUS_UNAVAILABLE;
  return { val, max, crest, min, minClr, st, cFl, orFl, tier, haz15, storm, noLift };
}

function fillLatticeDaylight({ columns: C, rows: R, lats, lons, frames, daylight }: XcLattice, g0: Grid, s: number, colNx: Float64Array, rowNy: Float64Array): void {
  const F = frames.length, cells = C * R;
  if (g0.kind === 'regular-latlon') {
    const lat0 = g0.lat0 + rowNy[0]! * g0.dy, lon0 = g0.lon0 + colNx[0]! * g0.dx, dx = g0.dx * s, dy = g0.dy * s;
    const rOk = Uint8Array.from({ length: R }, (_, r) => Math.abs((lat0 + r * dy) - lats[r * C]!) <= 1e-9 ? 1 : 0);
    const cOk = Uint8Array.from({ length: C }, (_, c) => Math.abs(lonNear((lon0 + c * dx) - lons[c]!, 0)) <= 1e-9 ? 1 : 0);
    const grid = { kind: 'regular-latlon' as const, width: C, height: R, lat0, lon0, dx, dy };
    for (let f = 0; f < F; f++) {
      const ms = frames[f]!.validMs;
      if (!Number.isFinite(ms)) continue;
      const isDay = createRegularGridDaylightTester(grid, [ms]), off = f * cells;
      for (let r = 0; r < R; r++) {
        const okR = rOk[r]!, rOff = r * C;
        for (let c = 0; c < C; c++) {
          const i = rOff + c;
          daylight[off + i] = (okR && cOk[c] ? isDay(i) : solarPosition(lats[i]!, lonNear(lons[i]!, 0), ms).isDaylight) ? 1 : 0;
        }
      }
    }
    return;
  }
  const sunC = Math.min(C, 120), sunR = Math.min(R, 60), sun = new Float32Array(sunC * sunR);
  const span = (len: number, n: number) => Int32Array.from({ length: n }, (_, k) => (n > 1 ? Math.round((k * (len - 1)) / (n - 1)) : 0));
  const sR = span(R, sunR), sC = span(C, sunC), sinH = Math.sin(DEFAULT_HORIZON_DEG * RAD);
  for (let f = 0; f < F; f++) {
    const ms = frames[f]!.validMs;
    if (!Number.isFinite(ms)) continue;
    const off = f * cells;
    for (let sr = 0; sr < sunR; sr++) for (let sc = 0; sc < sunC; sc++) {
      const i = sR[sr]! * C + sC[sc]!;
      sun[sr * sunC + sc] = Math.sin(solarPosition(lats[i]!, lonNear(lons[i]!, 0), ms).elevationDeg * RAD);
    }
    for (let r = 0, sr = 0; r < R; r++) {
      while (sr + 1 < sunR - 1 && sR[sr + 1]! <= r) sr++;
      const sr1 = Math.min(sunR - 1, sr + 1), wy = sR[sr1]! > sR[sr]! ? (r - sR[sr]!) / (sR[sr1]! - sR[sr]!) : 0;
      const r0 = sr * sunC, r1 = sr1 * sunC, base = off + r * C;
      for (let c = 0, sc = 0; c < C; c++) {
        while (sc + 1 < sunC - 1 && sC[sc + 1]! <= c) sc++;
        const sc1 = Math.min(sunC - 1, sc + 1), wx = sC[sc1]! > sC[sc]! ? (c - sC[sc]!) / (sC[sc1]! - sC[sc]!) : 0;
        const v0 = sun[r0 + sc]! + wx * (sun[r0 + sc1]! - sun[r0 + sc]!), v1 = sun[r1 + sc]! + wx * (sun[r1 + sc1]! - sun[r1 + sc]!);
        daylight[base + c] = v0 + wy * (v1 - v0) > sinH ? 1 : 0;
      }
    }
  }
}

const WINDOW_M = 250_000, WIDE_WINDOW_M = 450_000;
/** Cells of this size are few enough to search 450 km around the launch, where nearly every open route of a strong day ends. */
export const WIDE_CELL_M = 20_000;
/** How far from the launch a search reads the forecast. */
export const searchRadiusM = (nativeGrid: Grid): number => gridSpacingM(nativeGrid) < WIDE_CELL_M ? WINDOW_M : WIDE_WINDOW_M;

/**
 * Streams whole-domain or windowed `map-data` pyramids into a uniform `XcLattice`:
 * - Pre-reads static `overview-terrain-m` once at `stride = 1` and max-pools `stride = 2` fine-lift terrain into `crestM` deterministically.
 * - Reads `precip-rate`, `star-rating`, `wind-gust-10m`, and `surface-lcl-msl` at `stride = 1` so 1-cell storms and domain-edge hazards are preserved.
 * - Attaches exact `projectToLattice` and `2x2` Jacobian `metricBasis` for projected and rotated grids.
 */
export async function buildMapDataXcLattice(opts: BuildMapDataXcLatticeOptions): Promise<XcLattice> {
  const { model = 'synthetic', buildId = 'build', localSolarDate = '1970-01-01', nativeGrid: natG, fineGrid: fineG, frames, provider, signal } = opts;
  const F = frames.length, tStep = opts.targetStepM ?? ROUTE_STEP_M;
  const natStep = Math.max(500, gridSpacingM(natG)), fineStep = Math.max(200, gridSpacingM(fineG));
  const { stride: xcS, width: tC, height: tR, cellBytes } = routeGrid(natG, tStep);
  const natGeom = prepareGridGeometry(natG), natWrap = Boolean(natG.wrapLongitude), cHalf = (xcS - 1) * 0.5;
  const yAl = natG.height > 1 && (fineG.height - 1) % (natG.height - 1) === 0;
  const fineKy = yAl ? (fineG.height - 1) / (natG.height - 1) : fineG.height / natG.height;
  const xAl = (!natWrap && natG.width > 1 && (fineG.width - 1) % (natG.width - 1) === 0) || (natWrap && yAl && fineG.width === natG.width * fineKy);
  const fineK = !natWrap && xAl && natG.width > 1 ? (fineG.width - 1) / (natG.width - 1) : fineG.width / natG.width;

  let c0 = 0, r0 = 0, C = tC, R = tR, wrap = Boolean(natWrap && tC * xcS >= natG.width), refLon = 0;
  if (opts.window) {
    const { lat, lon, radiusM } = opts.window;
    refLon = lon;
    const at = natGeom.geographicToGrid(lat, lon);
    if (!at) throw new RangeError('Window origin outside projection');
    const gx = natWrap ? ((at.x % natG.width) + natG.width) % natG.width : at.x;
    const cCol = Math.round((gx - cHalf) / xcS), cRow = Math.round((at.y - cHalf) / xcS);
    const cosL = natG.kind === 'regular-latlon' ? Math.max(0.18, Math.cos(lat * RAD)) : 1;
    const wR = Math.max(4, Math.ceil(radiusM / (natStep * xcS))), wC = Math.max(4, Math.ceil(radiusM / (natStep * cosL * xcS)));
    const rMin = Math.max(0, cRow - wR), rMax = Math.min(tR - 1, cRow + wR);
    r0 = rMin; R = Math.max(2, rMax - rMin + 1);
    if (natWrap) {
      if (2 * wC + 1 >= tC) { c0 = 0; C = tC; wrap = true; }
      else { c0 = cCol - wC; C = 2 * wC + 1; wrap = false; }
    } else {
      const cMin = Math.max(0, cCol - wC), cMax = Math.min(tC - 1, cCol + wC);
      c0 = cMin; C = Math.max(2, cMax - cMin + 1); wrap = false;
    }
  }

  const w = natG.width, rem = w - (tC - 1) * xcS, uPrev = (tC - 2) * xcS;
  const projectToLattice = (lat: number, lon: number): { readonly fx: number; readonly fy: number } | null => {
    const g = natGeom.geographicToGrid(lat, lon);
    if (!g) return null;
    const fy = (g.y - (r0 * xcS + cHalf)) / xcS;
    if (natWrap && rem > 0) {
      const u = (((g.x - cHalf) % w) + w) % w;
      let fx = u <= uPrev ? u / xcS : tC - 2 + (u - uPrev) / (0.5 * (xcS + rem));
      if (!wrap) fx = C * 0.5 + ((((fx - c0 + (tC - C) * 0.5) % tC) + tC) % tC) - tC * 0.5;
      return { fx, fy };
    }
    let gx = g.x;
    if (natWrap) {
      const refGx = (c0 + C * 0.5) * xcS + cHalf;
      gx = refGx + ((((gx - refGx + w / 2) % w) + w) % w) - w / 2;
    }
    return { fx: (gx - (c0 * xcS + cHalf)) / xcS, fy };
  };

  const full = !opts.window;
  const cells = C * R, active = Math.min(F, opts.frameConcurrency ?? 4);
  const rel = opts.onAllocateBytes?.(cells * (55 + 2 * active + F * (full ? 24 : 25)) + (C + R) * (20 + 12 * active) + 4 * (R + Math.min(C, 120) * Math.min(R, 60)));
  try {
    const mkAxis = (n: number, base: number, mod: number, lim: number) => {
      const a0 = new Int32Array(n), a1 = new Int32Array(n), ac = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const idx = mod > 0 ? (((base + i) % mod) + mod) % mod : base + i;
        const v0 = Math.min(lim - 1, idx * xcS), v1 = Math.max(v0, Math.min(lim - 1, idx * xcS + xcS - 1));
        a0[i] = v0; a1[i] = v1; ac[i] = 0.5 * (v0 + v1);
      }
      return [a0, a1, ac] as const;
    };
    const [colNx0, colNx1, colNx] = mkAxis(C, c0, natWrap ? tC : 0, w);
    const [rowNy0, rowNy1, rowNy] = mkAxis(R, r0, 0, natG.height);

    const lats = new Float64Array(cells), lons = new Float64Array(cells);
    for (let r = 0; r < R; r++) {
      const ny = rowNy[r]!;
      for (let c = 0; c < C; c++) {
        const nx = colNx[c]!, pt = natGeom.gridToGeographic(nx, ny) ?? { lat: 0, lon: 0 }, idx = r * C + c;
        lats[idx] = pt.lat;
        lons[idx] = opts.window ? lonNear(pt.lon, refLon) : natG.kind === 'regular-latlon' ? natG.lon0 + nx * natG.dx : pt.lon;
      }
    }

    opts.onWindow?.({ lats, lons });
    const midR = R >> 1, midC = C >> 1, mI = midR * C + midC, ptM = { lat: lats[mI]!, lon: lons[mI]! };
    const dxM = C > 1 ? Math.max(500, distanceM(ptM, { lat: lats[mI + (midC + 1 < C ? 1 : -1)]!, lon: lons[mI + (midC + 1 < C ? 1 : -1)]! })) : tStep;
    const dyM = R > 1 ? Math.max(500, distanceM(ptM, { lat: lats[mI + (midR + 1 < R ? C : -C)]!, lon: lons[mI + (midR + 1 < R ? C : -C)]! })) : tStep;
    const rowInvDx = computeRowInvDx(C, R, lats, lons, dxM), nFC = F * cells;

    const groundM = new Float32Array(cells).fill(NaN), crestM = new Float32Array(cells).fill(-Infinity), lowGroundM = new Float32Array(cells).fill(Infinity);
    const covered = new Uint8Array(cells), land = new Uint8Array(cells);
    const ceilingM = new Float32Array(nFC).fill(NaN), climbMps = new Float32Array(nFC);
    const windU = new Float32Array(nFC), windV = new Float32Array(nFC);
    const hazard = new Uint8Array(nFC), windOnlyHazard = new Uint8Array(nFC);
    const hazardMask = full ? undefined : new Uint8Array(nFC);
    const windLayerQ = new Uint8Array(nFC), windTermQ = new Uint8Array(nFC);
    const severeHazard = new Uint8Array(nFC), severeUnavailable = new Uint8Array(nFC);
    const unavailable = new Uint8Array(nFC), daylight = new Uint8Array(nFC);

    const cTop = !full && r0 > 0, cBot = !full && r0 + R < tR;
    const cW = !full && !wrap && (natWrap || c0 > 0), cE = !full && !wrap && (natWrap || c0 + C < tC);
    const windowClipped = { top: cTop, bottom: cBot, west: cW, east: cE };

    const baseLattice: XcLattice = {
      model, buildId, localSolarDate, columns: C, rows: R, dxM, dyM, rowInvDx, wrapLongitude: wrap, frames,
      lats, lons, groundM, lowGroundM, crestM, covered, land, ceilingM, climbMps, windU, windV,
      hazard, ...(hazardMask ? { hazardMask } : {}), windOnlyHazard, windLayerQ, windTermQ, severeHazard, severeUnavailable, unavailable, daylight, projectToLattice, windowClipped,
      ...(opts.airspace ? { airspace: opts.airspace } : {}),
      ...(opts.horizonMs !== undefined ? { horizonMs: opts.horizonMs } : {})
    };
    let metricBasis: GridMetricBasis;
    if (natG.kind === 'regular-latlon') {
      const dFxEast = new Float32Array(cells), dFyEast = new Float32Array(cells);
      const dFxNorth = new Float32Array(cells), dFyNorth = new Float32Array(cells), invDx = 1 / (natG.dx * xcS * MPD);
      dFyNorth.fill(1 / (natG.dy * xcS * MPD));
      for (let r = 0; r < R; r++) dFxEast.fill(invDx / Math.max(0.05, Math.cos(lats[r * C]! * RAD)), r * C, (r + 1) * C);
      metricBasis = { dFxEast, dFyEast, dFxNorth, dFyNorth };
    } else metricBasis = getLatticeMetricBasis(baseLattice);

    if (!F) { groundM.fill(0); lowGroundM.fill(0); crestM.fill(0); return { ...baseLattice, metricBasis }; }

    fillLatticeDaylight(baseLattice, natG, xcS, colNx, rowNy);

    const capture = full && tStep === ROUTE_STEP_M ? opts.capture : undefined;
    const read = !full && tStep === ROUTE_STEP_M ? await opts.readRouteWindow?.(colNx0.map(x => Math.floor(x / xcS)), rowNy0.map(y => Math.floor(y / xcS))) : undefined;
    const decode = async (frIdx: number) => {
      const bytes = await read!(frIdx);
      if (bytes.length !== cells * cellBytes) throw new InvalidRouteWeather('Incomplete route weather window');
      return routeInputs(bytes, cellBytes, read!.version);
    };
    let initIn = read ? await decode(0) : undefined;
    const f0Desc = read ? undefined : await provider.readFrame(frames[0]!.id, signal);
    const liftS = f0Desc ? chooseStride(f0Desc.lift.map(l => l.stride), fineStep, Math.min(tStep, Math.max(1500, fineStep * 2))) : 0;
    const ovS = (f0Desc?.overview ?? []).map(o => o.stride), windS = ovS.length ? chooseStride(ovS, natStep, tStep) : 0;
    const gap = full ? WIND_INDEX_ENTRIES : 2, maxSpan = full ? WIND_INDEX_ENTRIES : WIND_SPAN_MAX_TILES, fConc = opts.fieldConcurrency ?? (full ? 3 : 2);
    const reqCape = !!read || Boolean(opts.expectCape) || (f0Desc?.fields ?? []).some(fd => fd.layer === 'cape-jkg');
    const gustLim = opts.gustHazardKmh ?? STAR_RATING_PARAMETERS.gustHazardKmh;
    const rainLim = STAR_RATING_PARAMETERS.rainHazardMmPerHour, moistLim = STAR_RATING_PARAMETERS.stormMoistRainMmPerHour;

    const loadLvl = async (frame: WindFrame, fd: NonNullable<WindFrame['fields']>[number], force1: boolean, fSig?: AbortSignal): Promise<FieldDecodedLevel> => {
      const tS = force1 ? 1 : chooseStride(fd.levels.map(l => l.stride), natStep, tStep);
      const eIdx = fd.levels.findIndex(l => l.stride === tS), lIdx = eIdx >= 0 ? eIdx : 0, lvl = fd.levels[lIdx]!;
      const offs = fieldLevelOffsets(natG, fd.levels), base = offs[lIdx]!, cnt = offs[lIdx + 1]! - base;
      const lay = fieldLayout(natG, lvl.stride, cnt), mask = decodeTileMask(lvl.mask, lay.total);
      let want: Set<number>;
      if (full) { want = new Set(); for (let s = 0; s < cnt; s++) want.add(base + s); }
      else want = winSlots(colNx0, colNx1, rowNy0, rowNy1, lvl.stride, lay.width, lay.height, lay.columns, FIELD_TILE_SIZE, mask, base);
      const sp = want.size ? spanGroups(want, maxSpan, gap) : [];
      const chunks = sp.length ? await provider.readSpans(frame, fieldKind(fd.layer), fd.shards, FIELD_CHUNK_BYTES, sp, fSig) : new Map<number, Uint8Array>();
      return { scale: fd.scale, offset: fd.offset, stride: lvl.stride, width: lay.width, height: lay.height, columns: lay.columns, mask, baseChunk: base, chunks, cache: new Map() };
    };

    const sGnd = new Float32Array(cells).fill(NaN), lGnd0 = new Float32Array(cells).fill(NaN), lclLand = new Uint8Array(cells);
    const terrFd = f0Desc && terrainField(f0Desc);
    const staticTerr = f0Desc && terrFd ? await loadLvl(f0Desc, terrFd, true, signal) : undefined;
    const terrain = initIn?.terrain ?? staticTerr;
    if (terrain) {
      for (let r = 0; r < R; r++) {
        const ny0 = rowNy0[r]!, ny1 = rowNy1[r]!, ny = rowNy[r]!;
        for (let c = 0; c < C; c++) {
          const cell = r * C + c, ts = poolFootprint(terrain, cell, colNx0[c]!, colNx1[c]!, ny0, ny1, colNx[c]!, ny, 'terr');
          if (ts.st === STATUS_VALID && ts.val !== null) sGnd[cell] = groundM[cell] = crestM[cell] = ts.val;
          const top = ts.crest ?? ts.max;
          if (top !== null && top > crestM[cell]!) crestM[cell] = top;
        }
      }
    }

    const mapInputs = async (fr: XcFrameMeta, f: number, fSig: AbortSignal) => {
      const frame = f === 0 ? f0Desc! : await provider.readFrame(fr.id, fSig);
      const lLvl = frame.lift.find(l => l.stride === liftS) ?? frame.lift[0]!, lLay = liftOverviewLayout(fineG, lLvl.stride);
      const lMask = decodeTileMask(lLvl.stride === 2 ? frame.fineMask : lLvl.mask, lLay.total);
      const mkFine = (n0: Int32Array, n1: Int32Array, nc: Float64Array, k: number, al: boolean, gMax: number, lMax: number) => {
        const len = n0.length, s = lLvl.stride, h = (s - 1) * 0.5, b0 = new Int32Array(len), b1 = new Int32Array(len), bc = new Int32Array(len);
        for (let i = 0; i < len; i++) {
          if (al && k > 1) {
            const lo = clampIdx(Math.ceil(((n0[i]! - 0.5) * k - h) / s), lMax - 1), hi = Math.max(lo, clampIdx(Math.ceil(((n1[i]! + 0.5) * k - h) / s) - 1, lMax - 1));
            b0[i] = lo; b1[i] = hi; bc[i] = Math.min(hi, Math.max(lo, clampIdx(Math.floor(Math.round(nc[i]! * k) / s), lMax - 1)));
          } else {
            const f0 = clampIdx(Math.floor(n0[i]! * k), gMax - 1), f1 = Math.min(gMax - 1, Math.max(f0, Math.ceil((n1[i]! + 1) * k) - 1));
            b0[i] = Math.min(lMax - 1, Math.floor(f0 / s)); b1[i] = Math.min(lMax - 1, Math.floor(f1 / s));
            bc[i] = Math.min(lMax - 1, Math.floor(clampIdx(Math.round(nc[i]! * k), gMax - 1) / s));
          }
        }
        return [b0, b1, bc] as const;
      };
      const [cLx0, cLx1, cLxC] = mkFine(colNx0, colNx1, colNx, fineK, xAl, fineG.width, lLay.width);
      const [cLy0, cLy1, cLyC] = mkFine(rowNy0, rowNy1, rowNy, fineKy, yAl, fineG.height, lLay.height);
      const lTs = LIFT_OVERVIEW_TILE_SIZE, lCb = LIFT_OVERVIEW_CELL_BYTES, wTs = WIND_OVERVIEW_TILE_SIZE;
      let lWant: Set<number>;
      if (full) { lWant = new Set(); for (let s = 0, cnt = lMask?.count ?? lLay.total; s < cnt; s++) lWant.add(s); }
      else lWant = winSlots(cLx0, cLx1, cLy0, cLy1, 1, lLay.width, lLay.height, lLay.columns, lTs, lMask, 0);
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
          const b = fromBytePlanes(raw, lCb);
          v = new DataView(b.buffer, b.byteOffset, b.byteLength); lCache.set(slot, v);
        }
        const pos = ((ly % lTs) * lTs + (lx % lTs)) * lCb, st = v.getUint8(pos + 4) & STATUS_MASK;
        return isKnown(st) ? [decodeLift(v.getUint16(pos, true)), decodeLift(v.getUint16(pos + 2, true)), st] : [0, 0, st];
      };

      let wLay: ReturnType<typeof windOverviewLayout> | null = null, wChunks: ReadonlyMap<number, Uint8Array> | null = null;
      const wCache = new Map<number, DataView>(), wLvl = windS ? frame.overview?.find(o => o.stride === windS) ?? frame.overview?.[0] : undefined;
      if (wLvl) {
        wLay = windOverviewLayout(natG, wLvl.stride);
        const wCols = Math.ceil(wLay.width / wTs), wWant = new Set<number>();
        const addW = (t: number) => (wWant.add(overviewChunkId(WIND_500M_AGL_MODE, t, wLay!.tiles)), wWant.add(overviewChunkId(WIND_LIFT_MODE, t, wLay!.tiles)));
        if (full) for (let t = 0; t < wLay.tiles; t++) addW(t);
        else for (let r = 0; r < R; r++) {
          const rb = Math.floor(Math.min(wLay.height - 1, Math.floor(rowNy[r]! / wLvl.stride)) / wTs) * wCols;
          for (let c = 0; c < C; c++) addW(rb + Math.floor(Math.min(wLay.width - 1, Math.floor(colNx[c]! / wLvl.stride)) / wTs));
        }
        wChunks = await provider.readSpans(frame, `overview-${wLvl.stride}`, wLvl.shards, wLay.chunkBytes, spanGroups(wWant, maxSpan, gap), fSig);
      }

      const fMap = new Map<RouteField, FieldDecodedLevel>();
      const fList = (frame.fields ?? []).filter((fd): fd is NonNullable<WindFrame['fields']>[number] & { layer: RouteField } => (ROUTE_FIELDS as readonly string[]).includes(fd.layer));
      const out = (x: number, y: number) => getLift(x, y)[2] === STATUS_OUTSIDE;
      const edge = (c: number, r: number) => out(cLx0[c]!, cLy0[r]!) || out(cLx1[c]!, cLy0[r]!) || out(cLx0[c]!, cLy1[r]!) || out(cLx1[c]!, cLy1[r]!);
      let atEdge = full;
      for (let r = 0; r < R && !atEdge; r++) for (let c = 0; c < C; c++) if (edge(c, r)) { atEdge = true; break; }
      await runBounded(fList, fConc, fSig, async (fd, s) => {
        fMap.set(fd.layer, await loadLvl(frame, fd, fd.layer === 'precip-rate' || fd.layer === 'surface-lcl-msl' || fd.layer === 'thermal-velocity' || (atEdge && EDGE_HAZ.has(fd.layer)), s));
      });

      const interior = capture && xcS > 1 ? new Map<RouteField, FieldDecodedLevel>() : undefined;
      let failure: Error | undefined;
      if (interior) {
        try {
          await runBounded(fList.filter(fd => EDGE_HAZ.has(fd.layer)), fConc, fSig, async (fd, s) => { interior.set(fd.layer, await loadLvl(frame, fd, false, s)); });
        } catch (err) {
          fSig.throwIfAborted();
          failure = err instanceof Error ? err : new Error('Failed to read route weather', { cause: err });
        }
      }

      const wCols = wLay ? Math.ceil(wLay.width / wTs) : 0;
      const lift = (_cell: number, c: number, r: number): Lift | undefined => {
        const lx0 = cLx0[c]!, lx1 = cLx1[c]!, ly0 = cLy0[r]!, ly1 = cLy1[r]!, xs = lx1 - lx0 + 1, ys = ly1 - ly0 + 1;
        ensure(xs * ys);
        const [m0, a0, st0] = getLift(cLxC[c]!, cLyC[r]!);
        let n = 0, vC = 0, sM = 0, sA = 0, nlC = 0, nlM = 0, nlA = 0, nlG = -Infinity, lo = Infinity, miss = st0 === STATUS_UNAVAILABLE;
        for (let y = ly0; y <= ly1; y++) for (let x = lx0; x <= lx1; x++) {
          const [m, a, s] = getLift(x, y);
          if (s === STATUS_UNAVAILABLE) miss = true;
          else if (isKnown(s)) {
            const g = m - a;
            scratch[n++] = g;
            if (g < lo) lo = g;
            if (s === STATUS_VALID && a > 0) {
              vC++; sM += m; sA += a;
            } else {
              nlC++;
              if (g > nlG) { nlG = g; nlM = m; nlA = a; }
            }
          }
        }
        if (!miss && !n) return;
        const spG = n > 0 ? kth(n, xs, ys) : -Infinity, low = n > 0 ? lo : NaN;
        if (xcS === 1) return [m0, a0, st0, Math.max(spG, isKnown(st0) ? m0 - a0 : -Infinity), miss, low];
        if (st0 === STATUS_OUTSIDE) return [m0, a0, STATUS_OUTSIDE, spG, miss, low];
        if (vC > 0 && atLeastQuarter(vC, vC + nlC)) {
          const msl = Math.round(sM / vC), agl = Math.max(1, Math.round(sA / vC));
          return [msl, agl, STATUS_VALID, Math.max(spG, msl - agl), miss, low];
        }
        if (nlC > 0) {
          const g = isKnown(st0) ? m0 - a0 : nlG;
          return g >= -LIFT_VALUE_OFFSET && g <= 0xffff - LIFT_VALUE_OFFSET
            ? [g, 0, STATUS_NO_LIFT, Math.max(spG, g), miss, low] : [nlM, nlA, STATUS_NO_LIFT, Math.max(spG, nlG), miss, low];
        }
        return [m0, a0, st0, spG, miss, low];
      };
      const wind = (_cell: number, mode: number, nx: number, ny: number): Wind => {
        if (!wLay || !wLvl || !wChunks) return [0, 0, STATUS_UNAVAILABLE];
        const wx = Math.min(wLay.width - 1, Math.floor(nx / wLvl.stride)), wy = Math.min(wLay.height - 1, Math.floor(ny / wLvl.stride));
        const cid = overviewChunkId(mode, Math.floor(wy / wTs) * wCols + Math.floor(wx / wTs), wLay.tiles), wCell = (wy % wTs) * wTs + (wx % wTs);
        let wv = wCache.get(cid);
        if (!wv) {
          const raw = wChunks.get(cid);
          if (!raw) return [0, 0, STATUS_UNAVAILABLE];
          wv = validateOverviewMode(raw); wCache.set(cid, wv);
        }
        const st = overviewStatus(wv, wCell);
        return st === STATUS_VALID ? [overviewU(wv, wCell), overviewV(wv, wCell), STATUS_VALID] : [0, 0, st];
      };
      return { frame, fields: fMap, lift, wind, interior, failure, edge };
    };

    const radR = Math.max(1, Math.ceil(CONVECTION_BUFFER_M / Math.max(500, dyM))), maxRadC = wrap ? C >> 1 : Math.max(0, C - 1);
    const radCAt = (r: number) => Math.min(maxRadC, Math.max(1, Math.ceil(CONVECTION_BUFFER_M * Math.abs(rowInvDx[r]!))));

    const readFrame = async (fr: XcFrameMeta, f: number, fSig: AbortSignal, prev: Promise<void>) => {
      const inputs = read ? initIn ?? await decode(f) : await mapInputs(fr, f, fSig);
      initIn = undefined;
      await prev;
      fSig.throwIfAborted();
      const archive = capture?.(f, C, cellBytes, sGnd, crestM, staticTerr, inputs && 'frame' in inputs ? inputs : undefined, fieldCode);
      if (!inputs) return archive?.save();
      const { fields } = inputs, wR = fields.get('thermal-velocity'), lR = fields.get('surface-lcl-msl'), sR = fields.get('star-rating');
      const pR = fields.get('precip-rate'), gR = fields.get('wind-gust-10m'), cR = fields.get('cape-jkg');
      const fOff = f * cells, conv = new Uint8Array(cells), localHard = new Uint8Array(cells);

      for (let r = 0; r < R; r++) {
        const ny0 = rowNy0[r]!, ny1 = rowNy1[r]!, ny = rowNy[r]!, rClip = (cTop && r < radR) || (cBot && r >= R - radR), rRadC = cW || cE ? radCAt(r) : 0;
        for (let c = 0; c < C; c++) {
          const cell = r * C + c, fc = fOff + cell, nx0 = colNx0[c]!, nx1 = colNx1[c]!, nx = colNx[c]!;
          const lift = inputs.lift(cell, c, r);
          if (!lift) continue;
          const [mslVal, cAgl, cLiftSt, maxFineG, missing, minFineG = NaN] = lift;
          if (!Number.isFinite(lGnd0[cell]!) && isKnown(cLiftSt)) lGnd0[cell] = mslVal - cAgl;
          const aglVal = cLiftSt === STATUS_VALID ? cAgl : 0, mslSt = missing ? STATUS_UNAVAILABLE : cLiftSt;
          archive?.write?.(cell, lift, nx, ny, c, r);
          if (maxFineG > crestM[cell]!) crestM[cell] = maxFineG;
          if (minFineG < lowGroundM[cell]!) lowGroundM[cell] = minFineG;
          const cCrest = Number.isFinite(crestM[cell]!) ? crestM[cell]! : Number.isFinite(sGnd[cell]!) ? sGnd[cell]! : 0;

          const pf = (fld: typeof lR, k?: 'wstar' | 'lcl') => poolFootprint(fld, cell, nx0, nx1, ny0, ny1, nx, ny, k, k === 'lcl' && xcS > 1 ? staticTerr : undefined, k === 'lcl' ? wR : undefined);
          const lcl = pf(lR, 'lcl'), star = pf(sR), prec = pf(pR), gust = pf(gR), wStar = pf(wR, 'wstar'), cape = reqCape ? pf(cR) : null;
          archive?.pooled?.(cell, lcl, star, gust, wStar, prec, cape!, fld => pf(fld));

          if (!lclLand[cell] && isKnown(lcl.cFl & STATUS_MASK) && (lcl.cFl & CLOUD_LAND) !== 0) lclLand[cell] = 1;
          const starHaz = star.noLift || star.st === STATUS_NO_LIFT || star.haz15 >= 1;
          const starMiss = (star.orFl & STAR_HAZARD_MISSING) !== 0, capeMiss = cape !== null && !isKnown(cape.st);
          const lowHills = (lcl.orFl & CLOUD_HILLS) !== 0 && (lcl.tier >= CLOUD_CUMULUS || (wStar.orFl & SUPPORT_CLOUD_CAPPED) !== 0);
          const lowByLcl = lowHills && (lcl.minClr !== null ? lcl.minClr < LOW_CLOUD_CLEARANCE_M : lcl.min !== null && lcl.min - cCrest < LOW_CLOUD_CLEARANCE_M);
          const storm = prec.storm >= 1, rain = prec.max ?? -Infinity, gustKmh = gust.max !== null ? gust.max * KPH_PER_MPS : -Infinity;
          const rainHaz = rain >= rainLim, gustHaz = gustKmh >= gustLim, cellHaz = starHaz || storm || rainHaz || gustHaz;
          const capeUnk = cape === null || capeMiss || cape.max === null;
          let convPrec = storm || (rainHaz && (capeUnk || cape.max! >= RAIN_CAPE_JKG)) || (rain >= moistLim && (capeUnk || cape.max! >= MOIST_CAPE_JKG)) || (starHaz && rain >= STAR_RAIN_MM_H && (capeUnk || cape.max! >= RAIN_CAPE_JKG));

          if (cLiftSt === STATUS_OUTSIDE) {
            if (convPrec) conv[cell] = 1;
            if (cellHaz || lowByLcl) {
              covered[cell] = hazard[fc] = localHard[cell] = 1;
              if (gust.max !== null && gust.max > 0) windTermQ[fc] = windCode(gust.max);
              if (hazardMask) {
                hazardMask[fc] = (storm ? XC_HAZ_STORM : 0) | (rainHaz ? XC_HAZ_RAIN : 0)
                  | (lowByLcl ? XC_HAZ_LOW_CLOUD : 0) | (gustHaz ? XC_HAZ_GUST : 0) | (starHaz ? XC_HAZ_STAR : 0);
              }
              if (!isKnown(prec.st) || starMiss) conv[cell] = 1;
              const fMiss = !isKnown(prec.st) || !isKnown(gust.st) || starMiss || capeMiss;
              if (fMiss) unavailable[fc] = 1;
              if (daylight[fc]) {
                const bits = (storm ? XC_SEVERE_STORM : 0) | (rain >= SEVERE_RAIN_MM_H || gustKmh >= SEVERE_WIND_KMH ? XC_SEVERE_ROUTE : 0);
                if (bits) severeHazard[fc] = bits; else if (fMiss) severeUnavailable[fc] = 1;
              }
            }
            continue;
          }

          covered[cell] = 1;
          let windOk = false;
          const [u500, v500, st500] = inputs.wind(cell, WIND_500M_AGL_MODE, nx, ny);
          const [uTop, vTop, stTop] = mslSt === STATUS_VALID && (aglVal >= MIN_TOP_WIND_AGL_M || (xcS > 1 && Number.isFinite(sGnd[cell]!) && mslVal - sGnd[cell]! >= MIN_TOP_WIND_AGL_M))
            ? inputs.wind(cell, WIND_LIFT_MODE, nx, ny) : [0, 0, STATUS_NO_LIFT];
          if (st500 !== STATUS_UNAVAILABLE && stTop !== STATUS_UNAVAILABLE && (st500 === STATUS_VALID || stTop === STATUS_VALID)) {
            const both = st500 === STATUS_VALID && stTop === STATUS_VALID;
            windU[fc] = both ? 0.5 * (u500 + uTop) : st500 === STATUS_VALID ? u500 : uTop;
            windV[fc] = both ? 0.5 * (v500 + vTop) : st500 === STATUS_VALID ? v500 : vTop;
            windOk = true;
          }
          const maxLayerMps = Math.max(st500 === STATUS_VALID ? Math.hypot(u500, v500) : 0, stTop === STATUS_VALID ? Math.hypot(uTop, vTop) : 0);
          windLayerQ[fc] = windCode(maxLayerMps);
          windTermQ[fc] = gust.max !== null && gust.max > 0 ? windCode(gust.max) : 0;

          const pTier = isKnown(lcl.cFl & STATUS_MASK) ? ((lcl.cFl & CL_MASK) >> CL_SH) : lcl.tier;
          const baseSup = lcl.tier >= CLOUD_CUMULUS && pTier < CLOUD_CUMULUS ? 0 : wStar.orFl & CLOUD_SUPPORT_MASK;
          const wSup = baseSup | (pTier === CLOUD_SPREADS ? SUPPORT_OVERDEVELOPED : pTier === CLOUD_CUMULUS ? SUPPORT_CUMULUS : 0);
          const miss = !windOk || !isKnown(mslSt) || !isKnown(wStar.st) || !isKnown(lcl.st) || !isKnown(star.st) || !isKnown(gust.st) || !isKnown(prec.st) || capeMiss || starMiss;
          let cellCeil = NaN, cellClimb = 0, pCeil: ReturnType<typeof pilotCeiling> = null;
          if (!miss && daylight[fc] === 1 && mslSt === STATUS_VALID && aglVal > 0) {
            const base = cloudBaseM(lcl.st === STATUS_VALID ? lcl.val : null, wSup);
            pCeil = pilotCeiling(mslVal, base);
            const ceil = pCeil?.m ?? null;
            if (ceil !== null) {
              cellCeil = ceil;
              const cGnd = Number.isFinite(sGnd[cell]!) ? Math.min(sGnd[cell]!, cCrest) : isKnown(cLiftSt) ? Math.min(mslVal - aglVal, cCrest) : cCrest;
              const workM = ceil - Math.min(0.5 * (cGnd + cCrest), cGnd + MAX_TERRAIN_OFFSET_M);
              if (workM > MIN_WORK_M && wStar.st === STATUS_VALID && wStar.val !== null && wStar.val > 0) {
                const effAgl = xcS > 1 && Number.isFinite(sGnd[cell]!) ? Math.max(aglVal, mslVal - sGnd[cell]!) : aglVal;
                cellClimb = (cappedPeakNetClimbMps(wStar.val, mslVal, effAgl, base) ?? 0) * PEAK_CLIMB_SHARE
                  * Math.min(1, Math.max(0, (workM - MIN_WORK_M) / (FULL_WORK_M - MIN_WORK_M)))
                  * ((wSup & SUPPORT_OVERDEVELOPED) !== 0 ? SPREAD_CLIMB_FACTOR : 1);
              }
            }
          }
          const lowCloudHaz = lowByLcl || (lowHills && pCeil?.cloudBase === true && cellCeil - cCrest < LOW_CLOUD_CLEARANCE_M);
          const effAloftMps = windOk ? Math.max(Math.hypot(windU[fc]!, windV[fc]!), maxLayerMps) : 0;
          const aloftWindHaz = windOk && effAloftMps * KPH_PER_MPS >= SEVERE_WIND_KMH, sevWind = gustKmh >= SEVERE_WIND_KMH || (windOk && effAloftMps > MAX_ALOFT_WIND_CEILING_MPS);
          const nwStar = starHaz && windOk && gustKmh < CALM_LIMIT_KMH && effAloftMps * KPH_PER_MPS < CALM_LIMIT_KMH;
          if (nwStar && rain >= moistLim) convPrec = true;
          if (rainHaz || convPrec || nwStar || lowCloudHaz || sevWind || miss || (starHaz && (rClip || (cW && c < rRadC) || (cE && c >= C - rRadC)))) localHard[cell] = 1;
          if (convPrec) conv[cell] = 1;
          const sevBits = daylight[fc] ? ((storm ? XC_SEVERE_STORM : 0) | (rain >= SEVERE_RAIN_MM_H || sevWind ? XC_SEVERE_ROUTE : 0)) : 0;
          if (sevBits) severeHazard[fc] = sevBits; else if (miss) severeUnavailable[fc] = 1;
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
      for (let c = 0; c < C; c++) {
        let s = 0;
        for (let r = 0; r <= Math.min(R - 1, radR); r++) s += conv[r * C + c]!;
        for (let r = 0; r < R; r++) {
          if (s) vert[r * C + c] = 1;
          if (r >= radR) s -= conv[(r - radR) * C + c]!;
          if (r + radR + 1 < R) s += conv[(r + radR + 1) * C + c]!;
        }
      }
      const wRow = wrap && C > 1;
      for (let r = 0; r < R; r++) {
        const rb = r * C, radC = radCAt(r), fullRow = wRow && radC * 2 + 1 >= C;
        let s = 0;
        for (let k = fullRow ? 0 : wRow ? -radC : 0, hi = fullRow ? C - 1 : Math.min(C - 1, radC); k <= hi; k++) s += vert[rb + (k < 0 ? k + C : k)]!;
        for (let c = 0; c < C; c++) {
          const cell = rb + c, fc = fOff + cell;
          if (!s && hazard[fc] && !unavailable[fc] && !localHard[cell] && !severeHazard[fc]) windOnlyHazard[fc] = 1;
          if (fullRow) continue;
          const lo = c - radC, hi = c + radC + 1;
          if (lo >= 0) s -= vert[rb + lo]!; else if (wRow) s -= vert[rb + lo + C]!;
          if (hi < C) s += vert[rb + hi]!; else if (wRow) s += vert[rb + hi - C]!;
        }
      }
      if (archive) await archive.save();
    };
    let prev = Promise.resolve();
    await runBounded(frames.map((fr, f) => ({ fr, f })), read ? 1 : opts.frameConcurrency ?? 4, signal, ({ fr, f }, fSig) => (prev = readFrame(fr, f, fSig, prev)));

    for (let i = 0; i < cells; i++) {
      if (!covered[i]) { groundM[i] = lowGroundM[i] = crestM[i] = 0; continue; }
      const gC = Number.isFinite(sGnd[i]!) ? sGnd[i]! : Number.isFinite(lGnd0[i]!) ? lGnd0[i]! : 0;
      groundM[i] = gC;
      lowGroundM[i] = Math.min(gC, lowGroundM[i]!);
      if (!Number.isFinite(crestM[i]!) || crestM[i]! < gC) crestM[i] = gC;
      if (opts.landMask) {
        const r = (i / C) | 0;
        land[i] = opts.landMask(lats[i]!, lons[i]!, colNx[i - r * C]!, rowNy[r]!) ? 1 : 0;
      } else if (lclLand[i] || gC > CLOUD_LAND_MIN_M * 0.5 || gC < BELOW_SEA_LAND_M) land[i] = 1;
    }
    return { ...baseLattice, metricBasis };
  } finally {
    rel?.();
  }
}
