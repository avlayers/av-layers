import { browserTimeZone, type UnitSystem } from '@av/client';
import type { PointViewMode } from '@av/windgram';
import { DEFAULT_THEME, parseMapTheme, type MapTheme } from '../themes/registry';
import type { Site } from '../features/sites/site-catalog';
import { previewQuery } from '../features/navigation/url-state';
import {
  parseWindPreferences,
  serializeWindPreferences,
  WIND_STORAGE_KEY,
  WIND_STOPS,
  type StoredWindPreferences,
  type WindControlState
} from '../features/wind/wind-model';
import { visibleCustomLayer } from '../features/forecast/forecast-model';
import { opacityKey, parseOpacityChoices, type OpacityChoices } from '../stores/layer-opacity';
import { emptyOverlay, type PreviewInitialState, type PreviewIntent } from '../stores/app-store';
import { initialModel, offlineFixture } from './services';


interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface Preferences {
  units(): UnitSystem | null;
  opacityChoices(): OpacityChoices;
  theme(): MapTheme | null;
  pointViewMode(): PointViewMode | null;
  wind(): StoredWindPreferences | null;
  /** Named launches opened, latest first; each a name and coordinates. */
  recentSites(): Site[];
  /** Launches the user saved, latest first. */
  favoriteSites(): Site[];
  setUnits(units: UnitSystem): void;
  setOpacityChoices(choices: OpacityChoices): void;
  setTheme(theme: MapTheme): void;
  setPointViewMode(mode: PointViewMode): void;
  setWind(state: WindControlState, fixedHeight: number): void;
  setRecentSites(sites: readonly Site[]): void;
  setFavoriteSites(sites: readonly Site[]): void;
}

type PreviewQuery = ReturnType<typeof previewQuery>;
type ResolvedDisplay = Pick<PreviewIntent, 'units' | 'opacityChoices' | 'theme' | 'liftVisible' | 'cloudsVisible'
  | 'rainVisible' | 'isobarsVisible' | 'convergenceLinesVisible' | 'ascentOnly' | 'windStyle' | 'windVisible' | 'windHeight'>;

/**
 * Display settings in their one precedence: URL value, then stored preference, then default.
 * Startup and history restore both read it, so back/forward lands where a fresh load would.
 */
export function resolveDisplay(query: PreviewQuery, preferences: Pick<Preferences, 'units' | 'opacityChoices' | 'theme' | 'wind'>): ResolvedDisplay {
  const storedWind = preferences.wind(), theme = query.theme ?? preferences.theme() ?? DEFAULT_THEME, opacityChoices = preferences.opacityChoices();
  return {
    units: query.units ?? preferences.units() ?? 'metric',
    // A linked opacity holds for the linked theme and field; every other view keeps the pilot's choice or its default.
    opacityChoices: query.opacity === null ? opacityChoices : { ...opacityChoices, [opacityKey(theme, visibleCustomLayer(query.layer))]: query.opacity },
    theme,
    liftVisible: query.liftVisible ?? true,
    cloudsVisible: query.cloudsVisible ?? true,
    rainVisible: query.rainVisible ?? true,
    isobarsVisible: query.isobarsVisible ?? false,
    convergenceLinesVisible: query.convergenceLinesVisible ?? false,
    ascentOnly: query.ascentOnly ?? false,
    windStyle: query.windStyle ?? storedWind?.style ?? 'trails',
    windVisible: query.windVisible ?? storedWind?.visible ?? true,
    windHeight: query.windHeight ?? storedWind?.height ?? 'surface'
  };
}

interface StartupSnapshot {
  readonly query: PreviewQuery;
  readonly preferences: Preferences;
  readonly initial: PreviewInitialState;
  readonly browserZone: string;
}

