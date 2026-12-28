import type { GeoJSONSource, Map } from 'maplibre-gl';
import { bearingDeg, distanceM, EARTH_RADIUS_M, lonNear } from '@av/contracts/geometry';
import type { Turnpoint } from '@av/client/route/model';

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** Minimum leg share for a World XContest FAI triangle (28%). */
export const FAI_MIN_SHARE = 0.28;
/** Classic World XContest closing tolerance for an open-closing triangle (20% of perimeter). */
const TRIANGLE_CLOSING_SHARE = 0.2;
/** World XContest closed-circuit closing tolerance (5% of perimeter). */
const CLOSED_CIRCUIT_SHARE = 0.05;
/** Minimum leg share below which a near-closed triangle is treated as an out-and-return. */
const FLAT_MIN_SHARE = 0.05;
/** Minimum base leg length (m) to draw an FAI sector. */
const MIN_SECTOR_BASE_M = 50;
/** Minimum closing ring radius (m) worth rendering on the map. */
const MIN_RING_RADIUS_M = 50;
/** World XContest free-flight open distance counts at most 3 interior turnpoints (4 legs). */
const MAX_OPEN_LEGS = 4;

type XcTaskKind = 'open' | 'flat' | 'fai';
type FaiSectorSlot = 'red' | 'green' | 'blue';

