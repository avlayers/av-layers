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
interface ScalarLayerRecord {
  /** Descriptor-unit values at the two ends of the colour ramp; values outside clamp to the ends. */
  readonly range: readonly [number, number];
  /** Ramp stops per theme, `at` in descriptor units. */
  readonly stops: Readonly<Record<MapTheme, readonly RgbaStop[]>>;
  /** Legend sentence on what the value means. */
  readonly help: string;
}

/** Preview-side facts about a forecast layer. The published layer descriptor owns label, units and palette. */
interface LayerRecord {
  readonly lift?: LiftLayerRecord;
  readonly scalar?: ScalarLayerRecord;
  /** Layer picker and legend name; defaults to the descriptor label. */
  readonly shortName?: string;
  /** Drawn by its own map channel and never offered as a custom layer. */
  readonly hidden?: true;
}

/** Climb strength over 0 … 5 m/s: clear at 0, teal to deep blue. */
const CLIMB_LIGHT: readonly RgbaStop[] = [
  { at: 0, r: 204, g: 236, b: 230, a: 0 },
  { at: 0.5, r: 153, g: 216, b: 201, a: 90 },
  { at: 1.5, r: 65, g: 174, b: 159, a: 170 },
  { at: 2.5, r: 35, g: 139, b: 150, a: 205 },
  { at: 3.5, r: 33, g: 102, b: 172, a: 225 },
  { at: 5, r: 37, g: 52, b: 148, a: 240 }
];
const CLIMB_DARK: readonly RgbaStop[] = [
  { at: 0, r: 20, g: 70, b: 80, a: 0 },
  { at: 0.5, r: 32, g: 110, b: 118, a: 80 },
  { at: 1.5, r: 46, g: 160, b: 160, a: 160 },
  { at: 2.5, r: 80, g: 200, b: 190, a: 200 },
  { at: 3.5, r: 140, g: 226, b: 214, a: 225 },
  { at: 5, r: 214, g: 248, b: 240, a: 245 }
];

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
    range: [0, 5], stops: { stone: CLIMB_LIGHT, chart: CLIMB_LIGHT, classic: CLIMB_LIGHT, slate: CLIMB_DARK },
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
  'bl-mean-wind-v': {}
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
