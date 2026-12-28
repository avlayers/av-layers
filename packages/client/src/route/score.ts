import { distanceM } from '@av/contracts/geometry';
import type { Turnpoint } from './model.ts';

/** Minimum leg share for a World XContest FAI triangle (28%). */
export const FAI_MIN_SHARE = 0.28;
export const MIN_SECTOR_BASE_M = 50;
/** Classic World XContest closing tolerance for an open-closing triangle (20% of perimeter). */
const TRIANGLE_CLOSING_SHARE = 0.2;
/** World XContest closed-circuit closing tolerance (5% of perimeter). */
const CLOSED_CIRCUIT_SHARE = 0.05;
/** Minimum leg share below which a near-closed triangle is treated as an out-and-return. */
const FLAT_MIN_SHARE = 0.05;
/** World XContest free-flight open distance counts at most 3 interior turnpoints (4 legs). */
const MAX_OPEN_LEGS = 4;

type XcTaskKind = 'open' | 'flat' | 'fai';
interface XcRouteScore {
  readonly kind: XcTaskKind;
  readonly closed: boolean;
  /** Total flown distance along all route legs (m). */
  readonly totalDistanceM: number;
  /** Scored XC distance (m) used for points. */
  readonly scoredDistanceM: number;
  /** XContest multiplier (1.0 open, 1.2 flat, 1.4 closed flat / open-closing FAI, 1.6 closed FAI). */
  readonly multiplier: number;
  /** XC score (`scoredDistanceKm * multiplier`). */
  readonly points: number;
  /** Closing gap (m) for the active triangle, or start-to-end distance on open routes. */
  readonly closingGapM: number;
  /** Three vertices of the scored triangle, or null for non-triangles. */
  readonly triangle: readonly [Turnpoint, Turnpoint, Turnpoint] | null;
  /** Perimeter of `triangle` (m). */
  readonly trianglePerimeterM: number;
  /** Center of the closing rings (optimal triangle start vertex), or null for non-triangles. */
  readonly closingCenter: Turnpoint | null;
  /** Outer 20% triangle closing radius (m). */
  readonly closingRadius20M: number;
  /** Inner 5% closed-circuit radius (m); 0 on 3-point routes where <5% collapses to O&R. */
  readonly closingRadius5M: number;
}

function pathDistanceM(points: readonly Turnpoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceM(points[i - 1]!, points[i]!);
  return total;
}

/** Longest chronological chain using at most `MAX_OPEN_LEGS` legs (World XContest 3-turnpoint free flight). */
function maxOpenDistanceM(dist: Float64Array, n: number): number {
  let prev = new Float64Array(n);
  let best = 0;
  for (let leg = 1; leg <= MAX_OPEN_LEGS; leg++) {
    const next = new Float64Array(n);
    for (let j = leg; j < n; j++) {
      let max = 0;
      for (let i = leg - 1; i < j; i++) {
        const d = prev[i]! + dist[i * n + j]!;
        if (d > max) max = d;
      }
      next[j] = max;
      if (max > best) best = max;
    }
    prev = next;
  }
  return best;
}

/**
 * Classifies and scores `points` under World XContest / FAI rules and resolves the active
 * triangle vertices and closing rings for map overlays. Non-triangles emit no overlays.
 */
