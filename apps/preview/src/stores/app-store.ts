import { signal, type ReadonlySignal, type Signal } from '@preact/signals';
import type { LayerId } from '@av/contracts/layers';
import { XC_DEFAULTS, type XcSettings } from '../features/xc/xc-settings';
import type { ModelId } from '@av/contracts/publication';
import type { DisplayUnits, GeoPoint, PinnedBuild, PointCardValues, PointHorizon, PointSeries, UnitPreferences } from '@av/client';
import { toUnitPreferences, type LinkedUnits } from '../platform/units';
import type { PointViewMode, WindgramTheme } from '@av/windgram';
import type { AltitudeReference } from '../layers/registry';
import { DEFAULT_THEME, type MapTheme } from '../themes/registry';
import { DEFAULT_CHART_THEME } from '../themes/windgram';
import type { WindHeight, WindStatus, WindStyle } from '../features/wind/wind-model';
import type { SkyStatus } from '../features/sky/sky-composite';
import type { ParentRequest } from '../features/point/parent-check';
import type { PointHour } from '../features/point/point-session';
import type { CardAirspace } from '@av/windgram/airspace';
import type { LayerOption } from '../features/forecast/forecast-model';
import type { SatelliteChoice } from '../features/map/basemap';
import { layerOpacity, type OpacityChoices } from './layer-opacity';
import type { OverlayState } from '../channels/overlay-state';

export interface PreviewIntent extends Partial<XcSettings> {
  readonly model: ModelId;
  readonly reference: AltitudeReference;
  /** The field drawn: a field layer, or null for Lift. */
  readonly customLayer: LayerId | null;
  /** The field the pilot last chose; it is drawn again on a build that has it. */
  readonly requestedLayer: LayerId | null;
  /** Lift and field opacity for this theme and field; the store derives it from `opacityChoices`. */
  readonly opacity: number;
  readonly opacityChoices: OpacityChoices;
  readonly units: UnitPreferences;
  /** Only explicit URL units travel to another device. */
  readonly linkedUnits?: LinkedUnits | null;
  readonly theme: MapTheme;
  readonly liftVisible: boolean;
  /** Ridge (features/ridge) draws in place of the chosen Field, which stays chosen and returns when another Field is picked. */
  readonly ridge: boolean;
  readonly ridgeHatches: boolean;
  /** XC distance (features/xc) draws reachable Open or Triangle distance over the map. */
  readonly xcDistance?: boolean;
  readonly cloudsVisible: boolean;
  readonly rainVisible: boolean;
  readonly isobarsVisible: boolean;
  readonly convergenceLinesVisible: boolean;
  /** Stepped up/down layers hide sink. */
  readonly ascentOnly: boolean;
  /** Convergence draws terrain flow and wave in (`bl-w`). */
  readonly terrainWave: boolean;
  /** Airspace draws on the map (`features/airspace`). */
  readonly airspaceVisible: boolean;
  /** Catalog launches draw and snap on the map (`features/sites`); saved places draw either way. Stored in the browser, not the link. */
  readonly sitesVisible: boolean;
  /** Satellite imagery requested by the pilot (`features/map/basemap`). */
  readonly satelliteVisible: boolean;
  /** Satellite imagery is currently drawing (configured, switched on, and online). */
  readonly satelliteActive: boolean;
  /** Selected satellite imagery mode (`base` clear aerial, `auto` forecast month, or `q1`–`q4`). */
  readonly satelliteSeason: SatelliteChoice;
  readonly peeking: boolean;
  readonly windStyle: WindStyle;
  readonly windVisible: boolean;
  readonly windPaused: boolean;
  readonly windHeight: WindHeight;
  readonly fixedWindHeight: number;
  readonly fixedMslWindHeight?: number;
  readonly pointHorizon: PointHorizon;
  readonly pointViewMode: PointViewMode;
  /** Chart theme for the Windgram and the route section. Kept in the browser, not the link. */
  readonly windgramTheme: WindgramTheme;
  readonly requestedTime: string | null;
  /** Immutable build selected by a briefing link. */
  readonly requestedRun?: string | null;
}

