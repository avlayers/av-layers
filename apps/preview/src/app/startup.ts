import { browserTimeZone, type UnitPreferences, type UnitSystem } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { ModelId } from '@av/contracts/publication';
import type { PointViewMode, WindgramTheme } from '@av/windgram';
import { THEME_STORAGE_KEY, DEFAULT_THEME, parseMapTheme, type MapTheme } from '../themes/registry';
import { WG_THEME_STORAGE_KEY, DEFAULT_CHART_THEME, parseChartTheme } from '../themes/windgram';
import type { Site } from '../features/sites/site-catalog';
import { removeStored } from '../platform/storage';
import { RECENT_SITES, parseSites, withSite } from '@av/packs/places';
import { RECENT_SITES_KEY, WIPE_KEY } from '@av/versions';
import { createFixStore, type FixStore } from '../features/location/last-fix';
import { firstVisitCamera } from '../features/navigation/query-model';
import { previewQuery } from '../features/navigation/url-state';
import { bareOpen, clearStoredView, readStoredView, storeView, type StorageLike } from '../features/navigation/stored-view';
import {
  parseWindPreferences,
  serializeWindPreferences,
  WIND_STORAGE_KEY,
  type StoredWindPreferences,
  type WindControlState,
  type WindReference
} from '../features/wind/wind-model';
import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import { visibleCustomLayer } from '../features/forecast/forecast-model';
import { opacityKey, parseOpacityChoices, type OpacityChoices } from '../stores/layer-opacity';
import { emptyOverlay, type PreviewInitialState, type PreviewIntent } from '../stores/app-store';
import { initialModel, offlineFixture } from './services';
import type { FirstVisitArea } from './first-visit';
import { prefersReducedMotion } from '../platform/layout';
import { localeUnits, mergeUnitPreferences, readSavedUnitPreferences, writeUnitPreferences, type LinkedUnits } from '../platform/units';
import { firstVisitTime } from '../features/timeline/arrival-hour';
import { convergenceLayer, DEFAULT_OVERLAYS, FIELDS_STORAGE_KEY, moreIntent, overlayIntent, parseStoredFields, fieldOf, type MoreSet, type OverlaySet, type StoredFields } from '../features/controls/field-overlays';
import { RIDGE_BUILD } from '../features/ridge/ridge-release';
import { resolveXcSettings, type XcSettings } from '../features/xc/xc-settings';
import { satelliteActive } from '../features/map/basemap';


interface Preferences {
  /** The units the pilot picked; null until a pick. */
  units(): LinkedUnits | null;
  /** The units before a pick: the browser locale's. */
  defaultUnits(): UnitSystem;
  opacityChoices(): OpacityChoices;
  theme(): MapTheme | null;
  windgramTheme(): WindgramTheme | null;
  pointViewMode(): PointViewMode | null;
  wind(reference?: WindReference): StoredWindPreferences | null;
  /** Each Field's dock toggles, the Layers switches and the Field shown last (`av.fields.v1`). */
  fields(): StoredFields;
  /** Named launches opened, latest first; each a name and coordinates. */
  recentSites(): Site[];
  setUnits(units: UnitPreferences): void;
  setOpacityChoices(choices: OpacityChoices): void;
  setTheme(theme: MapTheme): void;
  setWindgramTheme(theme: WindgramTheme): void;
  setPointViewMode(mode: PointViewMode): void;
  setWind(state: WindControlState, fixedHeight: number, fixedMslHeight?: number, reference?: WindReference): void;
  setFields(fields: StoredFields): void;
  /** Stores the view a URL describes, which a bare open starts on (`stored-view.ts`). */
  setView(params: URLSearchParams, auto: ModelId | null): void;
  /** Removes the stored view and, in this tab, stores none while the map stays at the camera of `params`. */
  clearView(params: URLSearchParams): boolean;
  rememberSite(session: number, site: Site): void;
  clearRecentSites(session?: number): boolean;
}

type PreviewQuery = ReturnType<typeof previewQuery>;
type ResolvedDisplay = Pick<PreviewIntent, 'units' | 'opacityChoices' | 'theme' | 'windgramTheme' | 'liftVisible' | 'ridge' | 'ridgeHatches'
  | 'xcDistance' | keyof XcSettings | 'cloudsVisible'
  | 'rainVisible' | 'isobarsVisible' | 'convergenceLinesVisible' | 'ascentOnly' | 'terrainWave' | 'airspaceVisible' | 'sitesVisible' | 'satelliteVisible' | 'satelliteActive' | 'satelliteSeason' | 'windStyle' | 'windVisible' | 'windHeight'>;

