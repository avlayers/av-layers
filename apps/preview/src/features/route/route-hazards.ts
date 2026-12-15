import { isHazard, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { routePackSurface } from '@av/contracts/route-pack';
import type { StarFactor } from '@av/soaring';
import { cumulativeM, flightMs, nearestFrame, pointAlong, type RouteFrame, type RouteSample, type SpeedSpan, type Turnpoint } from './route-model';

/** Per-departure unique `(nativeCell, frame)` cap: covers `MAX_ROUTE_M` (500 km) diagonally on a 1 km grid plus frame transitions. */
export const MAX_HAZARD_CELLS = 1024;
/** Leg subdivision length (m) so piecewise-linear grid DDA tracks projected curvature within a few metres. */
const SUBSEG_M = 10_000;
const HOUR_MS = 3_600_000;
const EPS = 1e-9;

/** One reached distance span `[startM, endM]` carrying an evaluated hazard or missing/unread hazard data. */
export interface RouteHazardSpan {
  readonly startM: number;
  readonly endM: number;
  /** Evaluated hazard factor, or `'hazard-data-missing'` when the cell was unread, uncovered, or budget-truncated. */
  readonly hazard: StarFactor | 'unknown';
}

/** One reached distance span `[startM, endM]` tied to a deduplicated sample in `HazardTraversal.samples`. */
interface NativeCellSpan {
  readonly startM: number;
  readonly endM: number;
  /** Index into `samples`, or -1 when off-grid or when the reached ETA has no supporting forecast frame. */
  readonly sampleIndex: number;
}

/** Result of traversing all native donor cells and valid-frame intervals along a single departure. */
interface HazardTraversal {
  readonly samples: RouteSample[];
  readonly spans: NativeCellSpan[];
  readonly truncated: boolean;
  readonly truncatedFromM: number | null;
  readonly reachedEndM: number;
}

interface FrameInterval {
  readonly startMs: number;
  readonly endMs: number;
  readonly id: string;
}

const geometries = new WeakMap<Grid, GridGeometry | null>();

function gridGeometry(grid: Grid): GridGeometry | null {
  let cached = geometries.get(grid);
  if (cached === undefined) {
    try { cached = prepareGridGeometry(grid); } catch { cached = null; }
    geometries.set(grid, cached);
  }
  return cached;
}

function nativeGridOf(build: PinnedBuild): Grid | null {
  return build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid
    ?? routePackSurface(build.manifest.surfaces)?.grid
    ?? null;
}

/** Contiguous support intervals of `nearestFrame(frames, ms)`, in chronological order. */
function frameIntervals(frames: readonly RouteFrame[]): FrameInterval[] {
  const out: FrameInterval[] = [];
  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i]!, prev = frames[i - 1], next = frames[i + 1];
    const own = Math.max(HOUR_MS, cur.stepMs ?? HOUR_MS);
    const after = Math.max(HOUR_MS, next?.stepMs ?? HOUR_MS);
    const upperStep = next && after > own && next.validMs - cur.validMs <= after ? after : own;
    const prevMid = prev ? (prev.validMs + cur.validMs) / 2 : -Infinity;
    const nextMid = next ? (cur.validMs + next.validMs) / 2 : Infinity;
    const startMs = Math.max(cur.validMs - own / 2, prevMid);
    const endMs = Math.min(cur.validMs + upperStep / 2, nextMid);
    if (startMs <= endMs) out.push({ startMs, endMs, id: cur.id });
  }
  return out;
}

/** Liang–Barsky clip of `(x0, y0) -> (x1, y1)` against `[minX, maxX] × [minY, maxY]`, returning `[t0, t1]` or null. */
function clipBox(x0: number, y0: number, x1: number, y1: number, minX: number, maxX: number, minY: number, maxY: number): [number, number] | null {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    !clip(-dx, x0 - minX) || !clip(dx, maxX - x0)
    || !clip(-dy, y0 - minY) || !clip(dy, maxY - y0)
  ) return null;
  return [t0, t1];
}

function clampCol(cx: number, width: number, wrap: boolean): number {
  return wrap ? ((cx % width) + width) % width : Math.max(0, Math.min(width - 1, cx));
}

function clampRow(cy: number, height: number): number {
  return Math.max(0, Math.min(height - 1, cy));
}

/** Native cell coordinate matching `nearerContributor` tie-breaking (`col ± 0.5` owns `(col - 0.5, col + 0.5]`). */
function startCell(v: number, dir: number): number {
  const c = dir > 0 ? Math.floor(v + 0.5) : Math.ceil(v - 0.5);
  return c === 0 ? 0 : c;
}

/**
 * Emits `(col, row, startM, endM)` for every `grid` Voronoi cell `[col ± 0.5, row ± 0.5]` crossed by the
 * straight grid-space segment `(x0, y0) -> (x1, y1)` spanning route distances `[segStartM, segEndM]`.
 * Off-grid portions emit `col = -1, row = -1`.
 */
