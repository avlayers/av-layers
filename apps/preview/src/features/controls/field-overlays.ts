import type { LayerId } from '@av/contracts/layers';
import { readXcSettings, type XcSettings } from '../xc/xc-settings';
import type { PreviewIntent } from '../../stores/app-store';
import type { SatelliteChoice } from '../navigation/url-state';
import { RIDGE_BUILD } from '../ridge/ridge-release';

const DOCK_LAYERS = ['bl-convergence', 'star-rating'] as const;
const EXTRA_LAYERS = ['cape-jkg', 'surface-lcl-msl', 'cloud-cover-total', 'visibility'] as const;
/** Ridge keeps the underlying Field's preferences. Dock order is independent of the saved Field. */
const START_FIELDS = ['lift', 'thermal-velocity', ...DOCK_LAYERS] as const;
type StartField = (typeof START_FIELDS)[number] | 'xc-distance';
const FIELDS = [...START_FIELDS, ...EXTRA_LAYERS] as const satisfies readonly ('lift' | LayerId)[];
export type Field = (typeof FIELDS)[number];
export const ROW_FIELDS = ['lift', RIDGE_BUILD ? 'ridge' : 'thermal-velocity', ...DOCK_LAYERS] as const;
export const LAYER_FIELDS = RIDGE_BUILD ? [...ROW_FIELDS, 'xc-distance', 'thermal-velocity', ...EXTRA_LAYERS] as const : [...FIELDS, 'xc-distance'] as const;

/** The row toggles a Field remembers. */
export interface OverlaySet {
  readonly wind: boolean;
  readonly clouds: boolean;
  readonly rain: boolean;
}

/** The Layers switches; one set for every Field. */
export interface MoreSet {
  readonly isobars: boolean;
  readonly convergenceLines: boolean;
  /** Convergence draws terrain flow and wave in. */
  readonly terrainWave: boolean;
  readonly ascentOnly: boolean;
  readonly ridgeHatches: boolean;
  readonly airspace: boolean;
  readonly launches: boolean;
  readonly satellite: boolean;
}

/** Each Field's row toggles until the pilot changes them. Stars rate clouds and rain already, so they start off there; CAPE and Cloud base keep the rain layer for its storm bolts. */
export const DEFAULT_OVERLAYS: Readonly<Record<Field, OverlaySet>> = {
  lift: { wind: true, clouds: true, rain: true },
  'thermal-velocity': { wind: true, clouds: false, rain: false },
  'bl-convergence': { wind: true, clouds: false, rain: false },
  'star-rating': { wind: true, clouds: false, rain: false },
  'cape-jkg': { wind: true, clouds: false, rain: true },
  'surface-lcl-msl': { wind: true, clouds: false, rain: true },
  'cloud-cover-total': { wind: true, clouds: false, rain: true },
  visibility: { wind: true, clouds: false, rain: true }
};

export const DEFAULT_MORE: MoreSet = { isobars: false, convergenceLines: true, terrainWave: true, ascentOnly: true, ridgeHatches: false, airspace: false, launches: true, satellite: false };

export const FIELDS_STORAGE_KEY = 'av.fields.v1';

/** Why a control does nothing; the row, the keys and the dock say it the same way. */
export const NO_WIND = 'No wind in this model';
/** The layer the Convergence Field draws with terrain flow and wave left in. */
export const ALL_MOTION_LAYER = 'bl-w' satisfies LayerId;
export const NO_ALL_MOTION = 'Not in this run';
export const NO_LINES = 'No lines on this model';
/** The hour's convergence lines failed to load; the Layers switch and the Field key say it the same way. */
export const LINES_FAILED = "Convergence lines didn't load";
/** Why the Clouds overlay stays off while Cloud cover draws as the Field. */
export const CLOUD_COVER_OVERLAY = 'Hidden over Cloud cover';
export const cloudsPrecluded = (intent: Pick<PreviewIntent, 'liftVisible' | 'ridge' | 'customLayer'> & { readonly xcDistance?: boolean }): boolean =>
  intent.liftVisible && !intent.ridge && !intent.xcDistance && intent.customLayer === 'cloud-cover-total';
const REFERENCE_OFF = 'Lift or wind only';
/** Why AGL/MSL does not apply to the shown Field (`layer`, null for Lift) and wind state, or null where it does. */
export const referenceOff = (layer: LayerId | null, windActive = false, numericWind = true, nonHeightField = false): string | null =>
  nonHeightField ? (windActive ? null : REFERENCE_OFF)
  : layer === null ? null : layer === 'surface-lcl-msl' ? (windActive && numericWind ? null : 'MSL only') : windActive ? null : REFERENCE_OFF;

/** What `av.fields.v1` holds: each Field's dock toggles, the Layers switches, and the Field shown last. */
export interface StoredFields extends Partial<XcSettings> {
  readonly sets: Partial<Record<Field, OverlaySet>>;
  readonly more: MoreSet;
  readonly last: StartField | null;
  readonly satSeason?: SatelliteChoice;
}

const isField = (value: unknown): value is Field => typeof value === 'string' && (FIELDS as readonly string[]).includes(value);
/** The Field of a drawn layer: Lift for null, Convergence for either of its layers, the layer itself, or null for no Field. */
export const fieldOf = (layer: LayerId | null): Field | null => layer === null ? 'lift' : layer === ALL_MOTION_LAYER ? 'bl-convergence' : isField(layer) ? layer : null;
/** A Field a cold open may return to. */
export const asStartField = (value: unknown): StartField | null =>
  value === 'xc-distance' ? 'xc-distance' : START_FIELDS.find(field => field === value) ?? null;

