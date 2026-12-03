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
  /** Legend labels of `bands` after the first, in place of their edge values. */
  readonly bandLabels?: readonly string[];
  /** Word for veiled cells in the legend and readout; 'not evaluated' when absent. */
  readonly veilLabel?: string;
  /** Draw each texel's own value, never a blend (stepped ratings). */
  readonly nearest?: true;
  /** Coarse texels carry a hazard share (`STAR_HAZARD_SHIFT`), drawn as the veil over the band. */
  readonly hazardShare?: true;
}

interface Band { readonly from: number; readonly color: string; readonly alpha: number }

/** Preview-side facts about a forecast layer. The published layer descriptor owns label, units and palette. */
interface LayerRecord {
  readonly lift?: LiftLayerRecord;
  readonly scalar?: ScalarLayerRecord;
  /** Layer picker and legend name; defaults to the descriptor label. */
  readonly shortName?: string;
  /** Drawn by its own map channel (rain) and never offered as a Field. */
  readonly hidden?: true;
  /** How strongly the cloud veil and rain fill draw over this Field, as factors on their usual opacity; absent draws them as usual. */
  readonly sky?: SkyOverField;
}

interface SkyOverField { readonly cloud: number; readonly rainFill: number }
/** Lift and Climb read through a lighter sky. */
const LIGHT_SKY: SkyOverField = { cloud: 0.5, rainFill: 0.3 };
const FULL_SKY: SkyOverField = { cloud: 1, rainFill: 1 };
/** Slate's infrared cloud is brighter, so it fades further. */
const SLATE_CLOUD = 0.8;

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
 * Convergence in a diverging blue-to-crimson swatch, as drawn for grids up to 4.5 km (m/s): blue sink, a clear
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

/** Stars in violet, deepening with the rating; clear below ½ star (night, no thermals). Each band is the rounded star count. */
const STAR_BANDS: readonly Band[] = [
  { from: -Infinity, color: '#000000', alpha: 0 }, { from: 0.5, color: '#D4C0EA', alpha: 165 },
  { from: 1.5, color: '#A57FD2', alpha: 185 }, { from: 2.5, color: '#7F4DBC', alpha: 205 },
  { from: 3.5, color: '#5A2A9A', alpha: 222 }, { from: 4.5, color: '#33105F', alpha: 238 }
];
const STAR_RANGE = [0, 5] as const, STARS = bandStops(STAR_BANDS, STAR_RANGE);

const LAYER_RECORDS: Readonly<Record<LayerId, LayerRecord>> = {
  'usable-lift-msl': { lift: {
    reference: 'msl', legendTitle: unit => `Top of usable lift (${unit} MSL)`, publishedGroundColors: true,
    remapMask: 'usable-lift-agl'
  }, sky: LIGHT_SKY },
  'usable-lift-agl': { lift: {
    reference: 'agl', legendTitle: unit => `Lift above ground (${unit} AGL)`, publishedGroundColors: false
  }, sky: LIGHT_SKY },
  'precip-rate': { hidden: true },
  'thermal-velocity': { shortName: 'Climb', scalar: {
    range: [0, 5], stops: { stone: CLIMB, chart: CLIMB, classic: CLIMB, slate: CLIMB },
    help: 'Thermal updraft, before glider sink'
  }, sky: LIGHT_SKY },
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
  // A Field; its lines also draw over any Field as the Conv lines layer.
  'bl-convergence': { shortName: 'Convergence', scalar: {
    range: CONVERGENCE_RANGE, stops: { stone: CONVERGENCE, chart: CONVERGENCE, classic: CONVERGENCE, slate: CONVERGENCE }, bands: CONVERGENCE_BANDS,
    scale: convergenceScale, veil: [120, 130, 145, 30], positiveWhenCoarse: true, lines: [0.49, 0.87],
    help: 'Rising and sinking air, terrain flow and wave removed'
  }, sky: { cloud: 0.5, rainFill: 0 } },
  'bl-terrain-w': {},
  'bl-wind-convergence': {},
  // The Convergence Field with terrain flow and wave left in; it traces no lines of its own.
  'bl-w': { shortName: 'All up/down', scalar: {
    range: CONVERGENCE_RANGE, stops: { stone: CONVERGENCE, chart: CONVERGENCE, classic: CONVERGENCE, slate: CONVERGENCE }, bands: CONVERGENCE_BANDS,
    scale: convergenceScale, veil: [120, 130, 145, 30], positiveWhenCoarse: true,
    help: 'All rising and sinking air, terrain flow and wave included'
  }, sky: { cloud: 0.5, rainFill: 0 } },
  'star-rating': { shortName: 'Stars', scalar: {
    range: STAR_RANGE, stops: { stone: STARS, chart: STARS, classic: STARS, slate: STARS }, bands: STAR_BANDS,
    bandLabels: ['1', '2', '3', '4', '5'], veil: [190, 40, 50, 150], veilLabel: 'hazard', nearest: true, hazardShare: true, help: 'Experimental thermal rating, ½–5★. Not a safety call: foehn, lee and valley winds are not checked'
  } },
  'star-rating-reason': { hidden: true }
};

const LIFT_BY_REFERENCE = new Map<AltitudeReference, LayerId>(
  LAYER_IDS.flatMap(id => { const lift = LAYER_RECORDS[id].lift; return lift ? [[lift.reference, id] as const] : []; })
);

export const layerRecord = (layer: LayerId): LayerRecord => LAYER_RECORDS[layer];

/** The sky over the drawn Field: `layer` null while no Field draws (hidden, or peeking). Rain over Convergence would sit beside its sink blues, so it keeps only its rims. */
export function skyOverField(layer: LayerId | null, theme: MapTheme): SkyOverField {
  const sky = layer ? LAYER_RECORDS[layer].sky ?? FULL_SKY : FULL_SKY;
  return theme === 'slate' && sky.cloud < 1 ? { ...sky, cloud: sky.cloud * SLATE_CLOUD } : sky;
}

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
