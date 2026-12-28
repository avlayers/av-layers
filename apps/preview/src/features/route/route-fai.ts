import type { GeoJSONSource, Map } from 'maplibre-gl';
import { bearingDeg, distanceM, EARTH_RADIUS_M, lonNear } from '@av/contracts/geometry';
import type { Turnpoint } from '@av/client/route/model';

import { scoreRoute, FAI_MIN_SHARE, MIN_SECTOR_BASE_M } from '@av/client/route/score';
export { scoreRoute, FAI_MIN_SHARE };
export type XcRouteScore = ReturnType<typeof scoreRoute>;

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** Minimum closing ring radius (m) worth rendering on the map. */
const MIN_RING_RADIUS_M = 50;
type FaiSectorSlot = 'red' | 'green' | 'blue';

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

/** Flight duration formatted as `H:MM` (like flyXC's `1:04`), or `—` when unknown/blocked. */
export function formatAirDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '—';
  const totalMinutes = Math.max(1, Math.round(durationMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}`;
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
