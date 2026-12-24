/** How the real land looks: relief from height tiles, water, roads and borders from OpenStreetMap tiles. Few layers, no place names (names.ts writes them). */
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { LAND } from './land.ts';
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
interface Inks {
  readonly back: string;
  readonly water: string;
  readonly shore: string;
  readonly river: string;
  readonly road: string;
  readonly edge: string;
  readonly border: string;
  readonly lift: string;
  readonly shadow: string;
  readonly light: string;
  readonly accent: string;
  readonly strength: number;
}
const PALE: Inks = {
  back: '#e3e7df',
  water: '#a9cbe0',
  shore: '#7fafcb',
  river: '#9bc2da',
  road: '#ffffff',
  edge: '#c3bdb2',
  border: '#8e8197',
  lift: '#5d6b7b',
  shadow: '#3f4a5a',
  light: '#ffffff',
  accent: '#6d6a5a',
  strength: 0.42
};
const INKS: Readonly<Record<GroundLook, Inks>> = {
  stone: PALE,
  classic: { ...PALE, strength: 0.5 },
  chart: { ...PALE, back: '#eceae2', strength: 0.36 },
  slate: {
    back: '#1b2b3c',
    water: '#16344e',
    shore: '#16344e',
    river: '#26506f',
    road: '#5a6f86',
    edge: '#0f1d2c',
    border: '#9db0c4',
    lift: '#c9d6e3',
    shadow: '#0b1826',
    light: '#8fa3b5',
    accent: '#0b1826',
    strength: 0.55
  },
  sat: {
    back: '#1b2b3c',
    water: '#2c4f66',
    shore: '#2c4f66',
    river: '#53809b',
    road: '#d8d2be',
    edge: 'rgba(20,28,20,.5)',
    border: '#c9d6e3',
    lift: '#c9d6e3',
    shadow: '#0b1826',
    light: '#ffffff',
    accent: '#0b1826',
    strength: 0.18
  }
};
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
  [
    'interpolate',
    ['linear'],
    ['elevation'],
    ...LAND[look === 'classic' ? 'classic' : look === 'slate' || look === 'sat' ? 'slate' : 'stone'].flat()
  ] as unknown as ExpressionSpecification;

export function landStyle(look: GroundLook, photo: Photo | null): StyleSpecification {
  const ink = INKS[look];
  const osm = { source: 'land' } as const;
  const main = oneOf('class', 'motorway', 'trunk', 'primary');
  const middle = oneOf('class', 'secondary', 'tertiary');
  const road = (
    id: string,
    filter: ExpressionSpecification,
    minzoom: number,
    width: ExpressionSpecification,
    color: string
  ): LayerSpecification => ({
    id,
    type: 'line',
    ...osm,
    'source-layer': 'transportation',
    filter,
    minzoom,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': width }
  });
  return {
    version: 8,
    sources: {
      heights: {
        type: 'raster-dem',
        tiles: [HEIGHT_TILES],
        tileSize: 512,
        maxzoom: HEIGHT_ZOOM,
        encoding: 'terrarium'
      },
      land: { type: 'vector', url: VECTOR_TILES },
      ...(photo && look === 'sat'
        ? { photo: { type: 'raster' as const, tiles: [photo.tiles], tileSize: photo.size, maxzoom: photo.deepest } }
        : {})
    },
    layers: [
      { id: 'back', type: 'background', paint: { 'background-color': ink.back } },
      { id: 'heights', type: 'color-relief', source: 'heights', paint: { 'color-relief-color': reliefColors(look) } },
      ...(photo && look === 'sat'
        ? [{ id: 'photo', type: 'raster' as const, source: 'photo', paint: { 'raster-fade-duration': 0 } }]
        : []),
      {
        id: 'shade',
        type: 'hillshade',
        source: 'heights',
        paint: {
          'hillshade-illumination-direction': 315,
          'hillshade-exaggeration': ink.strength,
          'hillshade-shadow-color': ink.shadow,
          'hillshade-highlight-color': ink.light,
          'hillshade-accent-color': ink.accent
        }
      },
      {
        id: 'water',
        type: 'fill',
        ...osm,
        'source-layer': 'water',
        paint: { 'fill-color': ink.water, 'fill-outline-color': ink.shore }
      },
      {
        id: 'rivers',
        type: 'line',
        ...osm,
        'source-layer': 'waterway',
        filter: oneOf('class', 'river', 'canal'),
        minzoom: 8,
        paint: { 'line-color': ink.river, 'line-width': grow(8, 0.6, 14, 3) }
      },
      road('small-edge', oneOf('class', 'minor', 'service'), 12, grow(12, 1.6, 15, 6), ink.edge),
      road('middle-edge', middle, 9, grow(9, 1.6, 15, 9), ink.edge),
      road('main-edge', main, 7, grow(7, 1.6, 15, 11), ink.edge),
      road('small', oneOf('class', 'minor', 'service'), 12, grow(12, 0.7, 15, 4.6), ink.road),
      road('middle', middle, 9, grow(9, 0.8, 15, 7.2), ink.road),
      road('main', main, 7, grow(7, 0.9, 15, 9), ink.road),
      {
        id: 'lifts',
        type: 'line',
        ...osm,
        'source-layer': 'transportation',
        filter: oneOf('class', 'aerialway'),
        minzoom: 11,
        paint: { 'line-color': ink.lift, 'line-width': 1.3, 'line-dasharray': [2.4, 2] }
      },
      {
        id: 'borders',
        type: 'line',
        ...osm,
        'source-layer': 'boundary',
        filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
        paint: { 'line-color': ink.border, 'line-width': 1.1, 'line-dasharray': [6, 3.4, 1.2, 3.4] }
      },
      /* keeps the tiles of places and summits loaded for names.ts; draws nothing */
      {
        id: 'places',
        type: 'circle',
        ...osm,
        'source-layer': 'place',
        paint: { 'circle-radius': 0, 'circle-opacity': 0 }
      },
      {
        id: 'summits',
        type: 'circle',
        ...osm,
        'source-layer': 'mountain_peak',
        paint: { 'circle-radius': 0, 'circle-opacity': 0 }
      }
    ]
  };
}
