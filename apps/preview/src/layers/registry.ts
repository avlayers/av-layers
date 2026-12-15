import { gridSpacingM, type Grid } from '@av/contracts/geometry';
import type { PinnedBuild } from '@av/client';
import { CONVERGENCE_SWATCH_TOP, convergenceTopMps, isWholeMotionConvergence, LAYER_IDS, type LayerId } from '@av/contracts/layers';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { FIELD_ENCODINGS } from '@av/contracts/wind-data';
import { themeOption, type MapTheme } from '../themes/registry';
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
  /** Draws the Cloud base tiers and hilltop hatch from the field's cloud bits (`prepareCloudPlanes`), with its own labelled lines. */
  readonly cloudTiers?: true;
  /** Legend labels round to this many display units, with digit grouping. */
  readonly labelStep?: number;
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
/** Infrared cloud (Slate) is brighter, so it fades further. */
const IR_CLOUD = 0.8;

/**
 * Peak net climb (`peakNetClimbMps`) over 0 … 5 m/s: clear below 0.3 m/s (no usable climb), then green through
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

/**
 * Stars in green, stronger with the rating: faint at ½–1★, most vivid and opaque at 5★; clear below ½ star (night, no
 * thermals). Light themes deepen to forest green, slate brightens to mint. Each band is labelled by its lower edge.
 */
const STAR_EDGES = [0.5, 1.5, 2.5, 3.5, 4.5] as const;
const starBands = (colors: readonly (readonly [string, number])[]): Band[] =>
  [{ from: -Infinity, color: '#000000', alpha: 0 }, ...colors.map(([color, alpha], i) => ({ from: STAR_EDGES[i]!, color, alpha }))];
const STAR_BANDS = starBands([['#A8DDB9', 115], ['#5CC68F', 165], ['#1FA866', 205], ['#008A45', 238], ['#00632F', 252]]);
const STAR_BANDS_DARK = starBands([['#2E6B4E', 110], ['#3E9468', 155], ['#4DBE84', 200], ['#6FE0A2', 232], ['#B4FFD0', 250]]);
const STAR_RANGE = [0, 5] as const, STARS = bandStops(STAR_BANDS, STAR_RANGE), STARS_DARK = bandStops(STAR_BANDS_DARK, STAR_RANGE);
/** Hazard hatch lines: muted brick, quieter than the top stars. */
const HAZARD_LIGHT = [122, 31, 43, 170] as const, HAZARD_DARK = [240, 160, 168, 150] as const;
const CONVERGENCE_VEIL = [120, 130, 145, 30] as const;

/** CAPE (J/kg) in stepped purples, clear below 250 and darkest from 4,000; no hue the other Fields or rain use. */
const CAPE_BANDS: readonly Band[] = [
  { from: -Infinity, color: '#000000', alpha: 0 }, { from: 250, color: '#EFE8F8', alpha: 120 }, { from: 500, color: '#E0D0F2', alpha: 160 },
  { from: 1000, color: '#C3A6E8', alpha: 185 }, { from: 1500, color: '#A77BD8', alpha: 205 }, { from: 2000, color: '#7A45C0', alpha: 220 },
  { from: 3000, color: '#5A2AA6', alpha: 235 }, { from: 4000, color: '#3E1580', alpha: 245 }
];
const CAPE_RANGE = [0, 5000] as const, CAPE = bandStops(CAPE_BANDS, CAPE_RANGE);
/** Cloud base (m MSL) in five bands, sand to indigo with lightness falling evenly; the tier sets the alpha (lift-map-layer.ts). */
const CLOUD_BASE_BANDS: readonly Band[] = [
  { from: -Infinity, color: '#E7DA8B', alpha: 255 }, { from: 1000, color: '#71BF70', alpha: 255 }, { from: 2000, color: '#00988D', alpha: 255 },
  { from: 3000, color: '#005E90', alpha: 255 }, { from: 4000, color: '#21265F', alpha: 255 }
];
const CLOUD_BASE_RANGE = [0, 5000] as const, CLOUD_BASE = bandStops(CLOUD_BASE_BANDS, CLOUD_BASE_RANGE);
const CAPE_PARCEL: Readonly<Record<string, string>> = { 'surface-based': 'surface parcel', 'mixed-layer': 'mixed-layer', 'most-unstable': 'most-unstable' };

