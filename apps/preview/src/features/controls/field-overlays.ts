import type { LayerId } from '@av/contracts/layers';
import type { PreviewIntent } from '../../stores/app-store';

/** The Fields of the Field row, in order; only one draws at a time. */
export const ROW_FIELDS = ['lift', 'thermal-velocity', 'bl-convergence', 'star-rating'] as const satisfies readonly ('lift' | LayerId)[];
export type RowField = (typeof ROW_FIELDS)[number];

/** The row toggles a Field remembers. */
export interface OverlaySet {
  readonly wind: boolean;
  readonly clouds: boolean;
  readonly rain: boolean;
}

/** The ⋯ switches; one set for every Field. */
export interface MoreSet {
  readonly isobars: boolean;
  readonly convergenceLines: boolean;
  /** Convergence draws terrain flow and wave in. */
  readonly terrainWave: boolean;
  readonly ascentOnly: boolean;
}

/** Each Field's row toggles until the pilot changes them. Stars rate clouds and rain already, so they start off there. */
export const DEFAULT_OVERLAYS: Readonly<Record<RowField, OverlaySet>> = {
  lift: { wind: true, clouds: true, rain: true },
  'thermal-velocity': { wind: true, clouds: false, rain: false },
  'bl-convergence': { wind: true, clouds: false, rain: false },
  'star-rating': { wind: true, clouds: false, rain: false }
};

export const DEFAULT_MORE: MoreSet = { isobars: false, convergenceLines: true, terrainWave: true, ascentOnly: true };

export const FIELDS_STORAGE_KEY = 'av.fields.v1';

/** Why a control does nothing; the row, the keys and the dock say it the same way. */
export const NO_WIND = 'No wind in this model';
/** The layer the Convergence Field draws with terrain flow and wave left in. */
export const ALL_MOTION_LAYER = 'bl-w' satisfies LayerId;
export const NO_ALL_MOTION = 'This run has no terrain and wave map';
/** Why Terrain and wave and Ascent only draw nothing over another Field. */
export const CONVERGENCE_ONLY = 'Convergence only';
export const REFERENCE_OFF = 'AGL and MSL need the Lift field';

/** What `av.fields.v1` holds: each Field's row toggles, the ⋯ switches, and the Field shown last. */
export interface StoredFields {
  readonly sets: Partial<Record<RowField, OverlaySet>>;
  readonly more: MoreSet;
  readonly last: RowField | null;
}

const isRowField = (value: unknown): value is RowField => typeof value === 'string' && (ROW_FIELDS as readonly string[]).includes(value);
/** The row's Field for a drawn field: Lift for null, Convergence for either of its layers, or the layer itself. */
export const rowField = (layer: LayerId | null): RowField | null => layer === null ? 'lift' : layer === ALL_MOTION_LAYER ? 'bl-convergence' : isRowField(layer) ? layer : null;

/** The layer the Convergence Field draws with `terrainWave` on or off. */
export const convergenceLayer = (terrainWave: boolean): LayerId => terrainWave ? ALL_MOTION_LAYER : 'bl-convergence';

const flags = <T extends object>(value: unknown, base: T): T => {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(base).map(([key, fallback]) => [key, typeof raw[key] === 'boolean' ? raw[key] : fallback])) as T;
};

export function parseStoredFields(text: string | null): StoredFields {
  const empty: StoredFields = { sets: {}, more: DEFAULT_MORE, last: null };
  try {
    const raw: unknown = JSON.parse(text ?? 'null');
    if (!raw || typeof raw !== 'object') return empty;
    const { sets, more, last } = raw as { sets?: unknown; more?: unknown; last?: unknown };
    const parsed: Partial<Record<RowField, OverlaySet>> = {};
    for (const field of ROW_FIELDS) {
      const value = sets && typeof sets === 'object' ? (sets as Record<string, unknown>)[field] : undefined;
      if (value && typeof value === 'object') parsed[field] = flags(value, DEFAULT_OVERLAYS[field]);
    }
    return { sets: parsed, more: flags(more, DEFAULT_MORE), last: isRowField(last) ? last : null };
  } catch { return empty; }
}

/** The row toggles the view shows now. */
export const overlaysOf = (intent: Pick<PreviewIntent, 'windVisible' | 'cloudsVisible' | 'rainVisible'>): OverlaySet =>
  ({ wind: intent.windVisible, clouds: intent.cloudsVisible, rain: intent.rainVisible });

/** The ⋯ switches the view shows now. */
export const moreOf = (intent: Pick<PreviewIntent, 'isobarsVisible' | 'convergenceLinesVisible' | 'terrainWave' | 'ascentOnly'>): MoreSet =>
  ({ isobars: intent.isobarsVisible, convergenceLines: intent.convergenceLinesVisible, terrainWave: intent.terrainWave, ascentOnly: intent.ascentOnly });

/** Row toggles and ⋯ switches as the intent fields they set; wind goes through the wind wiring instead. */
export const overlayIntent = (overlays: Pick<OverlaySet, 'clouds' | 'rain'>): Pick<PreviewIntent, 'cloudsVisible' | 'rainVisible'> =>
  ({ cloudsVisible: overlays.clouds, rainVisible: overlays.rain });
export const moreIntent = (more: MoreSet): Pick<PreviewIntent, 'isobarsVisible' | 'convergenceLinesVisible' | 'terrainWave' | 'ascentOnly'> =>
  ({ isobarsVisible: more.isobars, convergenceLinesVisible: more.convergenceLines, terrainWave: more.terrainWave, ascentOnly: more.ascentOnly });