type CompositeIntentDefaults = Pick<PreviewIntent, 'theme' | 'liftVisible' | 'ridge' | 'ridgeHatches' | 'xcDistance' | keyof XcSettings | 'cloudsVisible' | 'rainVisible' | 'isobarsVisible' | 'convergenceLinesVisible' | 'ascentOnly' | 'terrainWave' | 'airspaceVisible' | 'sitesVisible' | 'satelliteVisible' | 'satelliteActive' | 'satelliteSeason' | 'peeking' | 'pointViewMode' | 'windgramTheme'>;
type PreviewInitialIntent = Omit<PreviewIntent, keyof CompositeIntentDefaults | 'opacity' | 'requestedLayer' | 'units'>
  & { readonly units: DisplayUnits }
  & Partial<CompositeIntentDefaults & Pick<PreviewIntent, 'requestedLayer'>>;

interface ForecastView {
  readonly build: PinnedBuild | null;
  readonly selectedFrame: string | null;
  readonly pendingModel: ModelId | null;
  /** Auto is resolving a first build for this view. */
  readonly resolving: boolean;
  /** A switch to Auto is resolving while the model before it stays on screen. */
  readonly autoSwitching?: 'chosen' | 'restore' | null;
  readonly expired: boolean;
  readonly mapReady: boolean;
  readonly mapFailed: boolean;
  readonly atMinZoom?: boolean;
  readonly atMaxZoom?: boolean;
  readonly layers: readonly LayerOption[];
  /** IANA zone of the map clock: the map centre's civil zone, or the browser's before the camera follows a place. */
  readonly timeZone: string;
  /** True when the map clock fell back to UTC because timezone lookup was unavailable. */
  readonly timeZoneFallback?: boolean;
  readonly mapCenter: { readonly lat: number; readonly lng: number } | null;
}

interface WindView {
  readonly status: WindStatus;
  readonly overview: boolean;
  readonly displayed: boolean;
  readonly supported: boolean;
  readonly groundM?: number | null;
}

interface PointView {
  readonly at?: GeoPoint | null;
  readonly open: boolean;
  readonly location: string;
  readonly detailLocation?: string;
  readonly busy: boolean;
  readonly status: string;
  readonly wind: string;
  /** Whether the open point is saved. */
  readonly saved?: boolean;
  /** The open point as a launch or saved place: coordinates for its pack, wind directions, whether the pilot can rename it, and whether its catalog altitude is still being read. */
  readonly site?: { readonly lat: number; readonly lon: number; readonly altitude?: number; readonly wind?: number; readonly windEstimated?: true; readonly ref?: number; readonly own?: true } | null;
  /** The Windgram is shown instead of the card. */
  readonly expanded?: boolean;
  /** The expanded Windgram fills the screen above the dock. */
  readonly full?: boolean;
  /** The selected hour's values on the card; null while they load. */
  readonly card?: PointCardValues | null;
  readonly parent?: Pick<ParentRequest, 'api' | 'point'> | null;
  /** The card's hour, which shows on the map's clock like the dock's. */
  readonly validMs?: number | null;
  /** The series failed before any value arrived. */
  readonly failed?: boolean;
  /** The point lies wholly outside the build's coverage domain. */
  readonly outside?: boolean;
  /** Every loaded hour's stars, for the Clock. */
  readonly hours?: readonly PointHour[];
  /** See `PointCardState.airspace`. */
  readonly airspace?: CardAirspace | null;
  /** True when a `ctl`/`nogo`/`danger` polygon lies within 5 km laterally while none is overhead, or `'unknown'` when a neighbouring tile failed. */
  readonly airspaceNearby?: boolean | 'unknown';
  /** Pressure levels for the selected hour, used by the airspace inspector for `flightLevelM`. */
  readonly levels?: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[];
  /** Ground elevation at the point, metres. */
  readonly elevationM?: number | null;
  /** `elevationM` is the model's smoothed ground: the point has no site terrain. */
  readonly elevationModel?: boolean;
  /** The day-wind ribbon is open for the active point. */
  readonly windOpen?: boolean;
  /** Loaded point series and its build, for the card's ambient curve and the day-wind ribbon. */
  readonly series?: PointSeries | null;
  readonly seriesBuild?: PinnedBuild | null;
}

