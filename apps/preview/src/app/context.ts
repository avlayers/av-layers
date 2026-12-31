import type { Field } from '../features/controls/field-overlays';
import { setNumberLanguage, type GeoPoint, type PinnedBuild } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import type { MapChannel } from '../channels/channel';
import { activeLayer } from '../features/forecast/forecast-model';
import type { createForecastSession } from '../features/forecast/forecast-session';
import type { createLocationController } from '../features/location/location-controller';
import type { MapCamera, maplibregl } from '../features/map/map-controller';
import { createHistoryController } from '../features/navigation/history-controller';
import type { GlideOpenOptions } from '../features/glide/glide-settings';
import type { GlideUrlState, PointChartView } from '../features/navigation/url-state';
import type { LiftSurface } from '../channels/lift-surface';
import type { SiteCatalog } from '../features/sites/site-catalog';
import type { SitesChannel } from '../features/sites/sites-layer';
import type { SkyComposite } from '../features/sky/sky-composite';
import type { Clock } from '../features/timeline/timeline-types';
import { createPreviewStore } from '../stores/app-store';
import type { PackWiring } from './pack-wiring';
import type { PointWiring } from './point-wiring';
import type { PresentationClock } from './presentation-clock';
import { createStartup } from './startup';
import { safeStorage } from '../features/navigation/stored-view';
import { createSavedPlaces } from '../features/sites/saved-places';
import { createServices, offlineFixture, type Services } from './services';
import { withoutSnowglobeSearch, withSnowglobeUrl } from './snowglobe-state';
import type { WindWiring } from './wind-wiring';
import type { RouteWiring } from '../features/route/route-types';
import type { FirstVisitArea } from './first-visit';

type None<T> = { readonly [K in keyof T]?: never };
type PendingSite = {
  /** A flying site, opened once a build for its view is in. */
  readonly site: GeoPoint;
  /** View mode, chart, span, ribbon and full-screen flag to restore when it opens. */
  readonly view: { readonly mode: 'card' | 'expanded' | 'windgram'; readonly chart?: PointChartView; readonly full?: boolean; readonly span?: '1d' | '3d'; readonly windOpen?: boolean } | null;
  /** A search or saved-launch pick: replace writes leave `site=` out so opening it pushes a Back entry. */
  readonly arriving: boolean;
};
/** Glide state, opened once the map and first build settle. */
type PendingGlide = { readonly glide: GlideUrlState };
/** What a model switch away set aside; it comes back only while it is still the value. */
type PendingAside = { readonly aside: PendingOpen | null };
/** What a link, history entry or search still has to open: one value, so one write sets or clears it all. */
type PendingOpen = (PendingSite & None<PendingGlide & PendingAside>) | (PendingGlide & None<PendingSite & PendingAside>) | (PendingAside & None<PendingSite & PendingGlide>);

/** The model whose point frames past its map make the 7-day outlook: another model's Clock link chip opens it. */
export const OUTLOOK_MODEL: ModelId = 'gfs';

/**
 * The temporary GFS view a regional model's Clock link opened: `from` and `requestedTime` are the model and hour the URL keeps
 * and the view returns to. `exit` (set once its Windgram shows) restores them when that Windgram closes; `cancel` ends
 * the view with no load.
 */
export interface OutlookView { readonly from: ModelId; readonly requestedTime: string | null; exit?: () => void; cancel(): void }