export function scoreRoute(points: readonly Turnpoint[]): XcRouteScore {
  const n = points.length;
  if (n < 2) {
    return {
      kind: 'open',
      closed: false,
      totalDistanceM: 0,
      scoredDistanceM: 0,
      multiplier: 1,
      points: 0,
      closingGapM: 0,
      triangle: null,
      trianglePerimeterM: 0,
      closingCenter: null,
      closingRadius20M: 0,
      closingRadius5M: 0
    };
  }

  const totalDistanceM = pathDistanceM(points);
  const start = points[0]!;
  const end = points.at(-1)!;
  const endToEndM = distanceM(start, end);

  if (n === 2) {
    return {
      kind: 'open',
      closed: false,
      totalDistanceM,
      scoredDistanceM: totalDistanceM,
      multiplier: 1,
      points: totalDistanceM / 1000,
      closingGapM: endToEndM,
      triangle: null,
      trianglePerimeterM: 0,
      closingCenter: null,
      closingRadius20M: 0,
      closingRadius5M: 0
    };
  }

  // Precompute pairwise distances across all turnpoints (N <= 30).
  const dist = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = distanceM(points[i]!, points[j]!);
      dist[i * n + j] = d;
      dist[j * n + i] = d;
    }
  }

  // World XContest 3-TP free-flight baseline (up to 4 legs) so curved/freehand triangles aren't beaten by a 20-leg sum.
  const openDistM = n <= MAX_OPEN_LEGS + 1 ? totalDistanceM : maxOpenDistanceM(dist, n);

  // Best chronological closing pair `(s, f)` with `0 <= s <= i` and `k <= f < n` for every `(i, k)` in O(N²).
  const minGap = new Float64Array(n * n);
  const minStart = new Uint8Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let k = n - 1; k >= i; k--) {
      let bestG = dist[i * n + k]!;
      let bestS = i;
      if (i > 0) {
        const upG = minGap[(i - 1) * n + k]!;
        if (upG < bestG) { bestG = upG; bestS = minStart[(i - 1) * n + k]!; }
      }
      if (k + 1 < n) {
        const rightG = minGap[i * n + (k + 1)]!;
        if (rightG < bestG) { bestG = rightG; bestS = minStart[i * n + (k + 1)]!; }
      }
      minGap[i * n + k] = bestG;
      minStart[i * n + k] = bestS;
    }
  }

  let bestKind: XcTaskKind = 'open';
  let bestClosed = false;
  let bestMult = 1;
  let bestScoredM = openDistM;
  let bestPoints = openDistM / 1000;
  let bestGapM = endToEndM;
  let bestTri: readonly [Turnpoint, Turnpoint, Turnpoint] | null = null;
  let bestPerimM = 0;
  let bestCloseCenter: Turnpoint | null = null;

  for (let i = 0; i < n - 2; i++) {
    for (let j = i + 1; j < n - 1; j++) {
      const dij = dist[i * n + j]!;
      if (dij < MIN_SECTOR_BASE_M) continue;
      for (let k = j + 1; k < n; k++) {
        const djk = dist[j * n + k]!;
        const dki = dist[k * n + i]!;
        const minLeg = Math.min(dij, djk, dki);
        if (minLeg < MIN_SECTOR_BASE_M) continue;
        const perim = dij + djk + dki;
        const gap = minGap[i * n + k]!;
        if (gap > perim * TRIANGLE_CLOSING_SHARE) continue;
        const minShare = minLeg / perim;
        if (minShare < FLAT_MIN_SHARE) continue;

        const closed = gap <= perim * CLOSED_CIRCUIT_SHARE;
        const kind: XcTaskKind = minShare >= FAI_MIN_SHARE ? 'fai' : 'flat';
        const multiplier = kind === 'fai' ? (closed ? 1.6 : 1.4) : (closed ? 1.4 : 1.2);
        const scoredM = Math.max(0, perim - gap);
        const pts = (scoredM / 1000) * multiplier;

        if (pts > bestPoints + 1e-9 || (Math.abs(pts - bestPoints) <= 1e-9 && bestKind === 'open')) {
          bestKind = kind;
          bestClosed = closed;
          bestMult = multiplier;
          bestScoredM = scoredM;
          bestPoints = pts;
          bestGapM = gap;
          bestTri = [points[i]!, points[j]!, points[k]!];
          bestPerimM = perim;
          bestCloseCenter = points[minStart[i * n + k]!]!;
        }
      }
    }
  }

  const isTriangle = bestTri !== null;
  // On a 3-point route, pulling the 3rd point inside 5% of start collapses the triangle into an O&R, so omit the 5% ring.
  const showInnerRing = isTriangle && n >= 4;

  return {
    kind: bestKind,
    closed: bestClosed,
    totalDistanceM,
    scoredDistanceM: bestScoredM,
    multiplier: bestMult,
    points: bestPoints,
    closingGapM: bestGapM,
    triangle: bestTri,
    trianglePerimeterM: bestPerimM,
    closingCenter: isTriangle ? bestCloseCenter : null,
    closingRadius20M: isTriangle ? bestPerimM * TRIANGLE_CLOSING_SHARE : 0,
    closingRadius5M: showInnerRing ? bestPerimM * CLOSED_CIRCUIT_SHARE : 0
  };
}