/** The Field a view opens on: the link's, or on a visit without a view link, the one shown last, drawn as the Layers switches say. */
function startLayer(query: PreviewQuery, preferences: Pick<Preferences, 'fields'>): LayerId | null {
  if (query.layer) return query.layer;
  const { last, more } = preferences.fields();
  return query.camera !== null || !last || last === 'lift' || last === 'xc-distance' ? null : last === 'bl-convergence' ? convergenceLayer(more.terrainWave) : last;
}

/**
 * The overlays a view opens with: the link's flags, where a view link lacks one (links from before every
 * flag was written) that flag's old default; without a view link, the Field's remembered dock toggles and the Layers switches.
 * A link to Convergence says whether terrain and wave draw.
 */
function resolveOverlays(query: PreviewQuery, preferences: Pick<Preferences, 'wind' | 'fields'>, offline = false): OverlaySet & MoreSet {
  const field = fieldOf(startLayer(query, preferences)) ?? 'lift';
  const flags = [query.cloudsVisible, query.rainVisible, query.isobarsVisible, query.convergenceLinesVisible, query.ascentOnly, query.windVisible];
  // Links write every flag; one from before wrote only those off their defaults, so a missing flag means that default.
  const oldLink = query.camera !== null && flags.some(flag => flag === null);
  // Before `av.fields.v1` was first written, wind visibility was stored with the wind controls.
  const fields = preferences.fields(), fresh = fields.last === null && Object.keys(fields.sets).length === 0;
  const stored = fields.sets[field], legacyWind = fresh ? preferences.wind()?.visible : undefined;
  const base = oldLink ? { wind: legacyWind ?? true, clouds: true, rain: true, isobars: false, convergenceLines: false, ascentOnly: false }
    : { ...stored ?? { ...DEFAULT_OVERLAYS[field], ...(field === 'lift' && legacyWind !== undefined ? { wind: legacyWind } : {}) }, ...fields.more };
  const storedXc = !offline && (typeof navigator === 'undefined' || navigator.onLine !== false)
    && query.camera === null && !query.layer && query.liftVisible !== false && preferences.fields().last === 'xc-distance';
  const fieldShown = (query.liftVisible ?? true) && !(query.ridge && RIDGE_BUILD !== '') && !(query.xcDistance || storedXc);
  return {
    wind: query.windVisible ?? base.wind, clouds: fieldShown && field === 'cloud-cover-total' ? false : query.cloudsVisible ?? base.clouds, rain: query.rainVisible ?? base.rain,
    isobars: query.isobarsVisible ?? base.isobars, convergenceLines: query.convergenceLinesVisible ?? base.convergenceLines,
    ascentOnly: query.ascentOnly ?? base.ascentOnly,
    ridgeHatches: query.ridgeHatches ?? fields.more.ridgeHatches,
    // A link can only turn airspace or satellite on; old links lack the flags.
    airspace: query.airspaceVisible ?? fields.more.airspace,
    satellite: query.satelliteVisible ?? fields.more.satellite,
    launches: fields.more.launches,
    terrainWave: fieldOf(query.layer) === 'bl-convergence' ? query.layer !== 'bl-convergence' : fields.more.terrainWave
  };
}

