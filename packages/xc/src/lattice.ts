/**
 * Space-time `XcLattice` construction from `map-data` pyramids and shared single-cell meteorological evaluation.
 * Used identically by whole-domain `xc/v1` precompute (`apps/archive/src/xc-file.ts`) and regional `/route-estimate`
 * (`apps/api/src/xc-estimate.ts`), guaranteeing one consistent physical model across map tiles and suggested routes.
 */
import {
  distanceM, gridSpacingM, lonNear, METRES_PER_DEGREE, prepareGridGeometry, type Grid
} from '@av/contracts/geometry';
import {
  STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID,
  SUPPORT_CUMULUS, SUPPORT_OVERDEVELOPED
} from '@av/contracts/layers';
import { cappedPeakNetClimbMps, cloudBaseM, pilotCeiling } from '@av/contracts/units';
import {
  CLOUD_CUMULUS, CLOUD_HILLS, CLOUD_LAND, CLOUD_LAND_MIN_M, CLOUD_SPREADS,
  CLOUD_TIER_MASK, CLOUD_TIER_SHIFT,
  decodeLift, decodeTileMask, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_TILE_SIZE,
  fieldKind, fieldLayout, fieldLevelOffsets, fromBytePlanes, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE,
  liftOverviewLayout, OVERVIEW_TERRAIN_CREST_SHIFT, OVERVIEW_TERRAIN_CREST_STEP_M, OVERVIEW_TERRAIN_FIELD,
  overviewChunkId, overviewStatus, overviewU, overviewV,
  planarChunks, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT, STAR_HAZARD_MISSING, STAR_HAZARD_SHIFT,
  validateOverviewMode, WIND_INDEX_ENTRIES, WIND_LIFT_MODE, WIND_OVERVIEW_TILE_SIZE, WIND_SPAN_MAX_TILES,
  windOverviewLayout, type TileMask, type WindFrame
} from '@av/contracts/wind-data';
import {
  decodeStarReason, STAR_CHECK_HAZARD_INPUT_MISSING, STAR_CHECK_LOW_CLOUD,
  STAR_CHECK_WIND_PROFILE_MISSING, STAR_FLAG_STORM, STAR_RATING_PARAMETERS
} from '@av/soaring';
import { solarPosition } from '@av/solar';
import type { XcFrameMeta } from './solar-day.ts';

/** Matches `LOW_CLEARANCE_M` in `@av/client/route/reading`. */
const LOW_CLOUD_CLEARANCE_M = 500;
/** `WIND_HEIGHTS[3] = 500 m AGL` (`mode 4` in `overview-{stride}`): mid-BL & valley-glide transport wind. */
const WIND_500M_AGL_MODE = 4;
const DEFAULT_TARGET_STEP_M = 6000;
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
  /** `1` where critical meteorological or hazard inputs are missing or `STATUS_UNAVAILABLE`. */
  readonly unavailable: Uint8Array;
  readonly daylight: Uint8Array;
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
  readonly isDay: boolean;
  readonly mslVal: number | null;
  readonly mslStatus: number;
  readonly aglVal: number | null;
  readonly wStarVal: number | null;
  readonly wStarStatus: number;
  readonly wStarSupport: number;
  readonly lclVal: number | null;
  readonly lclStatus: number;
  readonly gustVal: number | null;
  readonly gustStatus: number;
  readonly precipVal: number | null;
  readonly precipStatus: number;
  readonly starStatus: number;
  readonly starHazardFifteenths?: number;
  readonly starHazardMissing?: boolean;
  readonly reasonVal: number | null;
  readonly stormVal: number | null;
  readonly stormStatus: number;
  readonly capeMissing?: boolean;
  readonly windValid: boolean;
  readonly groundRefM: number;
  readonly gustHazardKmh?: number;
}

const isKnownStatus = (st: number): boolean => st === STATUS_VALID || st === STATUS_NO_LIFT;