/** The parts created on `start`, once the map exists; null before start and after disposal. */
interface LiveParts {
  map: maplibregl.Map | null;
  camera: MapCamera | null;
  overlay: LiftSurface | null;
  clock: PresentationClock | null;
  sky: SkyComposite | null;
  sites: SiteCatalog | null;
  /** The launches drawn on the map, with their wind marks. */
  sitesLayer: SitesChannel | null;
  wind: WindWiring | null;
  point: PointWiring | null;
  timeline: Clock | null;
  locationController: ReturnType<typeof createLocationController> | null;
  route: RouteWiring | null;
  glide?: ReturnType<typeof import('./glide-wiring').createGlideWiring>;
  openGlide?: (at: GeoPoint & { readonly name?: string }, destination?: GeoPoint, options?: GlideOpenOptions) => Promise<void>;
  clearAside?: () => void;
  /** Starts the terrain fallback timer once the first forecast is requested, or reveals terrain at once when none can load. */
  armTerrain?: (now?: boolean) => void;
  packs: PackWiring | null;
  ridge?: ReturnType<typeof import('../features/ridge/ridge-install').installRidge>;
  ridgeReady?: Set<string> | null;
  ridgeTargets?: readonly string[];
  xc?: ReturnType<typeof import('../features/xc/xc-install').installXcDistance>;
  channels: MapChannel[];
}

/**
 * Shared state of one preview app. The wiring modules in this folder each take the context and
 * the shared `ops` table, and call each other only through `ops`, so none of them owns another.
 */
export function createPreviewContext(given?: Services, first: FirstVisitArea | null = null) {
  const storage = safeStorage();
  setNumberLanguage(navigator.language);
  const startup = createStartup(window.location.search, storage, undefined, { first, language: navigator.language });
  const savedPlaces = createSavedPlaces(storage);
  const store = createPreviewStore(startup.initial);
  const { view } = store;
  const history = createHistoryController({
    pathname: () => window.location.pathname,
    search: () => withoutSnowglobeSearch(window.location.search),
    state: () => window.history.state,
    // Safari throws after 100 history writes in 30 s; the URL then catches up on the next write.
    push: (url, data) => { try { window.history.pushState(data ?? null, '', withSnowglobeUrl(url)); } catch { /* rate-limited */ } },
    replace: (url, data) => { try { window.history.replaceState(data ?? null, '', withSnowglobeUrl(url)); } catch { /* rate-limited */ } },
    go: delta => window.history.go(delta)
  }, offlineFixture);
  const services = given ?? createServices();
  const live: LiveParts = {
    map: null, camera: null, overlay: null, clock: null, sky: null, sites: null, sitesLayer: null,
    wind: null, point: null, timeline: null, locationController: null, route: null, packs: null, channels: []
  };
  const state = {
    admissionEpoch: 0, rasterPending: false, windPending: false,
    /** The Clock has been told the map's centre. */
    clockCentred: false,
    urlReady: false, selectingOverlay: false, destroyed: false,
    /** What a link, history entry or search still has to open; null once it opened or something else took its place. */
    pending: (startup.query.glide ? { glide: startup.query.glide } : null) as PendingOpen | null,
    /** Shared link's requested timestamp (`t=`) for non-route links; used once to notify if the hour has passed. */
    pendingLinkedTime: !startup.query.route ? startup.query.validTime : null as string | null,
    /** The run pin came from a shared route link, so closing the route returns to the live run. */
    routeRun: Boolean(startup.query.route && startup.query.run),
    /** The Field shown before this one, for V. */
    previousField: null as Field | null,
    /** Sign of the last selection step on the frame axis; orders `frameIntent`. */
    scrubDirection: 1 as -1 | 1,
    /** Frames currently targeted by background warming; scopes the Clock readiness hairline. */
    targetFrames: [] as readonly string[],
    outlook: null as OutlookView | null
  };
  const lifecycle = new AbortController();
  const intent = () => view.intent.value;
  const forecast = () => view.forecast.value;
  const build = (): PinnedBuild | null => forecast().build;
  return {
    startup, savedPlaces, store, history, services, live, state, lifecycle,
    /** Set once by `createForecastWiring`, before anything can call it. */
    forecastSession: null as unknown as ReturnType<typeof createForecastSession>,
    intent, forecast, build,
    selectedFrame: () => forecast().selectedFrame,
    mapFailed: () => forecast().mapFailed,
    aborted: () => lifecycle.signal.aborted,
    layer: () => activeLayer(build(), intent().reference, intent().customLayer)
  };
}
export type PreviewContext = ReturnType<typeof createPreviewContext>;
