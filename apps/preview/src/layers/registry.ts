import type { Grid } from '@av/contracts/geometry';
import { LAYER_IDS, type LayerId } from '@av/contracts/layers';
import { FIELD_ENCODINGS } from '@av/contracts/wind-data';
import type { MapTheme } from '../themes/registry';
import type { RgbaStop } from '../themes/theme';

/** Height reference the lift layer is shown against. */
export type AltitudeReference = 'agl' | 'msl';

// Preview-side layer facts, one record per `LayerId`; `features/` reads them through the helpers below.
// Dock channel records (glyphs, copy, visibility field) live in `channels.ts`.

/** One of the paired AGL and MSL lift layers that the altitude toggle switches between. */
interface LiftLayerRecord {
  readonly reference: AltitudeReference;
  readonly legendTitle: (unit: 'm' | 'ft') => string;
  readonly legendReference: string;
  /** The published lift palette colours ground elevation where there is no usable lift. */
  readonly publishedGroundColors: boolean;
  /** Layer whose tile masks this one when its palette is remapped to a theme. */
  readonly remapMask?: LayerId;
}

/** A layer drawn on the GPU from its published scalar field (`FIELD_ENCODINGS`). */
export interface ScalarLayerRecord {
  /** Descriptor-unit values at the two ends of the colour ramp; values outside clamp to the ends. */
  readonly range: readonly [number, number];
  /** Ramp stops per theme, `at` in descriptor units. */
  readonly stops: Readonly<Record<MapTheme, readonly RgbaStop[]>>;
  /** Legend sentence on what the value means. */
  readonly help: string;
  /** Stepped bands the legend lists: lower edge in ramp units (the first is open below) and colour. */
  readonly bands?: readonly Band[];
  /** Descriptor units per ramp unit on a native grid of `spacingM` metres; 1 when absent. */
  readonly scale?: (spacingM: number) => number;
  /** Colour of cells the layer did not evaluate (no-lift). */
  readonly veil?: readonly [number, number, number, number];
  /** Zoomed out past the grid, only positive values draw. */
  readonly positiveWhenCoarse?: true;
  /** Levels in ramp units traced as vector lines while the layer draws as an overlay; the last is drawn strongest. */
  readonly lines?: readonly number[];
}

interface Band { readonly from: number; readonly color: string; readonly alpha: number }

/** Preview-side facts about a forecast layer. The published layer descriptor owns label, units and palette. */
interface LayerRecord {
  readonly lift?: LiftLayerRecord;
  readonly scalar?: ScalarLayerRecord;
  /** Layer picker and legend name; defaults to the descriptor label. */
  readonly shortName?: string;
  /** Drawn by its own map channel and never offered as a custom layer. */
  readonly hidden?: true;
}

/**
 * Climb strength over 0 … 5 m/s: clear below 0.3 m/s (no usable climb), then green through
 * yellow and orange to red and magenta, opaque enough to read over terrain, sea and cloud and
 * distinct from lift's earth tones and rain's blues.
 */
const CLIMB: readonly RgbaStop[] = [
  { at: 0, r: 120, g: 200, b: 90, a: 0 },
  { at: 0.3, r: 120, g: 200, b: 90, a: 0 },
  { at: 0.6, r: 110, g: 196, b: 82, a: 165 },
  { at: 1, r: 176, g: 222, b: 60, a: 195 },
  { at: 1.5, r: 248, g: 214, b: 48, a: 215 },
  { at: 2.5, r: 246, g: 146, b: 38, a: 230 },
  { at: 3.5, r: 222, g: 56, b: 46, a: 240 },
  { at: 5, r: 160, g: 32, b: 124, a: 245 }
];

/**
 * Convergence in the product's stepped swatch, as drawn for 2–4 km grids (m/s): blue sink, a clear neutral band,
 * then mint through green, yellow, orange and rose to purple. Sink draws lighter than ascent.
 */
const CONVERGENCE_BANDS: readonly Band[] = [
  { from: -Infinity, color: '#6060AF', alpha: 150 }, { from: -0.29, color: '#667CEE', alpha: 120 },
  { from: -0.1, color: '#FFFFFF', alpha: 0 }, { from: 0.1, color: '#85DEB7', alpha: 190 },
  { from: 0.29, color: '#8ACC74', alpha: 210 }, { from: 0.49, color: '#D5EA76', alpha: 220 },
  { from: 0.68, color: '#F2E275', alpha: 225 }, { from: 0.87, color: '#EDBE6F', alpha: 230 },
  { from: 1.07, color: '#E68468', alpha: 235 }, { from: 1.26, color: '#C7677B', alpha: 240 },
  { from: 1.46, color: '#8F62A9', alpha: 245 }
];
/** Hard steps: each band holds its colour up to the next band's edge. */
function bandStops(bands: readonly Band[], [low, high]: readonly [number, number]): RgbaStop[] {
  const rgba = ({ color, alpha }: Band) => ({ r: parseInt(color.slice(1, 3), 16), g: parseInt(color.slice(3, 5), 16), b: parseInt(color.slice(5, 7), 16), a: alpha });
  return bands.flatMap((band, i) => {
    const to = bands[i + 1]?.from ?? high;
    return [{ at: Math.max(low, band.from), ...rgba(band) }, { at: to - 1e-6, ...rgba(band) }];
  });
}
const CONVERGENCE_RANGE = [-0.6, 1.6] as const, CONVERGENCE = bandStops(CONVERGENCE_BANDS, CONVERGENCE_RANGE);
/** The swatch's top edge (1.46 m/s) per grid class: what a line of that grid's resolution can reach. */
const convergenceScale = (spacingM: number) => (spacingM <= 1500 ? 2.5 : spacingM <= 4500 ? 1.46 : spacingM <= 12_000 ? 0.5 : 0.2) / 1.46;

