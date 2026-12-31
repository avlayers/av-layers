import type { XcRouteMode } from './xc-polars.ts';
import { MINUTE_MS } from './time.js';
import { bearingDeg, distanceM, EARTH_RADIUS_M, lonNear, type GeographicPoint } from './geometry.js';

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** Shared Okabe-Ito FAI sector and closing-ring hex tokens (`[halo, red, green, blue, ring]`). */
export const FAI_COLORS = {
  dark: ['#0a1524', '#e87ab4', '#ff9640', '#56b4e9', '#fde047'] as const,
  light: ['#ffffff', '#b03070', '#c95b00', '#0072b2', '#a16207'] as const
} as const;

/** Minimum leg share for a World XContest FAI triangle (28%). */
export const FAI_MIN_SHARE = 0.28;
const TRIANGLE_CLOSING_SHARE = 0.2;
const CLOSED_CIRCUIT_SHARE = 0.05;
export const FLAT_MIN_SHARE = 0.05;
export const MIN_GEOM_M = 50;
const MAX_OPEN_LEGS = 4;

// World XContest §§2.5, 4.1, 4.2. Suggested triangles close at launch.
export const XC_MULTIPLIERS: Readonly<Record<XcRouteMode, number>> = { fai: 1.6, flat: 1.4, oar: 1, open: 1 };
const UNCLOSED_MULTIPLIERS = { fai: 1.4, flat: 1.2 } as const;

type XcTaskKind = 'open' | 'flat' | 'fai';
export type FaiSectorSlot = 'red' | 'green' | 'blue';

export interface XcRouteScore<P extends GeographicPoint = GeographicPoint> {
  readonly kind: XcTaskKind;
  readonly closed: boolean;
  readonly totalDistanceM: number;
  readonly scoredDistanceM: number;
  readonly multiplier: number;
  readonly points: number;
  readonly closingGapM: number;
  readonly triangle: readonly [P, P, P] | null;
  readonly trianglePerimeterM: number;
  readonly closingCenter: P | null;
  readonly closingRadius20M: number;
  readonly closingRadius5M: number;
}

export function taskLabel(score: Pick<XcRouteScore, 'kind' | 'closed'>): string {
  switch (score.kind) {
    case 'fai': return score.closed ? 'Closed FAI' : 'FAI triangle';
    case 'flat': return score.closed ? 'Closed flat' : 'Flat triangle';
    case 'open': return 'Open distance';
  }
}

export function taskBadge(score: Pick<XcRouteScore, 'kind'>): string | null {
  if (score.kind === 'fai') return 'FAI';
  return score.kind === 'flat' ? 'Flat' : null;
}

export function formatAirDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '—';
  const m = Math.max(1, Math.round(durationMs / MINUTE_MS));
  return `${(m / 60) | 0}:${String(m % 60).padStart(2, '0')}`;
}

type ScoreTuple<P> = readonly [
  kind: XcTaskKind,
  closed: boolean,
  totalM: number,
  scoredM: number,
  mult: number,
  pts: number,
  gapM: number,
  tri: readonly [P, P, P] | null,
  perimM: number,
  center: P | null,
  r20: number,
  r5: number
];

export function scoreCore<P>(pts: readonly P[], distFn: (a: P, b: P) => number): ScoreTuple<P> {
  const n = pts.length, dist = new Float64Array(n * n);
  let tot = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) dist[i * n + j] = dist[j * n + i] = distFn(pts[i]!, pts[j]!);
    if (i) tot += dist[(i - 1) * n + i]!;
  }
  let openM = tot;
  if (n > MAX_OPEN_LEGS + 1) {
    let p = new Float64Array(n);
    openM = 0;
    for (let l = 1; l <= MAX_OPEN_LEGS; l++) {
      p = p.map((_, j) => {
        let m = 0;
        for (let i = l - 1; i < j; i++) m = Math.max(m, p[i]! + dist[i * n + j]!);
        if (m > openM) openM = m;
        return m;
      });
    }
  }
  let best: ScoreTuple<P> = ['open', false, tot, openM, XC_MULTIPLIERS.open, openM / 1000 * XC_MULTIPLIERS.open, n > 1 ? dist[n - 1]! : 0, null, 0, null, 0, 0];
  for (let i = 0; i < n - 2; i++) {
    for (let k = i + 2; k < n; k++) {
      let g = Infinity, s = i;
      for (let u = 0; u <= i; u++) {
        for (let v = k; v < n; v++) {
          if (dist[u * n + v]! < g) { g = dist[u * n + v]!; s = u; }
        }
      }
      const c = dist[k * n + i]!;
      if (c < MIN_GEOM_M) continue;
      for (let j = i + 1; j < k; j++) {
        const a = dist[i * n + j]!, b = dist[j * n + k]!, p = a + b + c, ml = Math.min(a, b, c);
        if (ml < MIN_GEOM_M || g > p * TRIANGLE_CLOSING_SHARE || ml < p * FLAT_MIN_SHARE) continue;
        const cl = g <= p * CLOSED_CIRCUIT_SHARE, tk: XcTaskKind = ml >= p * FAI_MIN_SHARE ? 'fai' : 'flat';
        const m = cl ? XC_MULTIPLIERS[tk] : UNCLOSED_MULTIPLIERS[tk], sm = p - g, sc = (sm / 1000) * m;
        if (sc > best[5] + 1e-9 || (sc > best[5] - 1e-9 && best[0] === 'open')) {
          best = [tk, cl, tot, sm, m, sc, g, [pts[i]!, pts[j]!, pts[k]!], p, pts[s]!, p * TRIANGLE_CLOSING_SHARE, n > 3 ? p * CLOSED_CIRCUIT_SHARE : 0];
        }
      }
    }
  }
  return best;
}