function ddaSegment(
  grid: Grid,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  segStartM: number,
  segEndM: number,
  emit: (col: number, row: number, startM: number, endM: number) => boolean
): boolean {
  const { width, height } = grid, wrap = !!grid.wrapLongitude;
  const spanM = segEndM - segStartM;
  let gx0 = x0, gx1 = x1;
  if (wrap) {
    gx0 = ((gx0 % width) + width) % width;
    gx1 = ((gx1 % width) + width) % width;
    if (gx1 - gx0 > width / 2) gx1 -= width;
    else if (gx1 - gx0 < -width / 2) gx1 += width;
  }
  const clipped = clipBox(
    gx0, y0, gx1, y1,
    wrap ? -Infinity : 0, wrap ? Infinity : width - 1,
    0, height - 1
  );
  if (!clipped) return emit(-1, -1, segStartM, segEndM);
  const [c0, c1] = clipped;
  if (c0 > EPS && !emit(-1, -1, segStartM, segStartM + spanM * c0)) return false;

  const sx0 = gx0 + (gx1 - gx0) * c0, sy0 = y0 + (y1 - y0) * c0;
  const sx1 = gx0 + (gx1 - gx0) * c1, sy1 = y0 + (y1 - y0) * c1;
  const m0 = segStartM + spanM * c0, m1 = segStartM + spanM * c1, subM = m1 - m0;
  const dx = sx1 - sx0, dy = sy1 - sy0;
  const stepX = dx > EPS ? 1 : dx < -EPS ? -1 : 0;
  const stepY = dy > EPS ? 1 : dy < -EPS ? -1 : 0;
  let cx = startCell(sx0, stepX), cy = startCell(sy0, stepY);

  if (subM <= EPS) {
    if (!emit(clampCol(cx, width, wrap), clampRow(cy, height), m0, m1)) return false;
    if (c1 < 1 - EPS && !emit(-1, -1, segStartM + spanM * c1, segEndM)) return false;
    return true;
  }

  let tMaxX = stepX > 0 ? (cx + 0.5 - sx0) / dx : stepX < 0 ? (cx - 0.5 - sx0) / dx : Infinity;
  let tMaxY = stepY > 0 ? (cy + 0.5 - sy0) / dy : stepY < 0 ? (cy - 0.5 - sy0) / dy : Infinity;
  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Infinity;
  if (tMaxX < EPS) { cx += stepX; tMaxX += tDeltaX; }
  if (tMaxY < EPS) { cy += stepY; tMaxY += tDeltaY; }

  let t = 0;
  while (t < 1 - EPS) {
    const tNext = Math.min(1, tMaxX, tMaxY);
    if (!emit(clampCol(cx, width, wrap), clampRow(cy, height), m0 + subM * t, m0 + subM * tNext)) return false;
    if (tNext >= 1 - EPS) break;
    const hitX = tMaxX <= tNext + EPS, hitY = tMaxY <= tNext + EPS;
    if (hitX) { cx += stepX; tMaxX += tDeltaX; }
    if (hitY) { cy += stepY; tMaxY += tDeltaY; }
    t = tNext;
  }

  if (c1 < 1 - EPS && !emit(-1, -1, segStartM + spanM * c1, segEndM)) return false;
  return true;
}

/** Splits `[startM, endM]` (reached over `[eta0, eta1]`) across `intervals`, emitting `(subStartM, subEndM, etaMid, frameId)`. */
function splitByFrames(
  intervals: readonly FrameInterval[],
  frames: readonly RouteFrame[],
  startM: number,
  endM: number,
  eta0: number,
  eta1: number,
  emit: (subStartM: number, subEndM: number, etaMid: number, frame: string | null) => boolean
): boolean {
  if (!Number.isFinite(eta0) || !Number.isFinite(eta1)) return true;
  if (eta1 <= eta0 + EPS) {
    return emit(startM, endM, eta0, nearestFrame(frames, eta0));
  }
  const dt = eta1 - eta0, dm = endM - startM;
  const distAt = (ms: number) => startM + dm * ((ms - eta0) / dt);
  let cursor = eta0;
  for (const iv of intervals) {
    if (iv.endMs <= cursor + EPS) continue;
    if (iv.startMs >= eta1 - EPS) break;
    if (iv.startMs > cursor + EPS) {
      const gapEnd = Math.min(iv.startMs, eta1);
      if (!emit(distAt(cursor), distAt(gapEnd), (cursor + gapEnd) / 2, null)) return false;
      cursor = gapEnd;
    }
    const ovStart = Math.max(cursor, iv.startMs), ovEnd = Math.min(eta1, iv.endMs);
    if (ovEnd > ovStart + EPS) {
      if (!emit(distAt(ovStart), distAt(ovEnd), (ovStart + ovEnd) / 2, iv.id)) return false;
      cursor = ovEnd;
    }
  }
  if (cursor < eta1 - EPS) {
    if (!emit(distAt(cursor), endM, (cursor + eta1) / 2, null)) return false;
  }
  return true;
}