/* The Place sheet, its back gesture, and the height controls must agree when the card can show wind. */
export function pointWindVisible(point: PointView | undefined): boolean {
  return Boolean(point?.open && point.windOpen && !point.expanded && !point.failed && !point.outside);
}

interface LocationView {
  readonly message: string;
  readonly detail: string;
  readonly busy: boolean;
}

interface NoticeView {
  readonly error: string;
  /** Optional action link shown in the error toast (e.g. standalone launches on WebGL2 failure). */
  readonly errorLink?: { readonly href: string; readonly label: string } | null;
  readonly horizon: string;
  /** A short note on why a shortcut did nothing; clears itself. */
  readonly places?: string;
  readonly hint: string;
  readonly hintTone?: 'info' | 'warn';
  readonly freshness: string;
  /** Visible model-run label, e.g. `06Z run · 3 h old`; empty without a live build. */
  readonly runAge: string;
  /** Set while the catalog advertises a newer run than the pinned build; offers an update. */
  readonly newRun: string;
  /** Update is loading the offered run, or it did not load and Update retries. */
  readonly newRunState: 'offered' | 'loading' | 'retry';
  /** Sky channels not drawing the selected hour, shown on their layer buttons. */
  readonly skyStatus: SkyStatus;
  /** Why the Cloud base Field draws nothing in view ("Night: no thermals"), or empty. */
  readonly cloudNote: string;
  readonly scaleWidth: number;
  readonly scaleText: string;
  /** The map is zoomed out past where airspace draws. */
  readonly airspaceFar: boolean;
  /** Basemap tiles keep failing online with none loading. */
  readonly basemapDown: boolean;
  /** The map's WebGL context was lost and restored without a page reload, leaving deck.gl layers unavailable. */
  readonly gpuLost?: boolean;
  /** An airspace tile in view failed to load: the map's blank there is unknown, not clear. */
  readonly airspaceFailed?: boolean;
  /** A satellite tile in view failed to load while Satellite is on. */
  readonly satelliteFailed?: boolean;
  /** The hour on screen failed to load its convergence lines. */
  readonly convergenceFailed?: boolean;
  /** The map is zoomed out past where Ridge draws. */
  readonly ridgeFar?: boolean;
  /** The map is zoomed out to where isobars take their wider steps (`isobarsFar`). */
  readonly isobarsFar?: boolean;
  /** Ridge's build, hour or a tile in view failed to load. */
  readonly ridgeFailed?: boolean;
  /** XC reach tile state (`not-ready` right after publication, `coarse` when detail fails, `offline` on saved packs, or `failed`). */
  readonly xcFailed?: false | 'not-ready' | 'failed' | 'coarse' | 'offline';
}

export interface PreviewView {
  readonly intent: ReadonlySignal<PreviewIntent>;
  readonly forecast: ReadonlySignal<ForecastView>;
  readonly overlay: ReadonlySignal<OverlayState>;
  readonly wind: ReadonlySignal<WindView>;
  readonly point: ReadonlySignal<PointView>;
  readonly ridgeMps: ReadonlySignal<number | null>;
  readonly location: ReadonlySignal<LocationView>;
  readonly notices: ReadonlySignal<NoticeView>;
}

export interface PreviewStore {
  readonly view: PreviewView;
  readonly writer: PreviewWriter;
}

export interface PreviewWriter {
  intent(update: Partial<Omit<PreviewIntent, 'opacity' | 'units'>> & { readonly units?: DisplayUnits }): void;
  forecast(update: Partial<ForecastView>): void;
  overlay(update: OverlayState): void;
  wind(update: Partial<WindView>): void;
  point(update: Partial<PointView>): void;
  ridgeMps(value: number | null): void;
  location(update: Partial<LocationView>): void;
  notices(update: Partial<NoticeView>): void;
}

export function preparedAxisReadiness(
  frames: readonly { id: string }[], previews: ReadonlySet<string>, details: ReadonlySet<string>, wind: ReadonlySet<string> | null
): { overviewReady: number; overviewTotal: number } {
  let overviewReady = 0;
  for (const { id } of frames) if ((details.has(id) || previews.has(id)) && (wind === null || wind.has(id))) overviewReady++;
  return { overviewReady, overviewTotal: frames.length };
}

