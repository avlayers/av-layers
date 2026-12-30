import { gridSpacingM, type Grid } from '@av/contracts/geometry';
import { SURFACE_VISIBILITY_BANDS_M, type PinnedBuild } from '@av/client';
import { CONVERGENCE_LINE_LEVELS, convergenceScale, type LayerId } from '@av/contracts/layers';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { FIELD_ENCODINGS } from '@av/contracts/wind-data';
import { themeOption, type MapTheme } from '../themes/registry';
import type { RgbaStop } from '../themes/theme';
import { bandStops, STAR_FIELD, type Band } from './bands';
import { CLEAR_VISIBILITY_M, REDUCED_VISIBILITY_M } from './visibility';
import { CLIMB_DRAWN_MPS, LIFT, type AltitudeReference } from './lift';

export { CLIMB_DRAWN_MPS, isLiftLayer, type AltitudeReference } from './lift';

// Preview-side layer facts, one record per `LayerId`; `features/` reads them through the helpers below.
// Dock channel records (glyphs, copy, visibility field) live in `channels.ts`.

/** One of the paired AGL and MSL lift layers that the altitude toggle switches between. */
interface LiftLayerRecord {
  readonly reference: AltitudeReference;
  readonly legendTitle: (unit: 'm' | 'ft') => string;
  /** The published lift palette colours ground elevation where there is no usable lift. */
  readonly publishedGroundColors: boolean;
}

/** A layer drawn on the GPU from its published scalar field (`FIELD_ENCODINGS`). */
export interface ScalarLayerRecord {
  /** Ramp-unit values at the two ends of the colour ramp; values outside clamp to the ends. */
  readonly range: readonly [number, number];
  /** Ramp stops per theme, `at` in ramp units. */
  readonly stops: Readonly<Record<MapTheme, readonly RgbaStop[]>>;
  /** Descriptor value of a ramp value, when the ramp reads a linear function of the field (Climb: net climb of w*); the same value when absent. */
  readonly field?: (rampValue: number) => number;
  /** Legend sentence on what the value means. */
  readonly help: string;
  /** Stepped bands the legend lists: lower edge in ramp units (the first is open below) and colour. */
  readonly bands?: readonly Band[];
  /** Descriptor units per ramp unit on a native grid of `spacingM` metres; 1 when absent. */
  readonly scale?: (spacingM: number) => number;
  /** Colour of cells the layer did not evaluate (no-lift), per theme; a `hazardShare` layer hatches it. */
  readonly veil?: Readonly<Record<MapTheme, readonly [number, number, number, number]>>;
  /** Zoomed out past the grid, only positive values draw. */
  readonly positiveWhenCoarse?: true;
  /** Levels in ramp units traced as vector lines while the layer draws as an overlay; the last is drawn strongest. */
  readonly lines?: readonly number[];
  /** Legend labels of `bands` after the first, in place of their edge values. */
  readonly bandLabels?: readonly string[];
  /** Unit the key's title names for labelled bands; the descriptor's when absent. */
  readonly bandUnit?: string;
  /** Word for veiled cells in the legend and readout; 'not evaluated' when absent. */
  readonly veilLabel?: string;
  /** No-lift draws as a hatch, coarse texels carry a hazard share (`STAR_HAZARD_SHIFT`) drawn as its lines over the band, and values blend over rated cells only. */
  readonly hazardShare?: true;
  /** Draws the Cloud base gradient from the field's cloud planes (`prepareCloudPlanes`), with soft edges on maybe. */
  readonly cloudTiers?: true;
  /** Legend labels round to this many display units, with digit grouping. */
  readonly labelStep?: number;
}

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
/** Infrared cloud (Slate) is brighter, so it fades further. */
const IR_CLOUD = 0.8;

/**
 * Peak net climb (`peakNetClimbMps`) over 0 … 5 m/s: clear below 0.3 m/s (no usable climb), then green through
 * yellow and orange to red and magenta, opaque enough to read over terrain, sea and cloud and
 * distinct from lift's earth tones and rain's blues.
 */