/** Shared meteorological evaluation for one `(frame, cell)`, treating any missing or unavailable required input as `unavailable`. */
function evaluateXcCellHour(inp: XcCellHourInput): {
  hazard: boolean;
  unavailable: boolean;
  ceilingM: number;
  climbMps: number;
  hasLift: boolean;
} {
  const decoded = inp.reasonVal !== null && Number.isFinite(inp.reasonVal) ? decodeStarReason(Math.round(inp.reasonVal)) : null;
  const missingFromReason = decoded !== null && (
    (decoded.checks & (STAR_CHECK_HAZARD_INPUT_MISSING | STAR_CHECK_WIND_PROFILE_MISSING)) !== 0
  );
  const missingInputs = !inp.windValid
    || !isKnownStatus(inp.mslStatus)
    || !isKnownStatus(inp.wStarStatus)
    || !isKnownStatus(inp.lclStatus)
    || !isKnownStatus(inp.starStatus)
    || !isKnownStatus(inp.gustStatus)
    || !isKnownStatus(inp.precipStatus)
    || Boolean(inp.capeMissing)
    || Boolean(inp.starHazardMissing)
    || missingFromReason;

  const gustLimitKmh = inp.gustHazardKmh ?? STAR_RATING_PARAMETERS.gustHazardKmh;
  const stormInRing = decoded !== null && (decoded.flags & STAR_FLAG_STORM) !== 0;
  const lowCloudDeck = decoded !== null && ((decoded.checks & STAR_CHECK_LOW_CLOUD) !== 0 || decoded.factor === 'low-cloud');
  // `precipVal` and `gustVal` are max-pooled strictly over `STATUS_VALID` texels, so known hazards survive unavailable sibling texels
  const rainHazard = inp.precipVal !== null && inp.precipVal >= STAR_RATING_PARAMETERS.rainHazardMmPerHour;
  const gustHazard = inp.gustVal !== null && inp.gustVal * 3.6 >= gustLimitKmh;
  const stormHazard = inp.stormStatus === STATUS_VALID && inp.stormVal !== null && inp.stormVal >= 1;
  const starSubHazard = (inp.starHazardFifteenths ?? 0) >= 1;
  let hazard = inp.starStatus === STATUS_NO_LIFT || starSubHazard || stormHazard || stormInRing || rainHazard || gustHazard;
  let ceilingM = NaN, climbMps = 0, hasLift = false;

  if (!missingInputs && inp.isDay && inp.mslStatus === STATUS_VALID && inp.mslVal !== null && inp.aglVal !== null && inp.aglVal > 0) {
    hasLift = true;
    const base = cloudBaseM(inp.lclStatus === STATUS_VALID ? inp.lclVal : null, inp.wStarSupport);
    const ceil = pilotCeiling(inp.mslVal, base)?.m ?? null;
    if (ceil !== null) {
      ceilingM = ceil;
      const gRef = Number.isFinite(inp.groundRefM) ? inp.groundRefM : inp.mslVal - inp.aglVal;
      const workM = ceil - gRef;
      if (lowCloudDeck && workM < LOW_CLOUD_CLEARANCE_M) {
        hazard = true;
      } else if (workM > 200 && inp.wStarStatus === STATUS_VALID && inp.wStarVal !== null && inp.wStarVal > 0) {
        const peakNet = cappedPeakNetClimbMps(inp.wStarVal, inp.mslVal, inp.aglVal, base) ?? 0;
        const bandFactor = Math.min(1, Math.max(0, (workM - 200) / 550));
        const odFactor = (inp.wStarSupport & SUPPORT_OVERDEVELOPED) !== 0 ? 0.62 : 1.0;
        climbMps = peakNet * 0.72 * bandFactor * odFactor;
      }
    }
  }
  return { hazard, unavailable: !hazard && missingInputs, ceilingM, climbMps, hasLift };
}

/**
 * Locate `(lat, lon)` in `lattice`, returning exact fractional `(fx, fy)` and the physically nearest cell center.
 * Uses `lattice.projectToLattice` on projected NWP grids (`HRDPS`, `RRFS`, `WRF`, `ICON`) and multi-scale spherical search
 * plus `2x2` Jacobian inversion on arbitrary grids.
 */
export function locateLatticePoint(lattice: XcLattice, lat: number, lon: number): LatticeLocation {
  const { columns: C, rows: R, lats, lons, wrapLongitude, projectToLattice } = lattice;
  const target = { lat, lon };

  if (projectToLattice) {
    const proj = projectToLattice(lat, lon);
    if (proj && Number.isFinite(proj.fx) && Number.isFinite(proj.fy)) {
      const { fx: rawFx, fy: rawFy } = proj;
      const clipped = (!wrapLongitude && (rawFx < -0.5 || rawFx > C - 0.5)) || rawFy < -0.5 || rawFy > R - 0.5;
      const c0 = wrapLongitude ? (((Math.round(rawFx) % C) + C) % C) : Math.max(0, Math.min(C - 1, Math.round(rawFx)));
      const r0 = Math.max(0, Math.min(R - 1, Math.round(rawFy)));
      let bestCell = r0 * C + c0;
      let bestDist = distanceM(target, { lat: lats[bestCell]!, lon: lons[bestCell]! });
      for (let dr = -1; dr <= 1; dr++) {
        const nr = r0 + dr;
        if (nr < 0 || nr >= R) continue;
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          let nc = c0 + dc;
          if (wrapLongitude) nc = ((nc % C) + C) % C;
          else if (nc < 0 || nc >= C) continue;
          const idx = nr * C + nc;
          const d = distanceM(target, { lat: lats[idx]!, lon: lons[idx]! });
          if (d < bestDist) { bestDist = d; bestCell = idx; }
        }
      }
      const fx = wrapLongitude ? (((rawFx % C) + C) % C) : Math.max(0, Math.min(C - 1, rawFx));
      const fy = Math.max(0, Math.min(R - 1, rawFy));
      return { cell: bestCell, fx, fy, clipped };
    }
  }

  // Multi-scale coarse-to-fine spherical search for arbitrary/synthetic grids without an explicit projection closure
  let bestC = C >> 1, bestR = R >> 1;
  let bestCell = bestR * C + bestC;
  let bestDist = distanceM(target, { lat: lats[bestCell]!, lon: lons[bestCell]! });

  const coarseStepsX = Math.min(C, 9), coarseStepsY = Math.min(R, 9);
  for (let sy = 0; sy < coarseStepsY; sy++) {
    const r = Math.min(R - 1, Math.round((sy * (R - 1)) / Math.max(1, coarseStepsY - 1)));
    for (let sx = 0; sx < coarseStepsX; sx++) {
      const c = Math.min(C - 1, Math.round((sx * (C - 1)) / Math.max(1, coarseStepsX - 1)));
      const idx = r * C + c;
      const d = distanceM(target, { lat: lats[idx]!, lon: lons[idx]! });
      if (d < bestDist) { bestDist = d; bestCell = idx; bestC = c; bestR = r; }
    }
  }

  let step = Math.max(1, Math.ceil(Math.max(C, R) / 16));
  while (step >= 1) {
    let improved = true;
    while (improved) {
      improved = false;
      for (let dr = -1; dr <= 1; dr++) {
        const nr = bestR + dr * step;
        if (nr < 0 || nr >= R) continue;
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          let nc = bestC + dc * step;
          if (wrapLongitude) nc = ((nc % C) + C) % C;
          else if (nc < 0 || nc >= C) continue;
          const idx = nr * C + nc;
          const d = distanceM(target, { lat: lats[idx]!, lon: lons[idx]! });
          if (d < bestDist - 0.01) {
            bestDist = d; bestCell = idx; bestC = nc; bestR = nr;
            improved = true;
          }
        }
      }
    }
    if (step === 1) break;
    step = Math.max(1, step >> 1);
  }

  const basis = getLatticeMetricBasis(lattice);
  const cLat = lats[bestCell]!, cLon = lons[bestCell]!;
  const dNorthM = (lat - cLat) * METRES_PER_DEGREE;
  const dEastM = (lonNear(lon, cLon) - cLon) * METRES_PER_DEGREE * Math.max(0.05, Math.cos(cLat * RAD));
  const rawFx = bestC + dEastM * basis.dFxEast[bestCell]! + dNorthM * basis.dFxNorth[bestCell]!;
  const rawFy = bestR + dEastM * basis.dFyEast[bestCell]! + dNorthM * basis.dFyNorth[bestCell]!;
  const clipped = (!wrapLongitude && (rawFx < -0.5 || rawFx > C - 0.5)) || rawFy < -0.5 || rawFy > R - 0.5;
  const fx = wrapLongitude ? (((rawFx % C) + C) % C) : Math.max(0, Math.min(C - 1, rawFx));
  const fy = Math.max(0, Math.min(R - 1, rawFy));
  return { cell: bestCell, fx, fy, clipped };
}