export interface PreviewInitialState {
  readonly intent: PreviewInitialIntent;
  readonly forecast: ForecastView;
  readonly overlay: OverlayState;
  readonly wind: WindView;
  readonly point: PointView;
  readonly location: LocationView;
  readonly notices: NoticeView;
}

export const emptyOverlay: OverlayState = {
  displayed: null, requested: null, quality: null, viewLoading: false,
  overviewReady: 0, overviewTotal: 0, overviewFailed: 0, incomplete: false, replacementFailed: false
};

function signalOf<T>(initial: T): [Signal<T>, ReadonlySignal<T>] {
  const source = signal(initial);
  return [source, source as ReadonlySignal<T>];
}

function applyPatch<T extends object>(target: Signal<T>, update: Partial<T>): void {
  const current = target.value;
  let changed = false;
  for (const key of Object.keys(update) as Array<keyof T>) {
    if (!Object.is(current[key], update[key])) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  target.value = Object.freeze({ ...current, ...update });
}

/**
 * The preview's only application UI state boundary. Importing this module has
 * no browser side effects; `createPreviewStore` returns an independent instance.
 */
export function createPreviewStore(initial: PreviewInitialState): PreviewStore {
  const defaulted = {
    theme: DEFAULT_THEME,
    liftVisible: true,
    ridge: false,
    ridgeHatches: false,
    xcDistance: false,
    ...XC_DEFAULTS,
    cloudsVisible: true,
    rainVisible: true,
    isobarsVisible: false,
    convergenceLinesVisible: true,
    ascentOnly: true,
    terrainWave: true,
    airspaceVisible: false,
    sitesVisible: true,
    satelliteVisible: false,
    satelliteActive: false,
    satelliteSeason: 'base' as SatelliteChoice,
    peeking: false,
    pointViewMode: '3d' as const,
    windgramTheme: DEFAULT_CHART_THEME,
    requestedLayer: initial.intent.customLayer,
    requestedRun: null,
    ...initial.intent,
    units: toUnitPreferences(initial.intent.units)
  };
  const normalizedIntent: PreviewIntent = Object.freeze({ ...defaulted, opacity: layerOpacity(defaulted) });
  const [intent, intentView] = signalOf(normalizedIntent);
  const [forecast, forecastView] = signalOf(initial.forecast);
  const [overlay, overlayView] = signalOf(initial.overlay);
  const [wind, windView] = signalOf(initial.wind);
  const [point, pointView] = signalOf(initial.point);
  const ridgeMps = signal<number | null>(null);
  const [location, locationView] = signalOf(initial.location);
  const [notices, noticesView] = signalOf(initial.notices);

  const writer: PreviewWriter = {
    intent(update) {
      const normalized = update.units !== undefined ? { ...update, units: toUnitPreferences(update.units) } : update as Partial<Omit<PreviewIntent, 'opacity'>>;
      applyPatch(intent, { ...normalized, opacity: layerOpacity({ ...intent.value, ...normalized }) });
    },
    forecast(update) { applyPatch(forecast, update); },
    overlay(update) { if (overlay.value !== update) overlay.value = update; },
    wind(update) { applyPatch(wind, update); },
    point(update) { applyPatch(point, update); },
    ridgeMps(value) { ridgeMps.value = value; },
    location(update) { applyPatch(location, update); },
    notices(update) {
      let patch = update;
      if ('error' in patch && !('errorLink' in patch) && notices.value.errorLink != null) {
        patch = { ...patch, errorLink: null };
      }
      if ('hint' in patch && !('hintTone' in patch) && notices.value.hintTone && notices.value.hintTone !== 'info') {
        patch = { ...patch, hintTone: 'info' };
      }
      applyPatch(notices, patch);
    }
  };

  return {
    view: { intent: intentView, forecast: forecastView, overlay: overlayView, wind: windView, point: pointView, ridgeMps, location: locationView, notices: noticesView },
    writer
  };
}
