// Banded field contours (inversion lids, cloud decks) and structured temperature contours
// with their connected components and label candidates.

import type { HourSampling } from './internal-meteo.ts';
import {
  celsiusToFahrenheit,
  convertQuantity,
  type UnitSystem,
} from './windgram-format.ts';
import { crossings, sampleField, sampleHeight, type Point } from './windgram-sampling.ts';
import { heightToY, yToHeight, type WindgramScale } from './windgram-vertical.ts';
import { hourX } from './windgram-time-axis.ts';

interface ContourSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface ContourComponent {
  segments: ContourSegment[];
  candidates: Point[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface TemperatureContour {
  temperatureF: number;
  path: string;
  labels: { x: number; y: number }[];
  segments: ContourSegment[];
  components: ContourComponent[];
}

const round = (n: number) => Math.round(n * 100) / 100;
const contourPointKey = (x: number, y: number) => Math.round(x * 100) * 1_048_576 + Math.round(y * 100);

function closestOnSegment(point: Point, segment: ContourSegment): Point {
  const dx = segment.x2 - segment.x1, dy = segment.y2 - segment.y1;
  const lengthSquared = dx * dx + dy * dy;
  const fraction = lengthSquared
    ? Math.max(0, Math.min(1, ((point.x - segment.x1) * dx + (point.y - segment.y1) * dy) / lengthSquared))
    : 0;
  return { x: segment.x1 + fraction * dx, y: segment.y1 + fraction * dy };
}

/**
 * Groups marching-square contour segments into connected components by shared
 * rounded endpoints (preserving existing connectivity tolerance) and attaches
 * physical crossing label candidates within 6 px (`distanceSquared <= 36`).
 */
function buildContourComponentsFromSegments(
  segments: readonly ContourSegment[],
  labels: readonly Point[],
): ContourComponent[] {
  const parent = new Int32Array(segments.length);
  for (let i = 0; i < segments.length; i++) parent[i] = i;
  const root = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  };
  const endpoint = new Map<number, number>();
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    const k1 = contourPointKey(segment.x1, segment.y1);
    const p1 = endpoint.get(k1);
    if (p1 !== undefined) parent[root(i)] = root(p1);
    else endpoint.set(k1, i);
    const k2 = contourPointKey(segment.x2, segment.y2);
    const p2 = endpoint.get(k2);
    if (p2 !== undefined) parent[root(i)] = root(p2);
    else endpoint.set(k2, i);
  }
  const groups = new Map<number, ContourComponent>();
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    const id = root(i);
    let group = groups.get(id);
    if (!group) {
      group = { segments: [], candidates: [], minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      groups.set(id, group);
    }
    group.segments.push(segment);
    group.minX = Math.min(group.minX, segment.x1, segment.x2);
    group.maxX = Math.max(group.maxX, segment.x1, segment.x2);
    group.minY = Math.min(group.minY, segment.y1, segment.y2);
    group.maxY = Math.max(group.maxY, segment.y1, segment.y2);
  }
  const components = [...groups.values()];
  for (const candidate of labels) {
    let nearest: { component: ContourComponent; point: Point; distanceSquared: number } | null = null;
    for (const component of components) {
      for (const segment of component.segments) {
        const point = closestOnSegment(candidate, segment);
        const distanceSquared = (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2;
        if (!nearest || distanceSquared < nearest.distanceSquared) nearest = { component, point, distanceSquared };
      }
    }
    // Physical crossing candidates can differ slightly from the sampled line;
    // keep each label on its own branch and hour column.
    if (nearest && nearest.distanceSquared <= 36) nearest.component.candidates.push(nearest.point);
  }
  return components;
}

/**
 * Pairs the items of two neighbouring hours one to one by their overlap in height (`span`: low and high end), most overlap
 * first, never crossing (by the high end); `may` rules out pairs.
 */
export function pairByOverlap<T>(a: readonly T[], b: readonly T[], span: (item: T) => readonly [number, number], may = (_p: T, _q: T) => true): (readonly [T, T])[] {
  const pairs = a.flatMap(p => b.map(q => [p, q, Math.min(span(p)[1], span(q)[1]) - Math.max(span(p)[0], span(q)[0])] as const))
    .filter(([p, q, v]) => v > 0 && may(p, q)).sort((x, y) => y[2] - x[2]);
  const taken: (readonly [T, T])[] = [];
  for (const [p, q] of pairs) if (!taken.some(([s, o]) => s === p || o === q || (span(s)[1] - span(p)[1]) * (span(o)[1] - span(q)[1]) < 0)) taken.push([p, q]);
  return taken;
}

/** One height band of an hour's field, in px above the plot bottom. */
export interface FieldBand { readonly lo: number; readonly hi: number; readonly value: number }

/**
 * The bands `fraction` of the way from hour `a` to hour `b`. Bands that overlap pair one to one (most overlap first, never
 * crossing) and slide base to base, top to top; a band with no partner rounds off on its middle by the half-way point. A null
 * hour has no profile: the other hour's bands hold to the half-way point.
 */
export function bandsBetween(a: readonly FieldBand[] | null, b: readonly FieldBand[] | null, fraction: number): readonly FieldBand[] | null {
  if (fraction <= 0 || !b) return fraction <= 0.5 ? a : null;
  if (fraction >= 1 || !a) return fraction >= 0.5 ? b : null;
  const taken = pairByOverlap(a, b, band => [band.lo, band.hi]);
  const mix = (u: number, v: number) => u + (v - u) * fraction;
  const out = taken.map(([p, q]) => ({ lo: mix(p.lo, q.lo), hi: mix(p.hi, q.hi), value: mix(p.value, q.value) }));
  const close = (band: FieldBand, k: number) => {
    const mid = (band.lo + band.hi) / 2, half = (band.hi - band.lo) / 2 * Math.sqrt(k);
    if (k > 0) out.push({ lo: mid - half, hi: mid + half, value: band.value });
  };
  for (const p of a) if (!taken.some(([q]) => q === p)) close(p, 1 - 2 * fraction);
  for (const q of b) if (!taken.some(([, p]) => p === q)) close(q, 2 * fraction - 1);
  return out;
}

/**
 * Signed px inside the `bands` that reach `threshold` at `distancePx`, for contouring at 0. A value short of the threshold
 * counts 24 px per unit outside, so a change of value between hours lands where it crosses. Null without a profile.
 */
export function bandField(bands: readonly FieldBand[] | null, distancePx: number, threshold: number): number | null {
  if (!bands) return null;
  let field = -64;
  for (const { lo, hi, value } of bands) field = Math.max(field, Math.min(distancePx - lo, hi - distancePx, (value - threshold) * 24));
  return field;
}

/**
 * Banded field paths: band i covers values from `thresholds[i]` up to the next threshold.
 * Keeps missing vertical intervals (NaN nodes) open and keeps missing intervals
 * in one hour separate from adjacent hours.
 */
export function buildStabilityFieldPaths(args: {
  nodesByHour: readonly (readonly { distanceFromBottomPx: number; value: number }[])[];
  hours: readonly { x: number }[];
  columnWidth: number;
  plotTop: number;
  plotBottom: number;
  leftBound?: number;
  rightBound?: number;
  thresholds: readonly number[];
  classNames: readonly string[];
  /**
   * Replaces the fixed-height blend of neighbouring hours (`nodesByHour` then only counts the hours): the field `fraction`
   * of the way from hour `lower` to `upper`, signed for each threshold (0 and up inside, null without data).
   */
  between?: (lower: number, upper: number, fraction: number) => (distancePx: number, threshold: number) => number | null;
}): Record<string, string> {
  const hourCount = args.nodesByHour.length;
  if (hourCount === 0) return {};
  const columnsPerHour = 8;
  const rowHeightPx = 3;

  const valueAt = (hourIndex: number, distancePx: number): number | null => {
    const nodes = args.nodesByHour[hourIndex];
    if (!nodes.length) return null;
    return sampleField(nodes, Math.min(distancePx, nodes[nodes.length - 1].distanceFromBottomPx), 'distanceFromBottomPx');
  };

  const columns = hourCount * columnsPerHour;
  const times = Array.from({ length: columns + 1 }, (_, column) => {
    const time = Math.min(hourCount - 1, Math.max(0, column / columnsPerHour - 0.5));
    const lower = Math.floor(time);
    return { lower, upper: Math.ceil(time), fraction: time - lower };
  });
  const plotHeight = args.plotBottom - args.plotTop;
  const rows = Math.max(1, Math.ceil(plotHeight / rowHeightPx));
  // A `between` field is signed per threshold (inside at 0 and up), so each threshold samples its own grid.
  const fields = args.between && times.map(({ lower, upper, fraction }) => args.between!(lower, upper, fraction));
  const sample = (threshold: number) => Array.from({ length: rows + 1 }, (_, row) => {
    const distancePx = plotHeight - (row / rows) * plotHeight;
    if (fields) return fields.map(field => field(distancePx, threshold));
    const atHour = args.nodesByHour.map((_, hourIndex) => valueAt(hourIndex, distancePx));
    return times.map(({ lower, upper, fraction }) => {
      const a = atHour[lower], b = atHour[upper];
      if (lower === upper) return a;
      if (a === null) return fraction >= 0.5 ? b : null;
      if (b === null) return fraction <= 0.5 ? a : null;
      return a + (b - a) * fraction;
    });
  });
  const values = fields ? null : sample(0);

  const xOf = (column: number) => hourX(args.hours, column / columns * hourCount - 0.5, args.columnWidth);
  const left = Math.max(args.leftBound ?? -Infinity, xOf(0));
  const right = Math.min(args.rightBound ?? Infinity, xOf(columns));
  if (right <= left) return {};
  const yOf = (row: number) => args.plotTop + (row / rows) * plotHeight;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const shortNum = (v: number) => Number(v.toFixed(1));

  const rings = (threshold: number) => {
    const grid = values ?? sample(threshold), t = values ? threshold : 0;
    const inside = (r: number, c: number) => {
      const v = grid[r][c];
      return v !== null && v >= t;
    };
    const fraction = (a: number | null, b: number | null) => a === null || b === null || a === b ? 0.5 : clamp01((t - a) / (b - a));
    type Seg = { from: [number, number]; to: [number, number]; used: boolean };
    const allSegments: Seg[] = [];
    const byStart = new Map<string, Seg[]>();
    const key = (point: [number, number]) => `${point[0].toFixed(3)},${point[1].toFixed(3)}`;
    const addSegment = (from: [number, number], to: [number, number]) => {
      const fromKey = key(from);
      if (fromKey === key(to)) return;
      const segment: Seg = { from, to, used: false };
      allSegments.push(segment);
      const queue = byStart.get(fromKey);
      if (queue) queue.push(segment);
      else byStart.set(fromKey, [segment]);
    };
    const insideAt = (r: number, c: number) => r >= 0 && r <= rows && c >= 0 && c <= columns && inside(r, c);
    const valAt = (r: number, c: number) => (r >= 0 && r <= rows && c >= 0 && c <= columns ? grid[r][c] : null);
    const clampX = (x: number) => Math.min(right, Math.max(left, x));
    const clampY = (y: number) => Math.min(args.plotBottom, Math.max(args.plotTop, y));

    const saddleCentreInside = (r: number, c: number) => {
      const corners = [valAt(r, c), valAt(r, c + 1), valAt(r + 1, c + 1), valAt(r + 1, c)].filter((v): v is number => v !== null);
      if (corners.length === 0) return false;
      const mean = corners.reduce((sum, v) => sum + v, 0) / corners.length;
      return corners.length === 4 && mean >= t;
    };

    for (let r = -1; r <= rows; r += 1) {
      for (let c = -1; c <= columns; c += 1) {
        const tl = insideAt(r, c);
        const tr = insideAt(r, c + 1);
        const br = insideAt(r + 1, c + 1);
        const bl = insideAt(r + 1, c);
        const caseIndex = (tl ? 8 : 0) | (tr ? 4 : 0) | (br ? 2 : 0) | (bl ? 1 : 0);
        if (caseIndex === 0 || caseIndex === 15) continue;
        const vTL = valAt(r, c);
        const vTR = valAt(r, c + 1);
        const vBR = valAt(r + 1, c + 1);
        const vBL = valAt(r + 1, c);
        const topPt: [number, number] = [clampX(xOf(c + fraction(vTL, vTR))), clampY(yOf(r))];
        const bottomPt: [number, number] = [clampX(xOf(c + fraction(vBL, vBR))), clampY(yOf(r + 1))];
        const leftPt: [number, number] = [clampX(xOf(c)), clampY(yOf(r + fraction(vTL, vBL)))];
        const rightPt: [number, number] = [clampX(xOf(c + 1)), clampY(yOf(r + fraction(vTR, vBR)))];
        switch (caseIndex) {
          case 1: addSegment(leftPt, bottomPt); break;
          case 2: addSegment(bottomPt, rightPt); break;
          case 3: addSegment(leftPt, rightPt); break;
          case 4: addSegment(rightPt, topPt); break;
          case 6: addSegment(bottomPt, topPt); break;
          case 7: addSegment(leftPt, topPt); break;
          case 8: addSegment(topPt, leftPt); break;
          case 9: addSegment(topPt, bottomPt); break;
          case 11: addSegment(topPt, rightPt); break;
          case 12: addSegment(rightPt, leftPt); break;
          case 13: addSegment(rightPt, bottomPt); break;
          case 14: addSegment(bottomPt, leftPt); break;
          case 5:
            if (saddleCentreInside(r, c)) { addSegment(leftPt, topPt); addSegment(rightPt, bottomPt); }
            else { addSegment(leftPt, bottomPt); addSegment(rightPt, topPt); }
            break;
          case 10:
            if (saddleCentreInside(r, c)) { addSegment(topPt, rightPt); addSegment(bottomPt, leftPt); }
            else { addSegment(topPt, leftPt); addSegment(bottomPt, rightPt); }
            break;
        }
      }
    }
    const takeFrom = (pointKey: string) => {
      const queue = byStart.get(pointKey);
      if (!queue) return null;
      while (queue.length > 0) {
        const candidate = queue[queue.length - 1];
        if (!candidate.used) return candidate;
        queue.pop();
      }
      return null;
    };
    const out: [number, number][][] = [];
    for (const first of allSegments) {
      if (first.used) continue;
      const ring: [number, number][] = [first.from];
      let current: Seg | null = first;
      while (current) {
        current.used = true;
        ring.push(current.to);
        current = takeFrom(key(current.to));
      }
      if (ring.length >= 4) out.push(ring);
    }
    return out;
  };

  const ringCache = new Map<number, [number, number][][]>();
  const ringsAt = (t: number) => {
    let cached = ringCache.get(t);
    if (!cached) {
      cached = rings(t);
      ringCache.set(t, cached);
    }
    return cached;
  };

  const toPath = (ringSets: [number, number][][][]) => {
    const parts: string[] = [];
    for (const set of ringSets) {
      for (const ring of set) {
        const rounded: [number, number][] = [];
        for (const point of ring) {
          const x = shortNum(point[0]);
          const y = shortNum(point[1]);
          const last = rounded[rounded.length - 1];
          if (last && last[0] === x && last[1] === y) continue;
          const beforeLast = rounded[rounded.length - 2];
          if (last && beforeLast) {
            const cross = (last[0] - beforeLast[0]) * (y - beforeLast[1]) - (last[1] - beforeLast[1]) * (x - beforeLast[0]);
            if (Math.abs(cross) < 0.35) {
              last[0] = x;
              last[1] = y;
              continue;
            }
          }
          rounded.push([x, y]);
        }
        if (rounded.length >= 3) {
          parts.push(rounded.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x} ${y}`).join('') + 'Z');
        }
      }
    }
    return parts.join('');
  };

  const result: Record<string, string> = {};
  const { thresholds, classNames } = args;
  classNames.forEach((className, i) => {
    const path = toPath(i + 1 < thresholds.length ? [ringsAt(thresholds[i]!), ringsAt(thresholds[i + 1]!)] : [ringsAt(thresholds[i]!)]);
    if (path !== '') result[className] = path;
  });
  return result;
}

/**
 * Marching squares over the actual temperature field, with null cells left open.
 * Returns structured segments and connected components alongside the SVG path string.
 */
export function temperatureContours(
  view: WindgramScale & {
    plotHeight: number;
    columnWidth: number;
    hours: readonly { validAt: string; x: number }[];
    sampling: readonly HourSampling[];
    leftBound?: number;
    rightBound?: number;
  },
  system: UnitSystem,
): TemperatureContour[] {
  const hourCount = view.hours.length;
  if (hourCount < 2) return [];
  let minTempC = Infinity;
  let maxTempC = -Infinity;
  for (let h = 0; h < view.sampling.length; h++) {
    const nodes = view.sampling[h]!.temperatureC;
    for (let i = 0; i < nodes.length; i++) {
      const v = nodes[i]!.value;
      if (Number.isFinite(v)) {
        if (v < minTempC) minTempC = v;
        if (v > maxTempC) maxTempC = v;
      }
    }
  }
  if (!Number.isFinite(minTempC)) return [];

  const metric = system === 'metric';
  const step = metric ? 5 : 8;
  const low = Math.floor(convertQuantity(minTempC, 'temperature', system)! / step) * step;
  const high = Math.ceil(convertQuantity(maxTempC, 'temperature', system)! / step) * step;
  const cols = Math.max(2, (hourCount - 1) * 8);
  const rows = Math.ceil(view.plotHeight / 4);
  const stride = cols + 1;
  const colLower = new Int32Array(stride);
  const colUpper = new Int32Array(stride);
  const colFrac = new Float64Array(stride);
  const xs = new Float64Array(stride);
  for (let c = 0; c <= cols; c++) {
    const time = ((hourCount - 1) * c) / cols;
    const lower = Math.floor(time);
    colLower[c] = lower;
    colUpper[c] = Math.ceil(time);
    colFrac[c] = time - lower;
    xs[c] = hourX(view.hours, time, view.columnWidth);
  }
  const ys = new Float64Array(rows + 1);
  const atHour = new Float64Array(hourCount);
  const grid = new Float64Array((rows + 1) * stride);
  for (let r = 0; r <= rows; r++) {
    const y = view.top + (view.plotHeight * r) / rows;
    ys[r] = y;
    const z = yToHeight(view, y);
    for (let h = 0; h < hourCount; h++) {
      const sampled = sampleHeight(view.sampling[h]!.temperatureC, z);
      atHour[h] = sampled === null ? NaN : sampled;
    }
    const rowOffset = r * stride;
    for (let c = 0; c <= cols; c++) {
      const a = atHour[colLower[c]!]!;
      const b = atHour[colUpper[c]!]!;
      grid[rowOffset + c] = Number.isNaN(a) || Number.isNaN(b) ? NaN : a + (b - a) * colFrac[c]!;
    }
  }

  const labelHours = new Set<number>();
  let lastLabelTime = -Infinity;
  view.hours.forEach((h, i) => {
    if (i === 0 && hourCount >= 3) return;
    const time = Date.parse(h.validAt);
    if (time - lastLabelTime >= 3 * 3_600_000) {
      labelHours.add(i);
      lastLabelTime = time;
    }
  });
  const edgeX = new Float64Array(4);
  const edgeY = new Float64Array(4);
  const xMin = view.leftBound ?? -Infinity;
  const xMax = view.rightBound ?? Infinity;
  const contours: TemperatureContour[] = [];
  for (let value = low; value <= high; value += step) {
    // Preserve operation order at exact-threshold corners: /1.8 can round to
    // the other side of a sample and change marching-square connectivity.
    const target = metric ? value : ((value - 32) * 5) / 9;
    const f = metric ? celsiusToFahrenheit(target) : value;
    const segments: ContourSegment[] = [];
    const pathParts: string[] = [];
    const addLineCoords = (rawAx: number, rawAy: number, rawBx: number, rawBy: number) => {
      let ax = rawAx, ay = rawAy, bx = rawBx, by = rawBy;
      if (Math.max(ax, bx) < xMin || Math.min(ax, bx) > xMax) return;
      const dx = bx - ax;
      if (dx !== 0) {
        if (ax < xMin) { ay += ((xMin - ax) / dx) * (by - ay); ax = xMin; }
        else if (ax > xMax) { ay += ((xMax - ax) / dx) * (by - ay); ax = xMax; }
        const dx2 = bx - ax;
        if (dx2 !== 0) {
          if (bx < xMin) { by = ay + ((xMin - ax) / dx2) * (by - ay); bx = xMin; }
          else if (bx > xMax) { by = ay + ((xMax - ax) / dx2) * (by - ay); bx = xMax; }
        }
      }
      const x1 = round(ax), y1 = round(ay), x2 = round(bx), y2 = round(by);
      if (x1 === x2 && y1 === y2) return;
      segments.push({ x1, y1, x2, y2 });
      pathParts.push(`M${x1},${y1}L${x2},${y2}`);
    };
    for (let r = 0; r < rows; r++) {
      const y0 = ys[r]!, y1 = ys[r + 1]!;
      const rowBase = r * stride;
      for (let c = 0; c < cols; c++) {
        const idx = rowBase + c;
        const v0 = grid[idx]!;
        const v1 = grid[idx + 1]!;
        const v2 = grid[idx + stride + 1]!;
        const v3 = grid[idx + stride]!;
        if (Number.isNaN(v0) || Number.isNaN(v1) || Number.isNaN(v2) || Number.isNaN(v3)) continue;
        const b0 = v0 >= target;
        const b1 = v1 >= target;
        const b2 = v2 >= target;
        const b3 = v3 >= target;
        if (b0 === b1 && b1 === b2 && b2 === b3) continue;
        const x0 = xs[c]!, x1 = xs[c + 1]!;
        let edgeCount = 0;
        if (b0 !== b1) {
          edgeX[edgeCount] = x0 + (x1 - x0) * ((target - v0) / (v1 - v0));
          edgeY[edgeCount++] = y0;
        }
        if (b1 !== b2) {
          edgeX[edgeCount] = x1;
          edgeY[edgeCount++] = y0 + (y1 - y0) * ((target - v1) / (v2 - v1));
        }
        if (b2 !== b3) {
          edgeX[edgeCount] = x1 + (x0 - x1) * ((target - v2) / (v3 - v2));
          edgeY[edgeCount++] = y1;
        }
        if (b3 !== b0) {
          edgeX[edgeCount] = x0;
          edgeY[edgeCount++] = y1 + (y0 - y1) * ((target - v3) / (v0 - v3));
        }
        if (edgeCount === 2) {
          addLineCoords(edgeX[0]!, edgeY[0]!, edgeX[1]!, edgeY[1]!);
        } else if (edgeCount === 4) {
          // Resolve saddles by their centre; preserve both independent branches.
          const sameAsTopLeft = ((v0 + v1 + v2 + v3) / 4 >= target) === b0;
          if (sameAsTopLeft) {
            addLineCoords(edgeX[0]!, edgeY[0]!, edgeX[1]!, edgeY[1]!);
            addLineCoords(edgeX[2]!, edgeY[2]!, edgeX[3]!, edgeY[3]!);
          } else {
            addLineCoords(edgeX[0]!, edgeY[0]!, edgeX[3]!, edgeY[3]!);
            addLineCoords(edgeX[1]!, edgeY[1]!, edgeX[2]!, edgeY[2]!);
          }
        }
      }
    }
    const labels = view.hours.flatMap((h, i) =>
      labelHours.has(i) && h.x >= xMin && h.x <= xMax
        ? crossings(view.sampling[i]!.temperatureC, target)
            .filter(z => z >= view.floorM && z <= view.topM)
            .map((z) => ({ x: h.x, y: heightToY(view, z) }))
        : [],
    );
    if (segments.length || labels.length) {
      const components = buildContourComponentsFromSegments(segments, labels);
      contours.push({
        temperatureF: f,
        path: pathParts.join(''),
        labels,
        segments,
        components,
      });
    }
  }
  return contours;
}