/** Geographic point inside `(col, row)` for `routePackReads`: route midpoint when it maps to `(col, row)`, else the native cell centre. */
function samplePointForCell(
  grid: Grid,
  geometry: GridGeometry,
  points: readonly Turnpoint[],
  cumulative: readonly number[],
  midM: number,
  col: number,
  row: number
): { lat: number; lon: number; leg: number } {
  const at = pointAlong(points, cumulative, midM);
  const g = geometry.geographicToGrid(at.lat, at.lon);
  if (g) {
    const atCol = clampCol(startCell(g.x, 0), grid.width, !!grid.wrapLongitude);
    const atRow = clampRow(startCell(g.y, 0), grid.height);
    if (atCol === col && atRow === row) return at;
  }
  const center = geometry.gridToGeographic(col, row);
  return center ? { lat: center.lat, lon: center.lon, leg: at.leg } : at;
}

/**
 * Traverses every native donor cell (`native.grid` Voronoi cell) and valid-frame interval crossed by the reached
 * portion of `points` (cut at `stallAtM` and any null leg in `legSpeedMps`), deduplicated by `(nativeCell, frame)`
 * up to `maxCells` unique entries.
 */
export function traverseRouteHazardCells(
  build: PinnedBuild,
  points: readonly Turnpoint[],
  options: {
    readonly startMs: number;
    readonly speedMps: number;
    readonly frames: readonly RouteFrame[];
    readonly legSpeedMps?: readonly (number | null)[];
    readonly speedSpans?: readonly SpeedSpan[];
    readonly stallAtM?: number | null;
    readonly maxCells?: number;
  },
  shared?: { readonly samples: RouteSample[]; readonly seen: Map<string, number> }
): HazardTraversal {
  const cumulative = cumulativeM(points), length = cumulative.at(-1) ?? 0;
  const samples = shared?.samples ?? [], seen = shared?.seen ?? new Map<string, number>();
  const spans: NativeCellSpan[] = [];
  if (points.length < 2 || length <= 0 || !options.frames.length) {
    return { samples, spans, truncated: false, truncatedFromM: null, reachedEndM: 0 };
  }
  const nullLeg = options.legSpeedMps?.indexOf(null) ?? -1;
  const nullLegAtM = nullLeg >= 0 ? cumulative[nullLeg]! : Infinity;
  const nullSpanAtM = options.speedSpans?.find(span => span.speedMps === null)?.startM ?? Infinity;
  const reachedEndM = Math.max(0, Math.min(length, nullLegAtM, nullSpanAtM, options.stallAtM ?? Infinity));
  const grid = nativeGridOf(build), geometry = grid ? gridGeometry(grid) : null;
  if (!grid || !geometry) {
    return { samples, spans: [{ startM: 0, endM: reachedEndM, sampleIndex: -1 }], truncated: false, truncatedFromM: null, reachedEndM };
  }

  const maxCells = options.maxCells ?? MAX_HAZARD_CELLS;
  const intervals = frameIntervals(options.frames);
  const localSeen = new Set<string>();
  let truncated = false, truncatedFromM: number | null = null;

  const recordCellSpan = (col: number, row: number, cellStartM: number, cellEndM: number): boolean => {
    const eta0 = options.startMs + flightMs(cumulative, cellStartM, options.speedMps, options.legSpeedMps, options.speedSpans);
    const eta1 = options.startMs + flightMs(cumulative, cellEndM, options.speedMps, options.legSpeedMps, options.speedSpans);
    if (!Number.isFinite(eta0) || !Number.isFinite(eta1)) return false;
    if (col < 0 || row < 0) {
      spans.push({ startM: cellStartM, endM: cellEndM, sampleIndex: -1 });
      return true;
    }
    const nativeCell = row * grid.width + col;
    return splitByFrames(intervals, options.frames, cellStartM, cellEndM, eta0, eta1, (subStartM, subEndM, etaMid, frame) => {
      if (!frame) {
        spans.push({ startM: subStartM, endM: subEndM, sampleIndex: -1 });
        return true;
      }
      const key = `${nativeCell}|${frame}`;
      if (!localSeen.has(key)) {
        if (localSeen.size >= maxCells) {
          truncated = true;
          truncatedFromM = subStartM;
          return false;
        }
        localSeen.add(key);
      }
      let index = seen.get(key);
      if (index === undefined) {
        const midM = (subStartM + subEndM) / 2;
        const at = samplePointForCell(grid, geometry, points, cumulative, midM, col, row);
        index = samples.push({ atM: midM, lat: at.lat, lon: at.lon, leg: at.leg, etaMs: etaMid, frame }) - 1;
        seen.set(key, index);
      }
      spans.push({ startM: subStartM, endM: subEndM, sampleIndex: index });
      return true;
    });
  };

  if (reachedEndM <= EPS) {
    const p0 = points[0]!, g0 = geometry.geographicToGrid(p0.lat, p0.lon);
    if (g0) ddaSegment(grid, g0.x, g0.y, g0.x, g0.y, 0, 0, recordCellSpan);
    else recordCellSpan(-1, -1, 0, 0);
    return { samples, spans, truncated, truncatedFromM, reachedEndM: 0 };
  }

  outer: for (let leg = 0; leg + 1 < points.length; leg++) {
    const legStart = cumulative[leg]!, legEnd = Math.min(cumulative[leg + 1]!, reachedEndM);
    if (legStart >= reachedEndM - EPS) break;
    if (legEnd <= legStart + EPS) continue;
    const subCount = Math.max(1, Math.ceil((legEnd - legStart) / SUBSEG_M));
    for (let s = 0; s < subCount; s++) {
      const aM = legStart + (legEnd - legStart) * (s / subCount);
      const bM = legStart + (legEnd - legStart) * ((s + 1) / subCount);
      const p0 = pointAlong(points, cumulative, aM), p1 = pointAlong(points, cumulative, bM);
      const g0 = geometry.geographicToGrid(p0.lat, p0.lon), g1 = geometry.geographicToGrid(p1.lat, p1.lon);
      const ok = g0 && g1
        ? ddaSegment(grid, g0.x, g0.y, g1.x, g1.y, aM, bM, recordCellSpan)
        : recordCellSpan(-1, -1, aM, bM);
      if (!ok) break outer;
    }
  }

  return { samples, spans, truncated, truncatedFromM, reachedEndM };
}

