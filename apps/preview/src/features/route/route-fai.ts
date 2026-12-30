import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import {
  closingCircleRing,
  destination,
  FAI_MIN_SHARE,
  faiSectorRing,
  formatAirDuration,
  signedTurnRad,
  taskBadge,
  taskLabel,
  type FaiSectorSlot
} from '@av/contracts/fai';
import type { Turnpoint } from '@av/client/route/model';
import { scoreRoute } from '@av/client/route/score';
import { FAI_COLORS } from '@av/tokens/fai';

export { closingCircleRing, destination, FAI_MIN_SHARE, faiSectorRing, formatAirDuration, scoreRoute, taskBadge, taskLabel };
export type XcRouteScore = ReturnType<typeof scoreRoute>;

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
const FAI_HALO_0 = 'av-route-fai-halo-0';
const FAI_HALO_1 = 'av-route-fai-halo-1';
const FAI_HALO_2 = 'av-route-fai-halo-2';
const FAI_LINE_0 = 'av-route-fai-line-0';
const FAI_LINE_1 = 'av-route-fai-line-1';
const FAI_LINE_2 = 'av-route-fai-line-2';
const CLOSING_20_FILL = 'av-route-closing-20-fill';
const CLOSING_20_HALO = 'av-route-closing-20-halo';
const CLOSING_20_LINE = 'av-route-closing-20-line';
const CLOSING_5_HALO = 'av-route-closing-5-halo';
const CLOSING_5_LINE = 'av-route-closing-5-line';
const FAI_LAYERS = [
  FAI_FILL, FAI_HALO_0, FAI_HALO_1, FAI_HALO_2, FAI_LINE_0, FAI_LINE_1, FAI_LINE_2,
  CLOSING_20_FILL, CLOSING_20_HALO, CLOSING_20_LINE, CLOSING_5_HALO, CLOSING_5_LINE
];

export interface FaiMapOverlay {
  install(map: Map, darkChrome: boolean, beforeId: string, points: readonly Turnpoint[]): void;
  update(map: Map, points: readonly Turnpoint[]): void;
  score(points: readonly Turnpoint[]): XcRouteScore;
  remove(map: Map): void;
}

/** MapLibre source/layer controller for Okabe-Ito colour-blind-safe FAI 28% sectors and closing rings beneath the route track. */
export function createFaiMapOverlay(): FaiMapOverlay {
  let lastMapKey = '';
  let lastScoreKey = '';
  let lastScore: XcRouteScore | null = null;
  const keyOf = (pts: readonly Turnpoint[]) => pts.map(p => `${p.lat},${p.lon}`).join(';');
  return {
    install(map, darkChrome, beforeId, points) {
      if (map.getSource(FAI_SOURCE)) return;
      const [halo, red, green, blue, ring] = darkChrome ? FAI_COLORS.dark : FAI_COLORS.light;
      const c = { red, green, blue, fill: '#facc15', ring, halo, ho: darkChrome ? 0.75 : 0.87, fo: darkChrome ? 0.17 : 0.14 };
      const next = keyOf(points);
      const built = buildFaiOverlay(points, lastScore && next === lastScoreKey ? lastScore : undefined);
      lastMapKey = lastScoreKey = next;
      lastScore = built.score;
      map.addSource(FAI_SOURCE, { type: 'geojson', data: built.collection });
      const before = map.getLayer(beforeId) ? beforeId : undefined;
      const secFilter = ['==', ['get', 'kind'], 'fai-sector'] as unknown as FilterSpecification;
      const slotColor = ['match', ['get', 'slot'], 'red', c.red, 'green', c.green, c.blue] as unknown as ExpressionSpecification;
      const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
      // MapLibre multiplies line-dasharray units by each layer's line-width; scale wider halo dashes so stroke and halo stay phase-locked.
      const scaleDash = (d: readonly [number, number], ratio: number): [number, number] => [d[0] * ratio, d[1] * ratio];
      map.addLayer({ id: FAI_FILL, type: 'fill', source: FAI_SOURCE, filter: secFilter, paint: { 'fill-color': slotColor, 'fill-opacity': c.fo } }, before);
      for (const [haloId, id, slot, color, dash] of [
        [FAI_HALO_0, FAI_LINE_0, 'red', c.red, undefined],
        [FAI_HALO_1, FAI_LINE_1, 'green', c.green, [4, 2.5]],
        [FAI_HALO_2, FAI_LINE_2, 'blue', c.blue, [1.5, 2.5]]
      ] as const) {
        const filter: FilterSpecification = ['all', ['==', ['get', 'kind'], 'fai-sector'], ['==', ['get', 'slot'], slot]];
        const haloDash = dash ? { 'line-dasharray': scaleDash(dash, 1.6 / 3.6) } : {};
        const lineDash = dash ? { 'line-dasharray': [...dash] } : {};
        map.addLayer({ id: haloId, type: 'line', source: FAI_SOURCE, layout, filter, paint: { 'line-color': c.halo, 'line-width': 3.6, 'line-opacity': c.ho, ...haloDash } }, before);
        map.addLayer({ id, type: 'line', source: FAI_SOURCE, layout, filter, paint: { 'line-color': color, 'line-width': 1.6, 'line-opacity': 0.85, ...lineDash } }, before);
      }
      map.addLayer({ id: CLOSING_20_FILL, type: 'fill', source: FAI_SOURCE, filter: ['==', ['get', 'kind'], 'closing-20'], paint: { 'fill-color': c.fill, 'fill-opacity': 0.13 } }, before);
      map.addLayer({ id: CLOSING_20_HALO, type: 'line', source: FAI_SOURCE, layout, filter: ['==', ['get', 'kind'], 'closing-20'], paint: { 'line-color': c.halo, 'line-width': 3.5, 'line-opacity': c.ho, 'line-dasharray': scaleDash([5, 3], 1.5 / 3.5) } }, before);
      map.addLayer({ id: CLOSING_20_LINE, type: 'line', source: FAI_SOURCE, layout, filter: ['==', ['get', 'kind'], 'closing-20'], paint: { 'line-color': c.ring, 'line-width': 1.5, 'line-opacity': 0.88, 'line-dasharray': [5, 3] } }, before);
      map.addLayer({ id: CLOSING_5_HALO, type: 'line', source: FAI_SOURCE, layout, filter: ['==', ['get', 'kind'], 'closing-5'], paint: { 'line-color': c.halo, 'line-width': 3.8, 'line-opacity': c.ho } }, before);
      map.addLayer({ id: CLOSING_5_LINE, type: 'line', source: FAI_SOURCE, layout, filter: ['==', ['get', 'kind'], 'closing-5'], paint: { 'line-color': c.ring, 'line-width': 1.8, 'line-opacity': 0.92 } }, before);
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
