import type { LayerId } from '@av/contracts/layers';
import type { PreviewIntent } from '../../stores/app-store';

/** The Fields of the Field row, in order; only one draws at a time. */
export const ROW_FIELDS = ['lift', 'thermal-velocity', 'bl-convergence', 'star-rating'] as const satisfies readonly ('lift' | LayerId)[];
export type RowField = (typeof ROW_FIELDS)[number];

/** The overlays a Field remembers. Ascent only belongs to Convergence alone. */
export interface OverlaySet {
  readonly wind: boolean;
  readonly clouds: boolean;
  readonly rain: boolean;
  readonly isobars: boolean;
  readonly convergenceLines: boolean;
  readonly ascentOnly: boolean;
}

const set = (wind: boolean, clouds: boolean, rain: boolean, convergenceLines = false): OverlaySet => ({ wind, clouds, rain, isobars: false, convergenceLines, ascentOnly: false });

/** Each Field's overlays until the pilot changes them. Stars rate clouds and rain already, so they start off there. */
export const DEFAULT_OVERLAYS: Readonly<Record<RowField, OverlaySet>> = {
  lift: set(true, true, true),
  'thermal-velocity': set(true, false, false),
  'bl-convergence': set(true, false, false, true),
  'star-rating': set(true, false, false)
};

export const FIELDS_STORAGE_KEY = 'av.fields.v1';

/** Why a control does nothing; the row, the keys and the dock say it the same way. */
export const MISSING_FIELD: Readonly<Record<Exclude<RowField, 'lift'>, string>> = {
  'thermal-velocity': 'This model has no Climb', 'bl-convergence': 'This model has no Convergence', 'star-rating': 'This model has no star rating'
};
export const NO_WIND = 'This model has no wind to draw';
export const ASCENT_OFF = 'Ascent only applies to the Convergence field';
/** The layer the Convergence Field draws with terrain flow and wave left in. */
export const ALL_MOTION_LAYER = 'bl-w' satisfies LayerId;
export const ALL_MOTION_OFF = 'Terrain and wave applies to the Convergence field';
export const NO_ALL_MOTION = 'This forecast run has no map with terrain and wave';
export const REFERENCE_OFF = 'Above ground or sea level applies to the Lift field';

/** What `av.fields.v1` holds: each Field's overlays and the Field shown last. */
export interface StoredFields {
  readonly sets: Partial<Record<RowField, OverlaySet>>;
  readonly last: RowField | null;
}

const isRowField = (value: unknown): value is RowField => typeof value === 'string' && (ROW_FIELDS as readonly string[]).includes(value);
/** The row's Field for a drawn field: Lift for null, Convergence for either of its layers, or the layer itself. */
export const rowField = (layer: LayerId | null): RowField | null => layer === null ? 'lift' : layer === ALL_MOTION_LAYER ? 'bl-convergence' : isRowField(layer) ? layer : null;

export function parseStoredFields(text: string | null): StoredFields {
  try {
    const raw: unknown = JSON.parse(text ?? 'null');
    if (!raw || typeof raw !== 'object') return { sets: {}, last: null };
    const { sets, last } = raw as { sets?: unknown; last?: unknown };
    const parsed: Partial<Record<RowField, OverlaySet>> = {};
    for (const field of ROW_FIELDS) {
      const value = sets && typeof sets === 'object' ? (sets as Record<string, unknown>)[field] : undefined;
      if (!value || typeof value !== 'object') continue;
      const flags = value as Record<string, unknown>, base = DEFAULT_OVERLAYS[field];
      const flag = (key: keyof OverlaySet) => typeof flags[key] === 'boolean' ? flags[key] as boolean : base[key];
      parsed[field] = { wind: flag('wind'), clouds: flag('clouds'), rain: flag('rain'), isobars: flag('isobars'), convergenceLines: flag('convergenceLines'), ascentOnly: field === 'bl-convergence' && flag('ascentOnly') };
    }
    return { sets: parsed, last: isRowField(last) ? last : null };
  } catch { return { sets: {}, last: null }; }
}

/** The overlays the view shows now, as `field`'s set. */
export function overlaysOf(intent: Pick<PreviewIntent, 'windVisible' | 'cloudsVisible' | 'rainVisible' | 'isobarsVisible' | 'convergenceLinesVisible' | 'ascentOnly'>, field: RowField): OverlaySet {
  return {
    wind: intent.windVisible, clouds: intent.cloudsVisible, rain: intent.rainVisible, isobars: intent.isobarsVisible,
    convergenceLines: intent.convergenceLinesVisible, ascentOnly: field === 'bl-convergence' && intent.ascentOnly
  };
}

/** A set as the intent fields it sets; wind goes through the wind wiring instead. */
export function overlayIntent(overlays: OverlaySet): Pick<PreviewIntent, 'cloudsVisible' | 'rainVisible' | 'isobarsVisible' | 'convergenceLinesVisible' | 'ascentOnly'> {
  return { cloudsVisible: overlays.clouds, rainVisible: overlays.rain, isobarsVisible: overlays.isobars, convergenceLinesVisible: overlays.convergenceLines, ascentOnly: overlays.ascentOnly };
}