const LAYER_RECORDS: Readonly<Record<LayerId, LayerRecord>> = {
  'usable-lift-msl': { lift: {
    reference: 'msl', legendTitle: unit => `Top of usable lift (${unit} MSL)`,
    legendReference: 'MSL shows top of usable lift above sea level.', publishedGroundColors: true,
    remapMask: 'usable-lift-agl'
  } },
  'usable-lift-agl': { lift: {
    reference: 'agl', legendTitle: unit => `Lift above ground (${unit} AGL)`,
    legendReference: 'AGL shows usable lift height above ground.', publishedGroundColors: false
  } },
  'precip-rate': { hidden: true },
  'thermal-velocity': { shortName: 'Climb', scalar: {
    range: [0, 5], stops: { stone: CLIMB, chart: CLIMB, classic: CLIMB, slate: CLIMB },
    help: 'The model\'s thermal updraft strength. A glider climbs slower: subtract its sink rate.'
  } },
  'thermal-top-msl': {},
  'pbl-height-agl': {},
  'sensible-heat-flux': {},
  'latent-heat-flux': {},
  'surface-lcl-msl': {},
  'cape-jkg': {},
  'cloud-cover-total': { shortName: 'Cloud' },
  'cloud-cover-low': { shortName: 'Cloud' },
  'sfc-temp-c': {},
  'sfc-dewpoint-c': {},
  'mslp-hpa': {},
  'wind-10m-u': {},
  'wind-10m-v': {},
  'wind-gust-10m': {},
  'bl-mean-wind-u': {},
  'bl-mean-wind-v': {},
  'bl-convergence': { shortName: 'Convergence', scalar: {
    range: CONVERGENCE_RANGE, stops: { stone: CONVERGENCE, chart: CONVERGENCE, classic: CONVERGENCE, slate: CONVERGENCE }, bands: CONVERGENCE_BANDS,
    scale: convergenceScale, veil: [120, 130, 145, 30], positiveWhenCoarse: true, lines: [0.49, 0.87],
    help: 'Model air rising or sinking, averaged through the upper three quarters of the deepest boundary layer in the surrounding 3×3 cells. Look for lines that persist and drift over several hours. This is air motion on the model grid, not your climb rate; grey is not evaluated (shallow, stable or showery).'
  } },
  'bl-terrain-w': {},
  'bl-wind-convergence': {}
};

const LIFT_BY_REFERENCE = new Map<AltitudeReference, LayerId>(
  LAYER_IDS.flatMap(id => { const lift = LAYER_RECORDS[id].lift; return lift ? [[lift.reference, id] as const] : []; })
);

export const layerRecord = (layer: LayerId): LayerRecord => LAYER_RECORDS[layer];

export const isLiftLayer = (layer: LayerId): boolean => !!LAYER_RECORDS[layer].lift;

/** The scalar record of a layer the preview draws from its published field, or null. */
export const scalarLayer = (layer: LayerId): ScalarLayerRecord | null => {
  const scalar = LAYER_RECORDS[layer].scalar;
  return scalar && FIELD_ENCODINGS[layer] ? scalar : null;
};

/** Up/down layers, whose sink the ascent-only switch hides. */
export const canHideSink = (layer: LayerId): boolean => !!scalarLayer(layer)?.positiveWhenCoarse;

/** Metres between a grid's rows. */
export function gridSpacingM(grid: Grid): number {
  return grid.kind === 'lambert-conformal' ? Math.abs(grid.dyM) : Math.abs(grid.dy) * Math.PI / 180 * grid.earthRadiusM;
}

/** Descriptor units per ramp unit of a scalar layer drawn on `grid`. */
export const scalarScale = (layer: LayerId, grid: Grid | null): number => {
  const scale = LAYER_RECORDS[layer].scalar?.scale;
  return scale && grid ? scale(gridSpacingM(grid)) : 1;
};

/** The lift layer shown for an altitude reference. */
export const liftLayerFor = (reference: AltitudeReference): LayerId => LIFT_BY_REFERENCE.get(reference)!;

/** The other lift layer of an AGL/MSL pair, or null for a non-lift layer. */
export const pairedLiftLayer = (layer: LayerId): LayerId | null => {
  const lift = LAYER_RECORDS[layer].lift;
  return lift ? liftLayerFor(lift.reference === 'agl' ? 'msl' : 'agl') : null;
};

/** The layer whose tile masks this one's when its tiles are remapped, or null. */
export const remapMaskFor = (layer: LayerId): LayerId | null => LAYER_RECORDS[layer].lift?.remapMask ?? null;

/** The layer a tile URL belongs to, read from its `/<layer id>/` path segment. */
export const layerInUrl = (url: string): LayerId | null => LAYER_IDS.find(id => url.includes(`/${id}/`)) ?? null;