/**
 * Converts a `HazardTraversal` and its read `values` into coalesced `RouteHazardSpan`s (evaluated hazards and
 * `'hazard-data-missing'` spans for unread, uncovered, or budget-truncated stretches).
 */
export function collectHazardSpans(
  traversal: HazardTraversal,
  values: readonly (RouteSampleValues | null)[]
): RouteHazardSpan[] {
  const out: RouteHazardSpan[] = [];
  const push = (startM: number, endM: number, hazard: StarFactor | 'unknown') => {
    const last = out.at(-1);
    if (last && last.hazard === hazard && startM <= last.endM + 1e-6) {
      out[out.length - 1] = { startM: last.startM, endM: Math.max(last.endM, endM), hazard };
    } else {
      out.push({ startM, endM, hazard });
    }
  };
  for (const span of traversal.spans) {
    if (span.sampleIndex < 0) {
      push(span.startM, span.endM, 'hazard-data-missing');
      continue;
    }
    const value = values[span.sampleIndex];
    if (isHazard(value)) push(span.startM, span.endM, value!.hazard!);
    else if (!value || !value.covered || value.hazard === 'hazard-data-missing') push(span.startM, span.endM, 'hazard-data-missing');
  }
  if (traversal.truncated && traversal.truncatedFromM !== null) {
    push(traversal.truncatedFromM, traversal.reachedEndM, 'hazard-data-missing');
  }
  return out;
}

/**
 * Propagates crossed `hazardSpans` into profile column values for `RouteProfileChart` without increasing column count:
 * any reached column whose span overlaps a crossed hazard (or missing hazard span) inherits it.
 */
export function applyHazardSpans(
  samples: readonly RouteSample[],
  values: readonly (RouteSampleValues | null)[],
  lengthM: number,
  hazardSpans?: readonly RouteHazardSpan[]
): (RouteSampleValues | null)[] {
  if (!hazardSpans?.length) return [...values];
  return values.map((value, i) => {
    const sample = samples[i];
    if (!sample || !Number.isFinite(sample.etaMs) || !value || isHazard(value)) return value;
    const colStart = i === 0 ? 0 : (samples[i - 1]!.atM + sample.atM) / 2;
    const colEnd = i === samples.length - 1 ? lengthM : (sample.atM + samples[i + 1]!.atM) / 2;
    let found: StarFactor | 'unknown' | null = null;
    for (const span of hazardSpans) {
      const overlaps = span.endM > span.startM
        ? span.endM > colStart + 1e-6 && span.startM < colEnd - 1e-6
        : span.startM >= colStart - 1e-6 && span.startM <= colEnd + 1e-6;
      if (!overlaps) continue;
      if (span.hazard !== 'hazard-data-missing') return { ...value, hazard: span.hazard };
      found = 'hazard-data-missing';
    }
    return found && value.hazard === null ? { ...value, hazard: found } : value;
  });
}