export function scoreRoute<P extends GeographicPoint>(
  points: readonly P[],
  distFn: (a: P, b: P) => number = distanceM
): XcRouteScore<P> {
  const [kind, closed, totalDistanceM, scoredDistanceM, multiplier, pointsVal, closingGapM, triangle, trianglePerimeterM, closingCenter, closingRadius20M, closingRadius5M] =
    scoreCore(points, distFn);
  return {
    kind, closed, totalDistanceM, scoredDistanceM, multiplier, points: pointsVal,
    closingGapM, triangle, trianglePerimeterM, closingCenter, closingRadius20M, closingRadius5M
  };
}

export function destination(origin: GeographicPoint, bearingRad: number, distM: number, nearLon = origin.lon): [number, number] {
  const lat1 = origin.lat * RAD, ang = distM / EARTH_RADIUS_M;
  const s1 = Math.sin(lat1), c1 = Math.cos(lat1), sa = Math.sin(ang), ca = Math.cos(ang);
  const s2 = Math.max(-1, Math.min(1, s1 * ca + c1 * sa * Math.cos(bearingRad)));
  return [lonNear(origin.lon + Math.atan2(Math.sin(bearingRad) * sa * c1, ca - s1 * s2) * DEG, nearLon), Math.asin(s2) * DEG];
}

export function signedTurnRad(a: GeographicPoint, b: GeographicPoint, toward: GeographicPoint): number {
  const d = ((bearingDeg(a, toward) - bearingDeg(a, b)) * RAD) % (2 * Math.PI);
  return d > Math.PI ? d - 2 * Math.PI : d <= -Math.PI ? d + 2 * Math.PI : d;
}

export function faiSectorRing(
  a: GeographicPoint, b: GeographicPoint, toward: GeographicPoint, steps = 24, nearLon = a.lon, fixedSide?: 1 | -1
): [number, number][] | null {
  const baseM = distanceM(a, b);
  if (!(baseM >= MIN_GEOM_M) || steps < 1) return null;
  const brg = bearingDeg(a, b) * RAD, side = fixedSide ?? (signedTurnRad(a, b, toward) >= 0 ? 1 : -1);
  const k = (1 - FAI_MIN_SHARE) / FAI_MIN_SHARE, apex = FAI_MIN_SHARE / (1 - 2 * FAI_MIN_SHARE);
  const pt = (x: number, y: number): [number, number] =>
    destination(a, brg + side * Math.acos(Math.min(1, Math.max(-1, (1 + x * x - y * y) / (2 * x)))), x * baseM, nearLon);
  const ring: [number, number][] = [];
  for (let s = 0; s < 3; s++) {
    for (let i = s ? 1 : 0; i <= (s < 2 ? steps : steps - 1); i++) {
      const a0 = s < 2 ? 1 : apex, a1 = s ? (s < 2 ? apex : 1) : k - 1, d = a0 + (a1 - a0) * (i / steps);
      ring.push(s ? (s < 2 ? pt(k * d - 1, d) : pt(d, k * d - 1)) : pt(d, k - d));
    }
  }
  ring.push(ring[0]!);
  return ring;
}

export function closingCircleRing(center: GeographicPoint, radiusM: number, segments = 64, nearLon = center.lon): [number, number][] | null {
  if (!(radiusM >= MIN_GEOM_M)) return null;
  const ring: [number, number][] = [];
  for (let i = 0; i < segments; i++) ring.push(destination(center, (i / segments) * 2 * Math.PI, radiusM, nearLon));
  ring.push(ring[0]!);
  return ring;
}
