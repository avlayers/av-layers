import { gridSpacingM, type Grid } from '@av/contracts/geometry';
import { CONVERGENCE_SWATCH_TOP, convergenceTopMps, LAYER_IDS, type LayerId } from '@av/contracts/layers';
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
  /** Drawn by its own map channel (rain, convergence) and never offered as a Field. */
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
 * Convergence in a diverging blue-to-crimson swatch, as drawn for 2–4 km grids (m/s): blue sink, a clear
 * neutral band, then pale rose through red to deep crimson. It shares no hue run with Climb's green-to-magenta
 * ramp, so an up/down map never reads as thermal strength. Sink draws lighter than ascent.
 */
const CONVERGENCE_BANDS: readonly Band[] = [
  { from: -Infinity, color: '#2F5DA8', alpha: 150 }, { from: -0.29, color: '#7FA6DB', alpha: 120 },
  { from: -0.1, color: '#FFFFFF', alpha: 0 }, { from: 0.1, color: '#F6C9CF', alpha: 190 },
  { from: 0.29, color: '#F2A3AE', alpha: 210 }, { from: 0.49, color: '#EA7A8B', alpha: 220 },
  { from: 0.68, color: '#DE5168', alpha: 225 }, { from: 0.87, color: '#C9304D', alpha: 230 },
  { from: 1.07, color: '#A81D3B', alpha: 235 }, { from: 1.26, color: '#83122F', alpha: 240 },
  { from: 1.46, color: '#5A0A22', alpha: 245 }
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
const convergenceScale = (spacingM: number) => convergenceTopMps(spacingM) / CONVERGENCE_SWATCH_TOP;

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
  // Drawn only by the Convergence overlay (Layers → Conv), never as the primary Field.
  'bl-convergence': { shortName: 'Convergence', hidden: true, scalar: {
    range: CONVERGENCE_RANGE, stops: { stone: CONVERGENCE, chart: CONVERGENCE, classic: CONVERGENCE, slate: CONVERGENCE }, bands: CONVERGENCE_BANDS,
    scale: convergenceScale, veil: [120, 130, 145, 30], positiveWhenCoarse: true, lines: [0.49, 0.87],
    help: 'Rising or sinking air in the upper boundary layer that flow over terrain and wave do not explain. Lines that line up with a wind shift are the most reliable.'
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