export interface XcRouteScore {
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

/** Human-readable short task label for the dropdown card. */
export function taskLabel(score: Pick<XcRouteScore, 'kind' | 'closed'>): string {
  switch (score.kind) {
    case 'fai': return score.closed ? 'Closed FAI' : 'FAI triangle';
    case 'flat': return score.closed ? 'Closed flat' : 'Flat triangle';
    case 'open': return 'Open distance';
  }
}

/** Compact task badge for the collapsed pill (`FAI` or `Flat` only when scored as a triangle). */
export function taskBadge(score: Pick<XcRouteScore, 'kind'>): string | null {
  if (score.kind === 'fai') return 'FAI';
  if (score.kind === 'flat') return 'Flat';
  return null;
}

export function pathDistanceM(points: readonly Turnpoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceM(points[i - 1]!, points[i]!);
  return total;
}

/** Flight duration formatted as `H:MM` (like flyXC's `1:04`), or `—` when unknown/blocked. */
export function formatAirDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '—';
  const totalMinutes = Math.max(1, Math.round(durationMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}`;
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

/** Spherical destination `distanceM` from `origin` along `bearingRad` (0 = north, clockwise), unwrapped near `nearLon`. */
export function destination(origin: Turnpoint, bearingRad: number, distM: number, nearLon = origin.lon): [number, number] {
  const lat1 = origin.lat * RAD;
  const lon1 = origin.lon * RAD;
  const ang = distM / EARTH_RADIUS_M;
  const sinLat1 = Math.sin(lat1), cosLat1 = Math.cos(lat1);
  const sinAng = Math.sin(ang), cosAng = Math.cos(ang);
  const sinLat2 = sinLat1 * cosAng + cosLat1 * sinAng * Math.cos(bearingRad);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lon2 = lon1 + Math.atan2(Math.sin(bearingRad) * sinAng * cosLat1, cosAng - sinLat1 * sinLat2);
  return [lonNear(lon2 * DEG, nearLon), lat2 * DEG];
}

/** Signed angle from `a -> b` to `a -> toward` in `(-π, π]`: positive is clockwise (right of `a -> b`). */
function signedTurnRad(a: Turnpoint, b: Turnpoint, toward: Turnpoint): number {
  let delta = ((bearingDeg(a, toward) - bearingDeg(a, b)) * RAD) % (2 * Math.PI);
  if (delta > Math.PI) delta -= 2 * Math.PI;
  if (delta <= -Math.PI) delta += 2 * Math.PI;
  return delta;
}

/**
 * Exact analytical 28% FAI triangle sector polygon for base leg `(a, b)`, placed on `side` (`+1` right / `-1` left of `a -> b`),
 * defaulting to the side of `toward`. Returns a closed GeoJSON LinearRing (`[lon, lat][]`), or null when `a` and `b` are too close.
 */
export function faiSectorRing(a: Turnpoint, b: Turnpoint, toward: Turnpoint, steps = 24, nearLon = a.lon, fixedSide?: 1 | -1): [number, number][] | null {
  const baseM = distanceM(a, b);
  if (!(baseM >= MIN_SECTOR_BASE_M)) return null;

  const baseBearing = bearingDeg(a, b) * RAD;
  const side = fixedSide ?? (signedTurnRad(a, b, toward) >= 0 ? 1 : -1);

  // Normalized coordinates with `a` at (0, 0), `b` at (1, 0), and perpendicular distance `v >= 0` toward `side`.
  const r = FAI_MIN_SHARE;
  const k = (1 - r) / r; // 18 / 7 ≈ 2.5714286
  const maxLeg = k - 1; // 11 / 7 ≈ 1.5714286
  const apexLeg = r / (1 - 2 * r); // 7 / 11 ≈ 0.6363636

  const toLonLat = (distA: number, distB: number): [number, number] => {
    const u = (1 + distA * distA - distB * distB) / 2;
    const v = Math.sqrt(Math.max(0, distA * distA - u * u));
    const localDist = Math.hypot(u, v) * baseM;
    const localAngle = Math.atan2(v, u); // 0 along `a -> b`, +π/2 perpendicular toward `side`
    return destination(a, baseBearing + side * localAngle, localDist, nearLon);
  };

  const ring: [number, number][] = [];

  // Curve 1 (outer ellipse arc): `distA + distB = k`, from Corner A (distA=1, distB=maxLeg) to Corner B (distA=maxLeg, distB=1).
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const distA = 1 + (maxLeg - 1) * t;
    const distB = k - distA;
    ring.push(toLonLat(distA, distB));
  }

  // Curve 2 (right inner curve): `distB` is shortest (`distA = k * distB - 1`), from Corner B (distB=1) to Apex (distB=apexLeg).
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const distB = 1 + (apexLeg - 1) * t;
    const distA = k * distB - 1;
    ring.push(toLonLat(distA, distB));
  }

  // Curve 3 (left inner curve): `distA` is shortest (`distB = k * distA - 1`), from Apex (distA=apexLeg) back to Corner A (distA=1).
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const distA = apexLeg + (1 - apexLeg) * t;
    const distB = k * distA - 1;
    ring.push(toLonLat(distA, distB));
  }

  if (ring.length < 3) return null;
  ring.push(ring[0]!);
  return ring;
}

/** Geodesic circle polygon around `center` with `radiusM` metres. */
export function closingCircleRing(center: Turnpoint, radiusM: number, segments = 64, nearLon = center.lon): [number, number][] | null {
  if (!(radiusM >= MIN_RING_RADIUS_M)) return null;
  const ring: [number, number][] = [];
  for (let i = 0; i < segments; i++) {
    ring.push(destination(center, (i / segments) * 2 * Math.PI, radiusM, nearLon));
  }
  ring.push(ring[0]!);
  return ring;
}

/**
 * Builds the GeoJSON overlay for `points`: when scored as a triangle, emits 3 FAI 28% sectors
 * (red, green, blue) plus the 20% yellow closing circle (and 5% closed-circuit ring for 4+ points).
 */
export function buildFaiOverlay(points: readonly Turnpoint[], precomputed?: XcRouteScore): { score: XcRouteScore; collection: GeoJSON.FeatureCollection } {
  const score = precomputed ?? scoreRoute(points);
  const features: GeoJSON.Feature[] = [];
  const nearLon = points[0]?.lon ?? 0;

  if (score.triangle) {
    const [t0, t1, t2] = score.triangle;
    // Derive one consistent winding sign for the triangle so collinear/near-flat triangles never flip individual sectors.
    const winding: 1 | -1 = signedTurnRad(t0, t1, t2) >= 0 ? 1 : -1;
    const specs: readonly { slot: FaiSectorSlot; a: Turnpoint; b: Turnpoint; toward: Turnpoint }[] = [
      { slot: 'red', a: t2, b: t0, toward: t1 },
      { slot: 'green', a: t0, b: t1, toward: t2 },
      { slot: 'blue', a: t1, b: t2, toward: t0 }
    ];
    for (const { slot, a, b, toward } of specs) {
      const ring = faiSectorRing(a, b, toward, 24, nearLon, winding);
      if (ring) {
        features.push({
          type: 'Feature',
          properties: { kind: 'fai-sector', slot },
          geometry: { type: 'Polygon', coordinates: [ring] }
        });
      }
    }
  }

  if (score.closingCenter) {
    const outer = closingCircleRing(score.closingCenter, score.closingRadius20M, 64, nearLon);
    if (outer) {
      features.push({
        type: 'Feature',
        properties: { kind: 'closing-20' },
        geometry: { type: 'Polygon', coordinates: [outer] }
      });
    }
    const inner = closingCircleRing(score.closingCenter, score.closingRadius5M, 64, nearLon);
    if (inner) {
      features.push({
        type: 'Feature',
        properties: { kind: 'closing-5' },
        geometry: { type: 'Polygon', coordinates: [inner] }
      });
    }
  }

  return { score, collection: { type: 'FeatureCollection', features } };
}

const FAI_SOURCE = 'av-route-fai';
const FAI_FILL = 'av-route-fai-fill';
const FAI_LINE = 'av-route-fai-line';
const CLOSING_20_FILL = 'av-route-closing-20-fill';
const CLOSING_20_LINE = 'av-route-closing-20-line';
const CLOSING_5_LINE = 'av-route-closing-5-line';
const FAI_LAYERS = [FAI_FILL, FAI_LINE, CLOSING_20_FILL, CLOSING_20_LINE, CLOSING_5_LINE];

export interface FaiMapOverlay {
  install(map: Map, darkChrome: boolean, beforeId: string, points: readonly Turnpoint[]): void;
  update(map: Map, points: readonly Turnpoint[]): void;
  score(points: readonly Turnpoint[]): XcRouteScore;
  remove(map: Map): void;
}

/** MapLibre source/layer controller for FAI 28% sectors and closing rings beneath the route track. */
export function createFaiMapOverlay(): FaiMapOverlay {
  let lastMapKey = '';
  let lastScoreKey = '';
  let lastScore: XcRouteScore | null = null;
  const keyOf = (pts: readonly Turnpoint[]) => pts.map(p => `${p.lat},${p.lon}`).join(';');
  return {
    install(map, darkChrome, beforeId, points) {
      if (map.getSource(FAI_SOURCE)) return;
      const c = darkChrome
        ? { red: '#f87171', green: '#4ade80', blue: '#60a5fa', fill: '#facc15', line: '#fde047', inner: '#fef08a' }
        : { red: '#dc2626', green: '#16a34a', blue: '#2563eb', fill: '#facc15', line: '#ca8a04', inner: '#a16207' };
      const next = keyOf(points);
      const built = buildFaiOverlay(points, lastScore && next === lastScoreKey ? lastScore : undefined);
      lastMapKey = lastScoreKey = next;
      lastScore = built.score;
      map.addSource(FAI_SOURCE, { type: 'geojson', data: built.collection });
      const before = map.getLayer(beforeId) ? beforeId : undefined;
      map.addLayer({ id: FAI_FILL, type: 'fill', source: FAI_SOURCE, filter: ['==', ['get', 'kind'], 'fai-sector'], paint: {
        'fill-color': ['match', ['get', 'slot'], 'red', c.red, 'green', c.green, 'blue', c.blue, c.blue],
        'fill-opacity': 0.14
      } }, before);
      map.addLayer({ id: FAI_LINE, type: 'line', source: FAI_SOURCE, filter: ['==', ['get', 'kind'], 'fai-sector'], paint: {
        'line-color': ['match', ['get', 'slot'], 'red', c.red, 'green', c.green, 'blue', c.blue, c.blue],
        'line-width': 1.5, 'line-opacity': 0.7
      } }, before);
      map.addLayer({ id: CLOSING_20_FILL, type: 'fill', source: FAI_SOURCE, filter: ['==', ['get', 'kind'], 'closing-20'], paint: {
        'fill-color': c.fill, 'fill-opacity': 0.15
      } }, before);
      map.addLayer({ id: CLOSING_20_LINE, type: 'line', source: FAI_SOURCE, filter: ['==', ['get', 'kind'], 'closing-20'], paint: {
        'line-color': c.line, 'line-width': 1.75, 'line-opacity': 0.85
      } }, before);
      map.addLayer({ id: CLOSING_5_LINE, type: 'line', source: FAI_SOURCE, filter: ['==', ['get', 'kind'], 'closing-5'], paint: {
        'line-color': c.inner, 'line-width': 1.75, 'line-opacity': 0.9, 'line-dasharray': [3, 2.5]
      } }, before);
    },
    update(map, points) {
      const next = keyOf(points);
      if (next === lastMapKey) return;
      const built = buildFaiOverlay(points, lastScore && next === lastScoreKey ? lastScore : undefined);
      lastMapKey = lastScoreKey = next;
      lastScore = built.score;
      (map.getSource(FAI_SOURCE) as GeoJSONSource | undefined)?.setData(built.collection);
    },
    score(points) {
      const next = keyOf(points);
      if (lastScore && next === lastScoreKey) return lastScore;
      lastScoreKey = next;
      lastScore = scoreRoute(points);
      return lastScore;
    },
    remove(map) {
      lastMapKey = '';
      lastScoreKey = '';
      lastScore = null;
      for (const id of [...FAI_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(FAI_SOURCE)) map.removeSource(FAI_SOURCE);
    }
  };
}