const CLIMB: readonly RgbaStop[] = [
  { at: 0, r: 120, g: 200, b: 90, a: 0 },
  { at: CLIMB_DRAWN_MPS, r: 120, g: 200, b: 90, a: 0 },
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
const CONVERGENCE_RANGE = [-0.6, 1.6] as const, CONVERGENCE = bandStops(CONVERGENCE_BANDS, CONVERGENCE_RANGE);

const CONVERGENCE_VEIL = [120, 130, 145, 30] as const;

/** CAPE (J/kg) in stepped purples, clear below 250 and darkest from 4,000; no hue the other Fields or rain use. */
const CAPE_BANDS: readonly Band[] = [
  { from: -Infinity, color: '#000000', alpha: 0 }, { from: 250, color: '#EFE8F8', alpha: 120 }, { from: 500, color: '#E0D0F2', alpha: 160 },
  { from: 1000, color: '#C3A6E8', alpha: 185 }, { from: 1500, color: '#A77BD8', alpha: 205 }, { from: 2000, color: '#7A45C0', alpha: 220 },
  { from: 3000, color: '#5A2AA6', alpha: 235 }, { from: 4000, color: '#3E1580', alpha: 245 }
];
const CAPE_RANGE = [0, 5000] as const, CAPE = bandStops(CAPE_BANDS, CAPE_RANGE);
/**
 * Cloud base (m MSL) in a smooth sky-altitude gradient over 0 … 5,000 m: warm amber/gold for low ceilings,
 * transitioning through soft sage and sky cyan to crisp alpine blue and high-altitude indigo (luminous periwinkle
 * on Dark Slate). Distinct from Dry top (ochre→crimson), Dry climb (green→magenta), Stars (green) and CAPE (purple).
 */
const CLOUD_BASE: readonly RgbaStop[] = [
  { at: 0, r: 232, g: 154, b: 78, a: 176 },
  { at: 1000, r: 223, g: 196, b: 99, a: 176 },
  { at: 2000, r: 120, g: 194, b: 148, a: 176 },
  { at: 3000, r: 54, g: 161, b: 190, a: 176 },
  { at: 4000, r: 52, g: 116, b: 204, a: 176 },
  { at: 5000, r: 79, g: 78, b: 184, a: 176 }
];
const CLOUD_BASE_DARK: readonly RgbaStop[] = [
  { at: 0, r: 240, g: 164, b: 88, a: 180 },
  { at: 1000, r: 230, g: 204, b: 110, a: 180 },
  { at: 2000, r: 122, g: 208, b: 158, a: 180 },
  { at: 3000, r: 74, g: 192, b: 223, a: 180 },
  { at: 4000, r: 96, g: 158, b: 255, a: 180 },
  { at: 5000, r: 150, g: 139, b: 255, a: 180 }
];
const CLOUD_BASE_RANGE = [0, 5000] as const;
/** Visibility (m) in experimental map bands: magenta (<1.5 km), vermilion (1.5–5 km), steel blue (5–10 km), transparent ≥10 km. */
const VISIBILITY_BANDS: readonly Band[] = [
  { from: -Infinity, color: '#7A1F7A', alpha: 215 }, { from: SURFACE_VISIBILITY_BANDS_M.veryLow, color: '#D94E2A', alpha: 205 },
  { from: REDUCED_VISIBILITY_M, color: '#6A9BD1', alpha: 185 }, { from: CLEAR_VISIBILITY_M, color: '#FFFFFF', alpha: 0 }
];
const VISIBILITY_BANDS_DARK: readonly Band[] = [
  { from: -Infinity, color: '#F28CF2', alpha: 220 }, { from: SURFACE_VISIBILITY_BANDS_M.veryLow, color: '#F27B50', alpha: 205 },
  { from: REDUCED_VISIBILITY_M, color: '#4E79A8', alpha: 170 }, { from: CLEAR_VISIBILITY_M, color: '#FFFFFF', alpha: 0 }
];
const VISIBILITY_RANGE = [0, 10500] as const;
const VISIBILITY = bandStops(VISIBILITY_BANDS, VISIBILITY_RANGE), VISIBILITY_DARK = bandStops(VISIBILITY_BANDS_DARK, VISIBILITY_RANGE);
/**
 * Total cloud cover (%) over 0 … 100%: clear under 10%, then cool slate-cobalt overcast shade on daylight themes
 * (separating by cool hue from neutral-warm hillshade while keeping dark isobars and white wind trails crisp;
 * Classic scales alpha by 0.9 for its 1.0 default field opacity) and luminous ice-silver on dark Slate.
 */
export const CLOUD_COVER_CLEAR_PCT = 10;
const CLOUD_COVER: readonly RgbaStop[] = [
  { at: 0, r: 96, g: 124, b: 158, a: 0 },
  { at: CLOUD_COVER_CLEAR_PCT, r: 96, g: 124, b: 158, a: 0 },
  { at: 25, r: 92, g: 120, b: 156, a: 76 },
  { at: 50, r: 66, g: 94, b: 132, a: 134 },
  { at: 65, r: 48, g: 76, b: 115, a: 168 },
  { at: 85, r: 36, g: 59, b: 96, a: 194 },
  { at: 100, r: 28, g: 48, b: 82, a: 210 }
];
const CLOUD_COVER_CLASSIC: readonly RgbaStop[] = CLOUD_COVER.map(stop => ({ ...stop, a: Math.round(stop.a * 0.9) }));
const CLOUD_COVER_DARK: readonly RgbaStop[] = [
  { at: 0, r: 138, g: 166, b: 196, a: 0 },
  { at: CLOUD_COVER_CLEAR_PCT, r: 138, g: 166, b: 196, a: 0 },
  { at: 25, r: 144, g: 172, b: 202, a: 66 },
  { at: 50, r: 168, g: 193, b: 220, a: 114 },
  { at: 65, r: 186, g: 208, b: 232, a: 144 },
  { at: 85, r: 206, g: 224, b: 243, a: 168 },
  { at: 100, r: 224, g: 237, b: 250, a: 188 }
];
const CAPE_PARCEL: Readonly<Record<string, string>> = { 'surface-based': 'surface parcel', 'mixed-layer': 'mixed-layer', 'most-unstable': 'most-unstable' };

const LAYER_RECORDS: Readonly<Record<LayerId, LayerRecord>> = {
  [LIFT.msl]: { lift: {
    reference: 'msl', legendTitle: unit => `Dry top (${unit} MSL)`, publishedGroundColors: true
  }, sky: LIGHT_SKY },
  [LIFT.agl]: { lift: {
    reference: 'agl', legendTitle: unit => `Dry top (${unit} AGL)`, publishedGroundColors: false
  }, sky: LIGHT_SKY },
  'precip-rate': { hidden: true },
  'thermal-velocity': { shortName: 'Dry climb', scalar: {
    range: [0, 5], stops: { stone: CLIMB, chart: CLIMB, classic: CLIMB, slate: CLIMB }, field: thermalVelocityForNetClimb,
    help: 'Dry peak net'
  }, sky: LIGHT_SKY },
  'thermal-top-msl': {},
  'pbl-height-agl': {},
  'sensible-heat-flux': {},
  'latent-heat-flux': {},
  'surface-lcl-msl': { shortName: 'Cloud base', scalar: {
    range: CLOUD_BASE_RANGE, stops: { stone: CLOUD_BASE, chart: CLOUD_BASE, classic: CLOUD_BASE, slate: CLOUD_BASE_DARK },
    cloudTiers: true, labelStep: 100, help: 'Cumulus base above sea level'
  }, sky: { cloud: 0.5, rainFill: 0 } },
  'cape-jkg': { shortName: 'CAPE', scalar: {
    range: CAPE_RANGE, stops: { stone: CAPE, chart: CAPE, classic: CAPE, slate: CAPE }, bands: CAPE_BANDS,
    bandLabels: ['250', '500', '1k', '1.5k', '2k', '3k', '4k'], help: 'Convective energy'
  }, sky: { cloud: 0.5, rainFill: 0 } },
  'cloud-cover-total': { shortName: 'Cloud cover', scalar: {
    range: [0, 100], stops: { stone: CLOUD_COVER, chart: CLOUD_COVER, classic: CLOUD_COVER_CLASSIC, slate: CLOUD_COVER_DARK },
    help: 'Total sky cover, low to high'
  }, sky: { cloud: 0, rainFill: 0 } },
  'cloud-cover-low': { shortName: 'Cloud' },
  'sfc-temp-c': {},
  'sfc-dewpoint-c': {},
  'mslp-hpa': {},
  'wind-10m-u': {},
  'wind-10m-v': {},
  'wind-gust-10m': {},
  'bl-mean-wind-u': {},
  'bl-mean-wind-v': {},
  // A Field; its lines also draw over any Field as Convergence lines.
  'bl-convergence': { shortName: 'Convergence', scalar: {
    range: CONVERGENCE_RANGE, stops: { stone: CONVERGENCE, chart: CONVERGENCE, classic: CONVERGENCE, slate: CONVERGENCE }, bands: CONVERGENCE_BANDS,
    scale: convergenceScale, veil: { stone: CONVERGENCE_VEIL, chart: CONVERGENCE_VEIL, classic: CONVERGENCE_VEIL, slate: CONVERGENCE_VEIL }, positiveWhenCoarse: true, lines: CONVERGENCE_LINE_LEVELS,
    help: 'Rising and sinking air, terrain flow and wave removed'
  }, sky: { cloud: 0.5, rainFill: 0 } },
  'bl-terrain-w': {},
  'bl-wind-convergence': {},
  // The Convergence Field with terrain flow and wave left in; it traces no lines of its own.
  'bl-w': { shortName: 'All up/down', scalar: {
    range: CONVERGENCE_RANGE, stops: { stone: CONVERGENCE, chart: CONVERGENCE, classic: CONVERGENCE, slate: CONVERGENCE }, bands: CONVERGENCE_BANDS,
    scale: convergenceScale, veil: { stone: CONVERGENCE_VEIL, chart: CONVERGENCE_VEIL, classic: CONVERGENCE_VEIL, slate: CONVERGENCE_VEIL }, positiveWhenCoarse: true,
    help: 'All rising and sinking air, terrain flow and wave included'
  }, sky: { cloud: 0.5, rainFill: 0 } },
  'star-rating': { shortName: 'Stars', scalar: STAR_FIELD },
  'star-rating-reason': { hidden: true },
  'storm-level': { hidden: true },
  'cloud-cover-mid': { hidden: true },
  'cloud-cover-high': { hidden: true },
  visibility: { shortName: 'Visibility', scalar: {
    range: VISIBILITY_RANGE, stops: { stone: VISIBILITY, chart: VISIBILITY, classic: VISIBILITY, slate: VISIBILITY_DARK },
    bands: VISIBILITY_BANDS, help: 'Horizontal visibility at the surface'
  }, sky: { cloud: 0.5, rainFill: 0 } }
};

export const layerRecord = (layer: LayerId): LayerRecord => LAYER_RECORDS[layer];

/** The sky over the drawn Field: `layer` null while no Field draws (hidden, or peeking). Rain over Convergence would sit beside its sink blues, so it keeps only its rims. */
export function skyOverField(layer: LayerId | null, theme: MapTheme): SkyOverField {
  const sky = layer ? LAYER_RECORDS[layer].sky ?? FULL_SKY : FULL_SKY;
  return themeOption(theme).cloudStyle === 'satellite-ir' && sky.cloud < 1 ? { ...sky, cloud: sky.cloud * IR_CLOUD } : sky;
}

/** The scalar record of a layer the preview draws from its published field, or null. */
export const scalarLayer = (layer: LayerId): ScalarLayerRecord | null => {
  const scalar = LAYER_RECORDS[layer].scalar;
  return scalar && FIELD_ENCODINGS[layer] ? scalar : null;
};

const TERRAIN_FLOW_REMOVED_HELP = 'Rising and sinking air, terrain flow removed';
/** Grids coarser than maximumAloftRemovalSpacingM remove terrain flow only. */
export function scalarHelp(layer: LayerId, build: PinnedBuild | null): string {
  const help = scalarLayer(layer)?.help ?? '', descriptor = build?.manifest.descriptors.layers[layer], methodId = descriptor?.methodId;
  // CAPE names the model's parcel, which decides how it reads at night.
  if (layer === 'cape-jkg') { const parcel = CAPE_PARCEL[String(descriptor?.definition?.parcel)]; return parcel ? `${help}, ${parcel}` : help; }
  if (layer !== 'bl-convergence' || !build || !methodId) return help;
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
  return grid && gridSpacingM(grid) > (build.manifest.descriptors.methods[methodId]?.parameters.maximumAloftRemovalSpacingM ?? 0) ? TERRAIN_FLOW_REMOVED_HELP : help;
}

/** Up/down layers, whose sink the ascent-only switch hides. */
export const canHideSink = (layer: LayerId): boolean => !!scalarLayer(layer)?.positiveWhenCoarse;

/** Descriptor units per ramp unit of a scalar layer drawn on `grid`. */
export const scalarScale = (layer: LayerId, grid: Grid | null): number => {
  const scale = LAYER_RECORDS[layer].scalar?.scale;
  return scale && grid ? scale(gridSpacingM(grid)) : 1;
};

/** The lift layer shown for an altitude reference. */
export const liftLayerFor = (reference: AltitudeReference): LayerId => LIFT[reference];