/** Resolve startup display settings. History restore keeps the current Layers and Settings choices. */
export function resolveDisplay(
  query: PreviewQuery,
  preferences: Pick<Preferences, 'units' | 'defaultUnits' | 'opacityChoices' | 'theme' | 'windgramTheme' | 'wind' | 'fields'>,
  offline = false
): ResolvedDisplay {
  const storedWind = preferences.wind(query.reference), theme = query.theme ?? preferences.theme() ?? DEFAULT_THEME, opacityChoices = preferences.opacityChoices();
  const fields = preferences.fields();
  const overlays = resolveOverlays(query, preferences, offline);
  const netOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  const satActive = satelliteActive({ satelliteVisible: overlays.satellite }, netOnline);
  const restoredXc = !offline && netOnline && query.camera === null && !query.layer && query.liftVisible !== false && fields.last === 'xc-distance';
  const xcActive = (Boolean(query.xcDistance) || restoredXc) && !(query.ridge && RIDGE_BUILD !== '');
  return {
    // A pilot's saved unit preference takes precedence over shared URL units; explicit URL units apply when none is saved.
    units: mergeUnitPreferences(preferences.units(), query.units, preferences.defaultUnits()),
    // A linked opacity holds for the linked theme (a link leaves out the default one) and field; every other view
    // keeps the pilot's choice or its default.
    opacityChoices: query.opacity === null ? opacityChoices : { ...opacityChoices, [opacityKey(query.theme ?? DEFAULT_THEME, visibleCustomLayer(query.layer), Boolean(query.satelliteVisible), xcActive)]: query.opacity },
    theme,
    windgramTheme: preferences.windgramTheme() ?? DEFAULT_CHART_THEME,
    liftVisible: query.liftVisible ?? true,
    ridge: query.ridge && RIDGE_BUILD !== '',
    xcDistance: xcActive,
    ...resolveXcSettings(query, query.xcDistance ? { xcStart: fields.xcStart } : fields),
    ...overlayIntent(overlays), ...moreIntent(overlays),
    satelliteActive: satActive,
    satelliteSeason: query.satelliteSeason ?? fields.satSeason ?? 'base',
    windStyle: query.windStyle ?? storedWind?.style ?? 'trails',
    windVisible: overlays.wind,
    windHeight: query.windHeight ?? storedWind?.height ?? 'surface'
  };
}

interface StartupSnapshot {
  readonly firstVisit: boolean;
  readonly Example?: FirstVisitArea['Example'];
  readonly query: PreviewQuery;
  /** The camera the map opens on: the link's, on a bare open the stored view's, else a first visit's area. `query.camera` alone marks a view link. */
  readonly camera: PreviewQuery['camera'];
  readonly preferences: Preferences;
  readonly fixes: FixStore;
  readonly initial: PreviewInitialState;
  readonly browserZone: string;
}

export { localeUnits };

/** What startup reads from the browser beyond the URL and storage; tests pass their own. */
interface StartupEnv {
  /** Where a bare open without a stored view starts (`first-visit.tsx`). */
  readonly first?: FirstVisitArea | null;
  readonly now?: number;
  readonly reducedMotion?: boolean;
  /** The browser's language tag (`navigator.language`): a US one defaults to miles and feet; none to metric. */
  readonly language?: string;
  /** The browser's IANA zone. */
  readonly zone?: string;
}

/** A pending fix, map move or site lookup can finish before another tab's wipe event arrives. */
function visitStorage(storage: StorageLike | null): StorageLike | null {
  if (!storage) return null;
  let marker: string | null;
  try { marker = storage.getItem(WIPE_KEY); } catch { return null; }
  const current = () => storage.getItem(WIPE_KEY) === marker;
  return {
    getItem: key => storage.getItem(key),
    setItem(key, value) { if (current()) storage.setItem(key, value); },
    removeItem(key) { if (current()) storage.removeItem?.(key); }
  };
}