const DYNAMIC_WANTED_FIELDS = ['thermal-velocity', 'surface-lcl-msl', 'star-rating', 'precip-rate', 'wind-gust-10m', 'cape-jkg'] as const;
type DynamicWantedField = (typeof DYNAMIC_WANTED_FIELDS)[number];
const EDGE_SENSITIVE_HAZARD_FIELDS: ReadonlySet<string> = new Set(['star-rating', 'wind-gust-10m', 'surface-lcl-msl']);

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
  readonly window?: { readonly lat: number; readonly lon: number; readonly radiusM: number };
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
  x0s: Int32Array,
  x1s: Int32Array,
  y0s: Int32Array,
  y1s: Int32Array,
  stride: number,
  width: number,
  height: number,
  tileCols: number,
  tileSize: number,
  mask: TileMask | null,
  baseChunk: number
): Set<number> {
  const out = new Set<number>();
  for (let r = 0; r < y0s.length; r++) {
    const ty0 = Math.floor(clampIdx(Math.floor(y0s[r]! / stride), height - 1) / tileSize);
    const ty1 = Math.floor(clampIdx(Math.floor(y1s[r]! / stride), height - 1) / tileSize);
    for (let ty = ty0; ty <= ty1; ty++) {
      const rowTile = ty * tileCols;
      for (let c = 0; c < x0s.length; c++) {
        const tx0 = Math.floor(clampIdx(Math.floor(x0s[c]! / stride), width - 1) / tileSize);
        const tx1 = Math.floor(clampIdx(Math.floor(x1s[c]! / stride), width - 1) / tileSize);
        for (let tx = tx0; tx <= tx1; tx++) {
          const logical = rowTile + tx;
          const slot = mask ? mask.slot(logical) : logical;
          if (slot >= 0) out.add(baseChunk + slot);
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

function fieldSlotAtTexel(f: Pick<FieldDecodedLevel, 'columns' | 'mask'>, lx: number, ly: number): number {
  const logical = Math.floor(ly / FIELD_TILE_SIZE) * f.columns + Math.floor(lx / FIELD_TILE_SIZE);
  return f.mask ? f.mask.slot(logical) : logical;
}

function readFieldTexel(f: FieldDecodedLevel | undefined, lx: number, ly: number): [number | null, number] {
  if (!f) return [null, STATUS_OUTSIDE];
  const slot = fieldSlotAtTexel(f, lx, ly);
  if (slot < 0) return [null, STATUS_OUTSIDE];
  let view = f.cache.get(slot);
  if (!view) {
    const raw = f.chunks.get(f.baseChunk + slot);
    if (!raw) return [null, STATUS_UNAVAILABLE];
    const interleaved = fromBytePlanes(raw, FIELD_CELL_BYTES);
    view = new DataView(interleaved.buffer, interleaved.byteOffset, interleaved.byteLength);
    f.cache.set(slot, view);
  }
  const pos = ((ly % FIELD_TILE_SIZE) * FIELD_TILE_SIZE + (lx % FIELD_TILE_SIZE)) * FIELD_CELL_BYTES;
  const flags = view.getUint8(pos + 2), status = flags & STATUS_MASK;
  if (status !== STATUS_VALID && status !== STATUS_NO_LIFT) return [null, flags];
  return [(view.getUint16(pos, true) - f.offset) / f.scale, flags];
}

interface FootprintFieldSample {
  readonly val: number | null;
  readonly maxVal: number | null;
  readonly maxCrestVal: number | null;
  readonly minVal: number | null;
  readonly status: number;
  readonly centerFlags: number;
  readonly orFlags: number;
  readonly maxCloudTier: number;
  readonly maxHazardFifteenths: number;
  readonly maxStormLevel: number;
  readonly anyNoLift: boolean;
}

/** Pools a scalar field across native footprint `[nx0..nx1] x [ny0..ny1]`, retaining valid extrema, enum maxima, and missing status. */
function poolFieldFootprint(
  f: FieldDecodedLevel | undefined,
  nx0: number,
  nx1: number,
  ny0: number,
  ny1: number,
  centerNx: number,
  centerNy: number
): FootprintFieldSample {
  if (!f) {
    return {
      val: null, maxVal: null, maxCrestVal: null, minVal: null, status: STATUS_OUTSIDE, centerFlags: STATUS_OUTSIDE,
      orFlags: 0, maxCloudTier: 0, maxHazardFifteenths: 0, maxStormLevel: 0, anyNoLift: false
    };
  }
  const lx0 = clampIdx(Math.floor(nx0 / f.stride), f.width - 1);
  const lx1 = Math.min(f.width - 1, Math.max(lx0, Math.floor(nx1 / f.stride)));
  const ly0 = clampIdx(Math.floor(ny0 / f.stride), f.height - 1);
  const ly1 = Math.min(f.height - 1, Math.max(ly0, Math.floor(ny1 / f.stride)));
  const clx = clampIdx(Math.floor(centerNx / f.stride), f.width - 1);
  const cly = clampIdx(Math.floor(centerNy / f.stride), f.height - 1);

  const [cVal, cFlags] = readFieldTexel(f, clx, cly);
  const cSt = cFlags & STATUS_MASK;
  let val = cSt === STATUS_VALID ? cVal : null;
  let maxVal: number | null = val;
  let maxCrestVal: number | null = val !== null ? val + ((cFlags >> OVERVIEW_TERRAIN_CREST_SHIFT) & 0x3f) * OVERVIEW_TERRAIN_CREST_STEP_M : null;
  let minVal: number | null = val;
  let anyValid = cSt === STATUS_VALID, anyNoLift = cSt === STATUS_NO_LIFT;
  let anyUnavailable = cSt === STATUS_UNAVAILABLE, anyOutside = cSt === STATUS_OUTSIDE;
  let orFlags = cFlags & ~STATUS_MASK;
  let maxCloudTier = isKnownStatus(cSt) ? ((cFlags & CLOUD_TIER_MASK) >> CLOUD_TIER_SHIFT) : 0;
  let maxHazardFifteenths = (cFlags >> STAR_HAZARD_SHIFT) & 0x0f;
  let maxStormLevel = (cFlags & PRECIP_STORM_MASK) >> PRECIP_STORM_SHIFT;

  if (lx1 > lx0 || ly1 > ly0) {
    let sum = 0, count = 0;
    for (let ly = ly0; ly <= ly1; ly++) {
      for (let lx = lx0; lx <= lx1; lx++) {
        const [v, fl] = readFieldTexel(f, lx, ly);
        const st = fl & STATUS_MASK;
        if (st === STATUS_VALID) {
          anyValid = true;
          if (v !== null) {
            sum += v; count++;
            if (maxVal === null || v > maxVal) maxVal = v;
            const vc = v + ((fl >> OVERVIEW_TERRAIN_CREST_SHIFT) & 0x3f) * OVERVIEW_TERRAIN_CREST_STEP_M;
            if (maxCrestVal === null || vc > maxCrestVal) maxCrestVal = vc;
            if (minVal === null || v < minVal) minVal = v;
          }
        } else if (st === STATUS_NO_LIFT) anyNoLift = true;
        else if (st === STATUS_UNAVAILABLE) anyUnavailable = true;
        else anyOutside = true;
        orFlags |= fl & ~STATUS_MASK;
        if (isKnownStatus(st)) {
          const tier = (fl & CLOUD_TIER_MASK) >> CLOUD_TIER_SHIFT;
          if (tier > maxCloudTier) maxCloudTier = tier;
        }
        const fif = (fl >> STAR_HAZARD_SHIFT) & 0x0f;
        if (fif > maxHazardFifteenths) maxHazardFifteenths = fif;
        const stm = (fl & PRECIP_STORM_MASK) >> PRECIP_STORM_SHIFT;
        if (stm > maxStormLevel) maxStormLevel = stm;
      }
    }
    if (val === null && count > 0) val = sum / count;
  }

  const status = anyUnavailable ? STATUS_UNAVAILABLE : anyValid ? STATUS_VALID
    : anyNoLift ? STATUS_NO_LIFT : anyOutside ? STATUS_OUTSIDE : STATUS_UNAVAILABLE;

  return { val, maxVal, maxCrestVal, minVal, status, centerFlags: cFlags, orFlags, maxCloudTier, maxHazardFifteenths, maxStormLevel, anyNoLift };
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
  const targetStepM = opts.targetStepM ?? DEFAULT_TARGET_STEP_M;
  const nativeStepM = Math.max(500, gridSpacingM(nativeGrid));
  const fineStepM = Math.max(200, gridSpacingM(fineGrid));
  const xcStride = Math.max(1, Math.round(targetStepM / nativeStepM));
  const totalCols = Math.max(2, Math.ceil(nativeGrid.width / xcStride));
  const totalRows = Math.max(2, Math.ceil(nativeGrid.height / xcStride));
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
  const estBytes = cells * (16 + 26) + F * cells * (16 + 3);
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

    const midR = rows >> 1, midC = columns >> 1, midIdx = midR * columns + midC;
    const dxM = columns > 1 ? Math.max(500, distanceM({ lat: lats[midIdx]!, lon: lons[midIdx]! }, { lat: lats[midIdx + (midC + 1 < columns ? 1 : -1)]!, lon: lons[midIdx + (midC + 1 < columns ? 1 : -1)]! })) : targetStepM;
    const dyM = rows > 1 ? Math.max(500, distanceM({ lat: lats[midIdx]!, lon: lons[midIdx]! }, { lat: lats[midIdx + (midR + 1 < rows ? columns : -columns)]!, lon: lons[midIdx + (midR + 1 < rows ? columns : -columns)]! })) : targetStepM;
    const rowInvDx = computeRowInvDx(columns, rows, lats, lons, dxM);

    const groundM = new Float32Array(cells).fill(NaN), crestM = new Float32Array(cells).fill(-Infinity);
    const covered = new Uint8Array(cells), land = new Uint8Array(cells);
    const ceilingM = new Float32Array(F * cells).fill(NaN), climbMps = new Float32Array(F * cells);
    const windU = new Float32Array(F * cells), windV = new Float32Array(F * cells);
    const hazard = new Uint8Array(F * cells), unavailable = new Uint8Array(F * cells), daylight = new Uint8Array(F * cells);

    const baseLattice: XcLattice = {
      model, buildId, localSolarDate, columns, rows, dxM, dyM, rowInvDx, wrapLongitude, frames,
      lats, lons, groundM, crestM, covered, land, ceilingM, climbMps, windU, windV,
      hazard, unavailable, daylight, projectToLattice
    };
    const metricBasis = getLatticeMetricBasis(baseLattice);

    if (!F) {
      groundM.fill(0);
      crestM.fill(0);
      return { ...baseLattice, metricBasis };
    }

    const sunCols = Math.min(columns, 120), sunRows = Math.min(rows, 60), sunGrid = new Uint8Array(sunCols * sunRows);
    for (let f = 0; f < F; f++) {
      const validMs = frames[f]!.validMs, fOff = f * cells;
      for (let sr = 0; sr < sunRows; sr++) {
        const r = Math.min(rows - 1, Math.floor(((sr + 0.5) / sunRows) * rows));
        for (let sc = 0; sc < sunCols; sc++) {
          const idx = r * columns + Math.min(columns - 1, Math.floor(((sc + 0.5) / sunCols) * columns));
          sunGrid[sr * sunCols + sc] = solarPosition(lats[idx]!, lonNear(lons[idx]!, 0), validMs).isDaylight ? 1 : 0;
        }
      }
      for (let r = 0; r < rows; r++) {
        const srRow = Math.min(sunRows - 1, Math.floor((r / rows) * sunRows)) * sunCols, rowBase = fOff + r * columns;
        for (let c = 0; c < columns; c++) daylight[rowBase + c] = sunGrid[srRow + Math.min(sunCols - 1, Math.floor((c / columns) * sunCols))]!;
      }
    }

    const firstFrame = await provider.readFrame(frames[0]!.id, signal);
    const targetLiftStride = chooseStride(firstFrame.lift.map(l => l.stride), fineStepM, Math.min(targetStepM, Math.max(1500, fineStepM * 2)));
    const overviewStrides = (firstFrame.overview ?? []).map(o => o.stride);
    const targetWindStride = overviewStrides.length ? chooseStride(overviewStrides, nativeStepM, targetStepM) : 0;
    const wholeDomain = !opts.window;
    const mergeGap = wholeDomain ? WIND_INDEX_ENTRIES : 2;
    const maxSpan = wholeDomain ? WIND_INDEX_ENTRIES : WIND_SPAN_MAX_TILES;
    const fieldConc = opts.fieldConcurrency ?? (wholeDomain ? 3 : 2);
    const requireCape = Boolean(opts.expectCape) || (firstFrame.fields ?? []).some(fd => fd.layer === 'cape-jkg');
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
    const frame0LiftGroundM = new Float32Array(cells).fill(NaN);
    const lclLandHint = new Uint8Array(cells);
    const terrFd = (firstFrame.fields ?? []).find(fd => fd.layer === OVERVIEW_TERRAIN_FIELD);
    if (terrFd) {
      const staticTerr = await loadFieldLevel(firstFrame, terrFd, true, signal);
      for (let r = 0; r < rows; r++) {
        const ny0 = rowNy0[r]!, ny1 = rowNy1[r]!, ny = rowNy[r]!;
        for (let c = 0; c < columns; c++) {
          const cell = r * columns + c;
          const ts = poolFieldFootprint(staticTerr, colNx0[c]!, colNx1[c]!, ny0, ny1, colNx[c]!, ny);
          if (ts.status === STATUS_VALID && ts.val !== null) {
            staticGroundM[cell] = ts.val;
            groundM[cell] = ts.val;
            crestM[cell] = ts.val;
          }
          const crestTop = ts.maxCrestVal ?? ts.maxVal;
          if (crestTop !== null && crestTop > crestM[cell]!) {
            crestM[cell] = crestTop;
          }
        }
      }
    }

    await runBounded(frames.map((fr, f) => ({ fr, f })), opts.frameConcurrency ?? 4, signal, async ({ fr, f }, frameSig) => {
      const frame = f === 0 ? firstFrame : await provider.readFrame(fr.id, frameSig);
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

      let wantedLiftSlots: Set<number>;
      if (wholeDomain) {
        wantedLiftSlots = new Set<number>();
        const cnt = liftMask?.count ?? liftLay.total;
        for (let s = 0; s < cnt; s++) wantedLiftSlots.add(s);
      } else {
        wantedLiftSlots = collectWindowSlots(cellLx0, cellLx1, cellLy0, cellLy1, 1, liftLay.width, liftLay.height, liftLay.columns, LIFT_OVERVIEW_TILE_SIZE, liftMask, 0);
      }
      if (!wantedLiftSlots.size) return;

      const liftChunks = await provider.readSpans(
        frame, `lift-${liftLevel.stride}`, liftLevel.shards, liftLay.chunkBytes,
        groupChunkSpans(wantedLiftSlots, maxSpan, mergeGap), frameSig
      );
      const liftCache = new Map<number, DataView>();
      const getLiftCell = (lx: number, ly: number): [number, number, number] => {
        const logical = Math.floor(ly / LIFT_OVERVIEW_TILE_SIZE) * liftLay.columns + Math.floor(lx / LIFT_OVERVIEW_TILE_SIZE);
        const slot = liftMask ? liftMask.slot(logical) : logical;
        if (slot < 0) return [0, 0, STATUS_OUTSIDE];
        let view = liftCache.get(slot);
        if (!view) {
          const raw = liftChunks.get(slot);
          if (!raw) return [0, 0, STATUS_UNAVAILABLE];
          const bytes = isPlanar ? fromBytePlanes(raw, LIFT_OVERVIEW_CELL_BYTES) : raw;
          view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          liftCache.set(slot, view);
        }
        const pos = ((ly % LIFT_OVERVIEW_TILE_SIZE) * LIFT_OVERVIEW_TILE_SIZE + (lx % LIFT_OVERVIEW_TILE_SIZE)) * LIFT_OVERVIEW_CELL_BYTES;
        const mslFlags = view.getUint8(pos + 4), mslStatus = mslFlags & STATUS_MASK;
        if (mslStatus !== STATUS_VALID && mslStatus !== STATUS_NO_LIFT) return [0, 0, mslStatus];
        const mslVal = decodeLift(view.getUint16(pos, true));
        const aglVal = decodeLift(view.getUint16(pos + 2, true));
        return [mslVal, aglVal, mslStatus];
      };

      // 2. Wind overview chunks for BOTH `500 m AGL` (`mode 4`) and `WIND_LIFT_MODE` (`mode 11`)
      let windLay: ReturnType<typeof windOverviewLayout> | null = null;
      let windChunks: ReadonlyMap<number, Uint8Array> | null = null;
      const windCache = new Map<number, DataView>();
      const windLevel = targetWindStride ? frame.overview?.find(o => o.stride === targetWindStride) ?? frame.overview?.[0] : undefined;
      if (windLevel) {
        windLay = windOverviewLayout(nativeGrid, windLevel.stride, frame.version);
        const wCols = Math.ceil(windLay.width / WIND_OVERVIEW_TILE_SIZE);
        const wantedWindChunks = new Set<number>();
        if (wholeDomain) {
          for (let t = 0; t < windLay.tiles; t++) {
            wantedWindChunks.add(overviewChunkId(WIND_500M_AGL_MODE, t, windLay.tiles));
            wantedWindChunks.add(overviewChunkId(WIND_LIFT_MODE, t, windLay.tiles));
          }
        } else {
          for (let r = 0; r < rows; r++) {
            const wy = Math.min(windLay.height - 1, Math.floor(rowNy[r]! / windLevel.stride));
            const rowBase = Math.floor(wy / WIND_OVERVIEW_TILE_SIZE) * wCols;
            for (let c = 0; c < columns; c++) {
              const wx = Math.min(windLay.width - 1, Math.floor(colNx[c]! / windLevel.stride));
              const wTile = rowBase + Math.floor(wx / WIND_OVERVIEW_TILE_SIZE);
              wantedWindChunks.add(overviewChunkId(WIND_500M_AGL_MODE, wTile, windLay.tiles));
              wantedWindChunks.add(overviewChunkId(WIND_LIFT_MODE, wTile, windLay.tiles));
            }
          }
        }
        windChunks = await provider.readSpans(
          frame, `overview-${windLevel.stride}`, windLevel.shards, windLay.chunkBytes,
          groupChunkSpans(wantedWindChunks, maxSpan, mergeGap), frameSig
        );
      }

      // 3. Dynamic scalar field pyramids:
      // - `precip-rate` always reads `stride = 1` (mean-aggregated in pyramids, no sub-cell hazard bits).
      // - `star-rating`, `wind-gust-10m`, `surface-lcl-msl` read `stride = 1` in whole-domain archive builds, and in windowed
      //   `/route-estimate` reads upgrade to `stride = 1` whenever the window touches `STATUS_OUTSIDE` coverage-rim tiles.
      const fieldReaders = new Map<DynamicWantedField, FieldDecodedLevel>();
      const activeFields = (frame.fields ?? []).filter((fd): fd is NonNullable<WindFrame['fields']>[number] & { layer: DynamicWantedField } =>
        (DYNAMIC_WANTED_FIELDS as readonly string[]).includes(fd.layer)
      );
      let windowTouchesCoverageEdge = false;
      for (let ly = 0; ly < rows && !windowTouchesCoverageEdge; ly++) {
        for (let lx = 0; lx < columns; lx++) {
          const [, , st0] = getLiftCell(cellLx0[lx]!, cellLy0[ly]!);
          const [, , st1] = getLiftCell(cellLx1[lx]!, cellLy1[ly]!);
          if (st0 === STATUS_OUTSIDE || st1 === STATUS_OUTSIDE) {
            windowTouchesCoverageEdge = true;
            break;
          }
        }
      }
      await runBounded(activeFields, fieldConc, frameSig, async (fd, fieldSig) => {
        const forceNative = fd.layer === 'precip-rate'
          || ((wholeDomain || windowTouchesCoverageEdge) && EDGE_SENSITIVE_HAZARD_FIELDS.has(fd.layer));
        const decoded = await loadFieldLevel(frame, fd, forceNative, fieldSig);
        fieldReaders.set(fd.layer, decoded);
      });

      const fOff = f * cells;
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

      const wStarReader = fieldReaders.get('thermal-velocity');
      const lclReader = fieldReaders.get('surface-lcl-msl');
      const starReader = fieldReaders.get('star-rating');
      const precipReader = fieldReaders.get('precip-rate');
      const gustReader = fieldReaders.get('wind-gust-10m');
      const capeReader = fieldReaders.get('cape-jkg');

      for (let r = 0; r < rows; r++) {
        const ny0 = rowNy0[r]!, ny1 = rowNy1[r]!, ny = rowNy[r]!;
        const ly0 = cellLy0[r]!, ly1 = cellLy1[r]!, lyC = cellLyC[r]!;
        for (let c = 0; c < columns; c++) {
          const cell = r * columns + c, fc = fOff + cell;
          const nx0 = colNx0[c]!, nx1 = colNx1[c]!, nx = colNx[c]!;
          const lx0 = cellLx0[c]!, lx1 = cellLx1[c]!, lxC = cellLxC[c]!;

          // Pool fine-lift footprint: preserve center lift while capturing `STATUS_UNAVAILABLE` and true max `crestM`
          const [cMsl, cAgl, cLiftSt] = getLiftCell(lxC, lyC);
          const mslVal = cMsl, aglVal = cLiftSt === STATUS_VALID ? cAgl : 0;
          let mslStatus = cLiftSt;
          let maxFineGround = -Infinity;
          let anyLiftUnavail = cLiftSt === STATUS_UNAVAILABLE;
          let anyCoveredLift = cLiftSt === STATUS_VALID || cLiftSt === STATUS_NO_LIFT;
          if (cLiftSt === STATUS_VALID || cLiftSt === STATUS_NO_LIFT) {
            maxFineGround = cMsl - cAgl;
            if (f === 0) frame0LiftGroundM[cell] = cMsl - cAgl;
          }
          if (lx1 > lx0 || ly1 > ly0) {
            for (let sly = ly0; sly <= ly1; sly++) {
              for (let slx = lx0; slx <= lx1; slx++) {
                const [sm, sa, ss] = getLiftCell(slx, sly);
                if (ss === STATUS_UNAVAILABLE) anyLiftUnavail = true;
                else if (ss === STATUS_VALID || ss === STATUS_NO_LIFT) {
                  anyCoveredLift = true;
                  const sg = sm - sa;
                  if (sg > maxFineGround) maxFineGround = sg;
                }
              }
            }
          }
          if (!anyCoveredLift && !anyLiftUnavail) continue;

          if (maxFineGround > crestM[cell]!) crestM[cell] = maxFineGround;
          const cellCrest = Number.isFinite(crestM[cell]!) ? crestM[cell]! : (Number.isFinite(staticGroundM[cell]!) ? staticGroundM[cell]! : 0);

          const lcl = poolFieldFootprint(lclReader, nx0, nx1, ny0, ny1, nx, ny);
          const star = poolFieldFootprint(starReader, nx0, nx1, ny0, ny1, nx, ny);
          const precip = poolFieldFootprint(precipReader, nx0, nx1, ny0, ny1, nx, ny);
          const gust = poolFieldFootprint(gustReader, nx0, nx1, ny0, ny1, nx, ny);

          if (f === 0 && isKnownStatus(lcl.centerFlags & STATUS_MASK) && (lcl.centerFlags & CLOUD_LAND) !== 0) {
            lclLandHint[cell] = 1;
          }

          const starStatus = star.anyNoLift ? STATUS_NO_LIFT : star.status;
          const lowHills = (lcl.orFlags & CLOUD_HILLS) !== 0;
          const lowHillsByLcl = lowHills && lcl.minVal !== null && lcl.minVal - cellCrest < LOW_CLOUD_CLEARANCE_M;

          // Perimeter coarse cells whose center `(lxC, lyC)` lies outside coverage only activate when a covered fringe texel carries a hazard
          if (cLiftSt === STATUS_OUTSIDE) {
            const fringeHazard = starStatus === STATUS_NO_LIFT
              || star.maxHazardFifteenths >= 1
              || precip.maxStormLevel >= 1
              || (precip.maxVal !== null && precip.maxVal >= STAR_RATING_PARAMETERS.rainHazardMmPerHour)
              || (gust.maxVal !== null && gust.maxVal * 3.6 >= gustLimitKmh)
              || lowHillsByLcl;
            if (fringeHazard) {
              covered[cell] = 1;
              hazard[fc] = 1;
            }
            continue;
          }

          if (anyLiftUnavail) mslStatus = STATUS_UNAVAILABLE;
          covered[cell] = 1;

          let windValid = false;
          if (windLay && windLevel) {
            const wx = Math.min(windLay.width - 1, Math.floor(nx / windLevel.stride));
            const wy = Math.min(windLay.height - 1, Math.floor(ny / windLevel.stride));
            const wTile = Math.floor(wy / WIND_OVERVIEW_TILE_SIZE) * wCols + Math.floor(wx / WIND_OVERVIEW_TILE_SIZE);
            const wCell = (wy % WIND_OVERVIEW_TILE_SIZE) * WIND_OVERVIEW_TILE_SIZE + (wx % WIND_OVERVIEW_TILE_SIZE);
            const [u500, v500, st500] = readWindMode(WIND_500M_AGL_MODE, wTile, wCell);
            const [uTop, vTop, stTop] = mslStatus === STATUS_VALID && aglVal >= 650
              ? readWindMode(WIND_LIFT_MODE, wTile, wCell) : [0, 0, STATUS_NO_LIFT];
            if (st500 !== STATUS_UNAVAILABLE && stTop !== STATUS_UNAVAILABLE && (st500 === STATUS_VALID || stTop === STATUS_VALID)) {
              const both = st500 === STATUS_VALID && stTop === STATUS_VALID;
              windU[fc] = both ? 0.5 * (u500 + uTop) : st500 === STATUS_VALID ? u500 : uTop;
              windV[fc] = both ? 0.5 * (v500 + vTop) : st500 === STATUS_VALID ? v500 : vTop;
              windValid = true;
            }
          }

          const wStar = poolFieldFootprint(wStarReader, nx0, nx1, ny0, ny1, nx, ny);
          const cape = requireCape ? poolFieldFootprint(capeReader, nx0, nx1, ny0, ny1, nx, ny) : null;
          const cloudSupport = lcl.maxCloudTier === CLOUD_SPREADS
            ? SUPPORT_OVERDEVELOPED
            : lcl.maxCloudTier === CLOUD_CUMULUS
              ? SUPPORT_CUMULUS
              : 0;
          const wStarSupport = (wStar.orFlags & (SUPPORT_CUMULUS | SUPPORT_OVERDEVELOPED)) | cloudSupport;

          const met = evaluateXcCellHour({
            isDay: daylight[fc] === 1,
            mslVal, mslStatus, aglVal,
            wStarVal: wStar.val, wStarStatus: wStar.status, wStarSupport,
            lclVal: lcl.val, lclStatus: lcl.status,
            gustVal: gust.maxVal, gustStatus: gust.status,
            precipVal: precip.maxVal, precipStatus: precip.status,
            starStatus,
            starHazardFifteenths: star.maxHazardFifteenths,
            starHazardMissing: (star.orFlags & STAR_HAZARD_MISSING) !== 0,
            reasonVal: null,
            stormVal: precip.maxStormLevel,
            stormStatus: precip.maxStormLevel > 0 ? STATUS_VALID : STATUS_NO_LIFT,
            capeMissing: cape !== null && !isKnownStatus(cape.status),
            windValid,
            groundRefM: cellCrest,
            gustHazardKmh: opts.gustHazardKmh
          });
          if (met.hazard || lowHillsByLcl || (lowHills && Number.isFinite(met.ceilingM) && met.ceilingM - cellCrest < LOW_CLOUD_CLEARANCE_M)) {
            hazard[fc] = 1;
          } else if (met.unavailable) {
            unavailable[fc] = 1;
          }
          if (Number.isFinite(met.ceilingM)) ceilingM[fc] = met.ceilingM;
          climbMps[fc] = met.climbMps;
        }
      }
    });

    for (let i = 0; i < cells; i++) {
      if (!covered[i]) {
        groundM[i] = 0;
        crestM[i] = 0;
        continue;
      }
      const gCenter = Number.isFinite(staticGroundM[i]!)
        ? staticGroundM[i]!
        : Number.isFinite(frame0LiftGroundM[i]!)
          ? frame0LiftGroundM[i]!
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
