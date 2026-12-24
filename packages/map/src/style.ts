/** How the real land looks: relief from height tiles, water, roads and borders from OpenStreetMap tiles. Few layers, no place names (names.ts writes them). */
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { INKS, type Inks } from './inks.ts';
import { rampOf } from './land.ts';
import type { GroundLook } from './stage.ts';

const HEIGHT_TILES = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
const VECTOR_TILES = 'https://tiles.openfreemap.org/planet';
/** Deeper height tiles would only sharpen what a pilot no longer looks at. */
const HEIGHT_ZOOM = 14;

export interface Photo {
  readonly tiles: string;
  readonly size: number;
  readonly deepest: number;
}
const grow = (...stops: number[]): ExpressionSpecification =>
  ['interpolate', ['exponential', 1.4], ['zoom'], ...stops] as unknown as ExpressionSpecification;
const oneOf = (field: string, ...values: string[]): ExpressionSpecification => [
  'match',
  ['get', field],
  values,
  true,
  false
];
const reliefColors = (look: GroundLook): ExpressionSpecification =>
  ['interpolate', ['linear'], ['elevation'], ...rampOf(look).flat()] as unknown as ExpressionSpecification;

const OSM = { source: 'land' } as const;
function sourcesFor(photo: Photo | null): StyleSpecification['sources'] {
  const picture = photo && {
    type: 'raster' as const,
    tiles: [photo.tiles],
    tileSize: photo.size,
    maxzoom: photo.deepest
  };
  return {
    heights: {
      type: 'raster-dem',
      tiles: [HEIGHT_TILES],
      tileSize: 512,
      maxzoom: HEIGHT_ZOOM,
      encoding: 'terrarium'
    },
    land: { type: 'vector', url: VECTOR_TILES },
    ...(picture ? { photo: picture } : {})
  };
}
const shade = ({ strength, shadow, light, accent }: Inks): LayerSpecification => ({
  id: 'shade',
  type: 'hillshade',
  source: 'heights',
  paint: {
    'hillshade-illumination-direction': 315,
    'hillshade-exaggeration': strength,
    'hillshade-shadow-color': shadow,
    'hillshade-highlight-color': light,
    'hillshade-accent-color': accent
  }
});
const waters = ({ water, shore, river }: Inks): LayerSpecification[] => [
  {
    id: 'water',
    type: 'fill',
    ...OSM,
    'source-layer': 'water',
    paint: { 'fill-color': water, 'fill-outline-color': shore }
  },
  {
    id: 'rivers',
    type: 'line',
    ...OSM,
    'source-layer': 'waterway',
    filter: oneOf('class', 'river', 'canal'),
    minzoom: 8,
    paint: { 'line-color': river, 'line-width': grow(8, 0.6, 14, 3) }
  }
];

/** Roads from the small ones up: their classes, the zoom they appear at, and the widths of road and edge there and at zoom 15. */
const ROADS = [
  { id: 'small', classes: ['minor', 'service'], from: 12, road: [0.7, 4.6], edge: [1.6, 6] },
  { id: 'middle', classes: ['secondary', 'tertiary'], from: 9, road: [0.8, 7.2], edge: [1.6, 9] },
  { id: 'main', classes: ['motorway', 'trunk', 'primary'], from: 7, road: [0.9, 9], edge: [1.6, 11] }
] as const;
/** All edges first, so that no road is cut by the edge of another. */
const roads = (ink: Inks): LayerSpecification[] =>
  (['edge', 'road'] as const).flatMap(part =>
    ROADS.map(({ id, classes, from, [part]: [narrow, wide] }) => ({
      id: part === 'edge' ? `${id}-edge` : id,
      type: 'line' as const,
      ...OSM,
      'source-layer': 'transportation',
      filter: oneOf('class', ...classes),
      minzoom: from,
      layout: { 'line-cap': 'round' as const, 'line-join': 'round' as const },
      paint: { 'line-color': ink[part], 'line-width': grow(from, narrow, 15, wide) }
    }))
  );
const lines = ({ lift, border }: Inks): LayerSpecification[] => [
  {
    id: 'lifts',
    type: 'line',
    ...OSM,
    'source-layer': 'transportation',
    filter: oneOf('class', 'aerialway'),
    minzoom: 11,
    paint: { 'line-color': lift, 'line-width': 1.3, 'line-dasharray': [2.4, 2] }
  },
  {
    id: 'borders',
    type: 'line',
    ...OSM,
    'source-layer': 'boundary',
    filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
    paint: { 'line-color': border, 'line-width': 1.1, 'line-dasharray': [6, 3.4, 1.2, 3.4] }
  }
];
/** Keeps the tiles of places and summits loaded for names.ts; draws nothing. */
const names: readonly LayerSpecification[] = [
  { id: 'places', layer: 'place' },
  { id: 'summits', layer: 'mountain_peak' }
].map(({ id, layer }) => ({
  id,
  type: 'circle',
  ...OSM,
  'source-layer': layer,
  paint: { 'circle-radius': 0, 'circle-opacity': 0 }
}));

export function landStyle(look: GroundLook, photo: Photo | null): StyleSpecification {
  const ink = INKS[look];
  const picture = look === 'sat' ? photo : null;
  return {
    version: 8,
    sources: sourcesFor(picture),
    layers: [
      { id: 'back', type: 'background', paint: { 'background-color': ink.back } },
      { id: 'heights', type: 'color-relief', source: 'heights', paint: { 'color-relief-color': reliefColors(look) } },
      ...(picture
        ? [{ id: 'photo', type: 'raster' as const, source: 'photo', paint: { 'raster-fade-duration': 0 } }]
        : []),
      shade(ink),
      ...waters(ink),
      ...roads(ink),
      ...lines(ink),
      ...names
    ]
  };
}