/** URL, stored preferences and defaults in their established precedence. */
export function createStartup(search: string, device: StorageLike | null, offline = offlineFixture, env: StartupEnv = {}): StartupSnapshot {
  const storage = visitStorage(device);
  const { first = null, now = Date.now(), reducedMotion = prefersReducedMotion(), language = '', zone = browserTimeZone() } = env;
  const read = (key: string): string | null => { try { return storage?.getItem(key) ?? null; } catch { return null; } };
  const write = (key: string, value: string): void => { try { storage?.setItem(key, value); } catch { /* ignore */ } };
  // One entry per point visit. A catalog response may arrive after Clear.
  let recorded: number | undefined;
  // The camera Clear location data left the map at: an hour or layer change there writes the same view back.
  let clearedAt: string | null = null;
  const cameraKey = (params: URLSearchParams) => ['lat', 'lon', 'z'].map(key => params.get(key)).join(' ');
  const preferences: Preferences = {
    units() { return readSavedUnitPreferences(storage); },
    defaultUnits: () => localeUnits(language, zone),
    opacityChoices() { return parseOpacityChoices(read('preview-layer-opacity')); },
    theme() { const value = read(THEME_STORAGE_KEY); return parseMapTheme(value); },
    windgramTheme() { return parseChartTheme(read(WG_THEME_STORAGE_KEY)); },
    pointViewMode() { const value = read('preview-point-view'); return value === '3d' ? '3d' : value === '1d' ? '1d' : null; },
    wind(reference) { return parseWindPreferences(read(WIND_STORAGE_KEY), reference); },
    fields() { return parseStoredFields(read(FIELDS_STORAGE_KEY)); },
    recentSites: () => parseSites(read(RECENT_SITES_KEY)),
    setUnits(units) { writeUnitPreferences(storage, units); },
    setOpacityChoices(choices) { write('preview-layer-opacity', JSON.stringify(choices)); },
    setTheme(theme) { write(THEME_STORAGE_KEY, theme); },
    setWindgramTheme(theme) { write(WG_THEME_STORAGE_KEY, theme); },
    setPointViewMode(mode) { write('preview-point-view', mode); },
    rememberSite(session, site) {
      if (recorded === session) return;
      recorded = session;
      write(RECENT_SITES_KEY, JSON.stringify(withSite(preferences.recentSites(), site).slice(0, RECENT_SITES)));
    },
    clearRecentSites(session) { recorded = session; return removeStored(storage, RECENT_SITES_KEY); },
    setWind(state, fixedHeight, fixedMslHeight, reference) { write(WIND_STORAGE_KEY, serializeWindPreferences(state, fixedHeight, fixedMslHeight, reference)); },
    setFields(fields) { write(FIELDS_STORAGE_KEY, JSON.stringify(fields)); },
    setView(params, auto) {
      if (cameraKey(params) === clearedAt) return;
      clearedAt = null;
      storeView(storage, params, auto);
    },
    clearView(params) { clearedAt = cameraKey(params); return clearStoredView(storage); }
  };
  const query = previewQuery(search, offline);
  const bare = bareOpen(new URLSearchParams(search), offline), stored = bare ? readStoredView(storage)?.camera ?? null : null;
  const firstVisit = bare && !stored && !offline, area = firstVisit ? first : null;
  const camera = query.camera ?? stored ?? (area && firstVisitCamera(area));
  const storedWind = preferences.wind(query.reference), display = resolveDisplay(query, preferences, offline);
  const model = initialModel(query.model, offline);
  const initialPointViewMode: PointViewMode = (query.site && !query.route && query.view && query.span) || (preferences.pointViewMode() ?? '3d');
  const initialFixedHeight = query.reference === 'agl' && typeof display.windHeight === 'number'
    ? display.windHeight
    : storedWind?.fixedHeight ?? WIND_HEIGHTS[0];
  const initialFixedMslHeight = query.reference === 'msl' && typeof display.windHeight === 'number'
    ? display.windHeight
    : storedWind?.fixedMslHeight;
  const browserZone = zone;
  const initial: PreviewInitialState = {
    intent: {
      model, reference: query.reference, customLayer: visibleCustomLayer(startLayer(query, preferences)), ...display, peeking: false,
      linkedUnits: query.units,
      windPaused: reducedMotion, fixedWindHeight: initialFixedHeight,
      ...(initialFixedMslHeight !== undefined ? { fixedMslWindHeight: initialFixedMslHeight } : {}),
      pointHorizon: initialPointViewMode === '3d' ? 'forecast' : 'day', pointViewMode: initialPointViewMode, requestedTime: query.validTime ?? (area && firstVisitTime(area.lat, area.lon, area.zone, now)), requestedRun: query.run
    },
    forecast: {
      build: null, selectedFrame: null, pendingModel: null, resolving: false, expired: false, mapReady: false, mapFailed: false, layers: [],
      timeZone: browserZone, mapCenter: camera ? { lat: camera.center[1], lng: camera.center[0] } : null
    },
    overlay: emptyOverlay,
    wind: { status: 'unavailable', overview: false, displayed: false, supported: false },
    point: query.site && !query.route
      ? { open: true, at: query.site, location: '', busy: true, status: '', wind: '' }
      : { open: false, location: '', busy: false, status: '', wind: '' },
    location: { message: '', detail: '', busy: false },
    notices: { error: '', horizon: '', hint: '', freshness: 'Loading latest run…', runAge: '', newRun: '', newRunState: 'offered', skyStatus: {}, cloudNote: '', scaleWidth: 1, scaleText: '', airspaceFar: false, basemapDown: false }
  };
  return { query, camera, preferences, fixes: createFixStore(storage), initial, browserZone, firstVisit, Example: area?.Example };
}