/** The layer the Convergence Field draws with `terrainWave` on or off. */
export const convergenceLayer = (terrainWave: boolean): LayerId => terrainWave ? ALL_MOTION_LAYER : 'bl-convergence';
/** Other scalar layers the dock can prepare. Ridge prepares its own terrain on selection. */
export const otherRowLayers = (shown: Field | null, terrainWave: boolean): LayerId[] =>
  ROW_FIELDS.flatMap(field => field === 'lift' || field === 'ridge' || field === shown ? [] : [field === 'bl-convergence' ? convergenceLayer(terrainWave) : field]);

const flags = <T extends object>(value: unknown, base: T): T => {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(base).map(([key, fallback]) => [key, typeof raw[key] === 'boolean' ? raw[key] : fallback])) as T;
};

/**
 * Before `more`, each Field kept its own Layers switches. Isobars on was always the pilot's choice, so the last Field's
 * carries over; the old off defaults for lines and ascent only give way to the new on defaults.
 */
function legacyMore(sets: unknown, last: StartField | null): Partial<MoreSet> {
  const shown = last && sets && typeof sets === 'object' ? (sets as Record<string, unknown>)[last] : undefined;
  return shown && typeof shown === 'object' ? { isobars: (shown as Record<string, unknown>).isobars } as Partial<MoreSet> : {};
}

/** The stored Layers airspace switch as `parseStoredFields` reads it, for the launch page, which needs it alone. */
export function storedAirspace(text: string | null): boolean {
  try { return (JSON.parse(text ?? 'null') as { more?: { airspace?: unknown } } | null)?.more?.airspace === true; } catch { return false; }
}

export function parseStoredFields(text: string | null): StoredFields {
  const empty: StoredFields = { sets: {}, more: DEFAULT_MORE, last: null };
  try {
    const raw: unknown = JSON.parse(text ?? 'null');
    if (!raw || typeof raw !== 'object') return empty;
    const { sets, more, last, satSeason, xcShape, xcWindow, xcPolar, xcHatches, xcStart } = raw as {
      sets?: unknown; more?: unknown; last?: unknown; satSeason?: unknown;
      xcShape?: unknown; xcWindow?: unknown; xcPolar?: unknown; xcHatches?: unknown; xcStart?: unknown;
    };
    const parsed: Partial<Record<Field, OverlaySet>> = {};
    for (const field of FIELDS) {
      const value = sets && typeof sets === 'object' ? (sets as Record<string, unknown>)[field] : undefined;
      if (value && typeof value === 'object') {
        const parsedSet = flags(value, DEFAULT_OVERLAYS[field]);
        parsed[field] = field === 'cloud-cover-total' ? { ...parsedSet, clouds: false } : parsedSet;
      }
    }
    const shownLast = asStartField(last);
    const validSeason = satSeason === 'auto' || satSeason === 'q1' || satSeason === 'q2' || satSeason === 'q3' || satSeason === 'q4' ? satSeason : undefined;
    const xc = readXcSettings(xcShape, xcWindow, xcPolar, xcHatches, xcStart);
    return {
      sets: parsed,
      more: flags(more ?? legacyMore(sets, shownLast), DEFAULT_MORE),
      last: shownLast,
      ...(validSeason ? { satSeason: validSeason } : {}),
      ...(xc.xcShape ? { xcShape: xc.xcShape } : {}),
      ...(xc.xcWindow ? { xcWindow: xc.xcWindow } : {}),
      ...(xc.xcPolar ? { xcPolar: xc.xcPolar } : {}),
      ...(xc.xcHatches !== null ? { xcHatches: xc.xcHatches } : {}),
      ...(xc.xcStart ? { xcStart: xc.xcStart } : {})
    };
  } catch { return empty; }
}

/** The row toggles the view shows now. */
export const overlaysOf = (intent: Pick<PreviewIntent, 'windVisible' | 'cloudsVisible' | 'rainVisible'>): OverlaySet =>
  ({ wind: intent.windVisible, clouds: intent.cloudsVisible, rain: intent.rainVisible });

/** Dock toggles and Layers switches as the intent fields they set; wind goes through the wind wiring instead. */
export const overlayIntent = (overlays: Pick<OverlaySet, 'clouds' | 'rain'>): Pick<PreviewIntent, 'cloudsVisible' | 'rainVisible'> =>
  ({ cloudsVisible: overlays.clouds, rainVisible: overlays.rain });
export const moreIntent = (more: MoreSet): Pick<PreviewIntent, 'isobarsVisible' | 'convergenceLinesVisible' | 'terrainWave' | 'ascentOnly' | 'ridgeHatches' | 'airspaceVisible' | 'sitesVisible' | 'satelliteVisible'> =>
  ({ isobarsVisible: more.isobars, convergenceLinesVisible: more.convergenceLines, terrainWave: more.terrainWave, ascentOnly: more.ascentOnly, ridgeHatches: more.ridgeHatches, airspaceVisible: more.airspace, sitesVisible: more.launches, satelliteVisible: more.satellite });