const LAYER_RECORDS: Readonly<Record<LayerId, LayerRecord>> = {
  'usable-lift-msl': { lift: {
    reference: 'msl', legendTitle: unit => `Dry top (${unit} MSL)`, publishedGroundColors: true,
    remapMask: 'usable-lift-agl'
  }, sky: LIGHT_SKY },
  'usable-lift-agl': { lift: {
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
    range: CLOUD_BASE_RANGE, stops: { stone: CLOUD_BASE, chart: CLOUD_BASE, classic: CLOUD_BASE, slate: CLOUD_BASE }, bands: CLOUD_BASE_BANDS,
    cloudTiers: true, labelStep: 100, help: 'Cumulus base above sea level'
  }, sky: { cloud: 0.5, rainFill: 0 } },
  'cape-jkg': { shortName: 'CAPE', scalar: {
    range: CAPE_RANGE, stops: { stone: CAPE, chart: CAPE, classic: CAPE, slate: CAPE }, bands: CAPE_BANDS,
    bandLabels: ['250', '500', '1k', '1.5k', '2k', '3k', '4k'], help: 'Convective energy'
  }, sky: { cloud: 0.5, rainFill: 0 } },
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
  // A Field; its lines also draw over any Field as Convergence lines.
  'bl-convergence': { shortName: 'Convergence', scalar: {
    range: CONVERGENCE_RANGE, stops: { stone: CONVERGENCE, chart: CONVERGENCE, classic: CONVERGENCE, slate: CONVERGENCE }, bands: CONVERGENCE_BANDS,
    scale: convergenceScale, veil: { stone: CONVERGENCE_VEIL, chart: CONVERGENCE_VEIL, classic: CONVERGENCE_VEIL, slate: CONVERGENCE_VEIL }, positiveWhenCoarse: true, lines: [0.49, 0.87],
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
  'star-rating': { shortName: 'Stars', scalar: {
    range: STAR_RANGE, stops: { stone: STARS, chart: STARS, classic: STARS, slate: STARS_DARK }, bands: STAR_BANDS,
    bandLabels: ['½', '1½', '2½', '3½', '4½'], veil: { stone: HAZARD_LIGHT, chart: HAZARD_LIGHT, classic: HAZARD_LIGHT, slate: HAZARD_DARK }, veilLabel: 'hazard', hazardShare: true, bandUnit: '★', help: 'Thermal rating, ½–5★'
  } },
  'star-rating-reason': { hidden: true },
  'storm-level': { hidden: true },
  'cloud-cover-mid': { hidden: true },
  'cloud-cover-high': { hidden: true }
};

/** The lowest net climb the Climb Field draws: its ramp's last clear stop. */
export const CLIMB_DRAWN_MPS = CLIMB.findLast(stop => stop.a === 0)!.at;

const LIFT_BY_REFERENCE = new Map<AltitudeReference, LayerId>(
  LAYER_IDS.flatMap(id => { const lift = LAYER_RECORDS[id].lift; return lift ? [[lift.reference, id] as const] : []; })
);

export const layerRecord = (layer: LayerId): LayerRecord => LAYER_RECORDS[layer];

/** The sky over the drawn Field: `layer` null while no Field draws (hidden, or peeking). Rain over Convergence would sit beside its sink blues, so it keeps only its rims. */
export function skyOverField(layer: LayerId | null, theme: MapTheme): SkyOverField {
  const sky = layer ? LAYER_RECORDS[layer].sky ?? FULL_SKY : FULL_SKY;
  return themeOption(theme).cloudStyle === 'satellite-ir' && sky.cloud < 1 ? { ...sky, cloud: sky.cloud * IR_CLOUD } : sky;
}

export const isLiftLayer = (layer: LayerId): boolean => !!LAYER_RECORDS[layer].lift;

/** The scalar record of a layer the preview draws from its published field, or null. */
export const scalarLayer = (layer: LayerId): ScalarLayerRecord | null => {
  const scalar = LAYER_RECORDS[layer].scalar;
  return scalar && FIELD_ENCODINGS[layer] ? scalar : null;
};

const WHOLE_MOTION_CONVERGENCE_HELP = 'Rising and sinking air, upper boundary layer', TERRAIN_FLOW_REMOVED_HELP = 'Rising and sinking air, terrain flow removed';
/**
 * A scalar layer's help as `build` draws it: retained version 1 Convergence draws the whole motion (delete with
 * `legacyConvergence: 'v1'`), and a grid coarser than the method's `maximumAloftRemovalSpacingM` removes terrain flow only.
 */
export function scalarHelp(layer: LayerId, build: PinnedBuild | null): string {
  const help = scalarLayer(layer)?.help ?? '', descriptor = build?.manifest.descriptors.layers[layer], methodId = descriptor?.methodId;
  // CAPE names the model's parcel, which decides how it reads at night.
  if (layer === 'cape-jkg') { const parcel = CAPE_PARCEL[String(descriptor?.definition?.parcel)]; return parcel ? `${help}, ${parcel}` : help; }
  if (layer !== 'bl-convergence' || !build || !methodId) return help;
  if (isWholeMotionConvergence(methodId)) return WHOLE_MOTION_CONVERGENCE_HELP;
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