/** URL, stored preferences and defaults in their established precedence. */
export function createStartup(search: string, storage: StorageLike | null, offline = offlineFixture): StartupSnapshot {
  const read = (key: string): string | null => { try { return storage?.getItem(key) ?? null; } catch { return null; } };
  const write = (key: string, value: string): void => { try { storage?.setItem(key, value); } catch { /* ignore */ } };
  const storedSites = (key: string): Site[] => {
    try {
      const stored: unknown = JSON.parse(read(key) ?? '[]');
      return !Array.isArray(stored) ? [] : stored.filter(site => typeof site?.name === 'string' && site.name && Number.isFinite(site.lat) && Number.isFinite(site.lon) && Math.abs(site.lat) <= 85 && Math.abs(site.lon) <= 180)
        .map(site => ({ name: site.name as string, lat: site.lat as number, lon: site.lon as number }));
    } catch { return []; }
  };
  const preferences: Preferences = {
    units() { const value = read('preview-units'); return value === 'imperial' ? 'imperial' : value === 'metric' ? 'metric' : null; },
    opacityChoices() { return parseOpacityChoices(read('preview-layer-opacity')); },
    theme() { const value = read('preview-theme'); return parseMapTheme(value); },
    pointViewMode() { const value = read('preview-point-view'); return value === '3d' ? '3d' : value === '1d' ? '1d' : null; },
    wind() { return parseWindPreferences(read(WIND_STORAGE_KEY)); },
    recentSites: () => storedSites('preview-recent-sites'),
    favoriteSites: () => storedSites('preview-favorite-sites'),
    setUnits(units) { write('preview-units', units); },
    setOpacityChoices(choices) { write('preview-layer-opacity', JSON.stringify(choices)); },
    setTheme(theme) { write('preview-theme', theme); },
    setPointViewMode(mode) { write('preview-point-view', mode); },
    setRecentSites(sites) { write('preview-recent-sites', JSON.stringify(sites)); },
    setFavoriteSites(sites) { write('preview-favorite-sites', JSON.stringify(sites)); },
    setWind(state, fixedHeight) { write(WIND_STORAGE_KEY, serializeWindPreferences(state, fixedHeight)); }
  };
  const query = previewQuery(search, offline), storedWind = preferences.wind(), display = resolveDisplay(query, preferences);
  const model = initialModel(query.model, offline);
  const initialPointViewMode: PointViewMode = preferences.pointViewMode() ?? '3d';
  const initialFixedHeight = typeof display.windHeight === 'number' ? display.windHeight : storedWind?.fixedHeight ?? WIND_STOPS[0];
  const browserZone = browserTimeZone();
  const initial: PreviewInitialState = {
    intent: {
      model, reference: query.reference, customLayer: visibleCustomLayer(query.layer), ...display, peeking: false,
      windVisibleOverride: query.windVisible, windPaused: false, fixedWindHeight: initialFixedHeight,
      pointHorizon: initialPointViewMode === '3d' ? 'forecast' : 'day', pointViewMode: initialPointViewMode, requestedTime: query.validTime
    },
    forecast: {
      build: null, selectedFrame: null, pendingModel: null, resolving: false, expired: false, mapReady: false, mapFailed: false, layers: [],
      timeZone: browserZone, mapCenter: query.camera ? { lat: query.camera.center[1], lng: query.camera.center[0] } : null
    },
    overlay: emptyOverlay,
    wind: { status: 'unavailable', overview: false, displayed: false, supported: false },
    point: { open: false, location: '', horizonSelectable: false, horizonLabel: '24 hours', busy: false, status: '', wind: '' },
    location: { message: '', detail: '', busy: false },
    notices: { error: '', tileError: '', horizon: '', hint: '', freshness: 'Loading latest immutable build…', runAge: '', newRun: '', frameStatus: 'Loading forecast…', skyStatus: {}, overviewReady: 0, overviewTotal: 0, overviewFailed: 0, detailReady: 0, preparationLimited: false, scaleWidth: 1, scaleText: '' }
  };
  return { query, preferences, initial, browserZone };
}

export function safeStorage(): StorageLike | null {
  try { return window.localStorage; } catch { return null; }
}
