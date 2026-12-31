import { MINUTE_MS } from '@av/contracts/time';
import '../point/point-widgets.css';
import '../../ui/key.css';
import './launch-page.css';
import {
  ForecastClient,
  AUTO_MODEL_ID,
  formatAltitude,
  formatClimbRate,
  formatRunAge,
  lateRun,
  siteDay,
  zoneDateKey,
  watchBuildExpiry,
  pointCardValues,
  PointSeriesController,
  rankCatalogModels,
  runCycle,
  selectAutoFrame,
  setNumberLanguage,
  type AutoForecastSelection,
  type DisplayUnits,
  type GeoPoint,
  type PinnedBuild,
  type PointCardValues,
  type PointSeries,
  type UnitPreferences,
} from '@av/client';
import { resolveSiteTimeZone, shortTimeZoneNameAt } from '@av/client/timezone';
import { locateSampleCell, withinGeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { solarPosition } from '@av/solar';
import { formatShortDayLabel, type PointViewMode, type WindgramTheme } from '@av/windgram';
import { cardAirspace, frameLimitHour, type ChartAirspace } from '@av/windgram/airspace';
import { mountLaunchDeck, type LaunchDeckController } from '@av/windgram/launch-deck';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AltitudeReference } from '../../layers/registry';
import type { MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import { TermTip } from '../../ui/term-tip';
import { expiryMs, modelDisplayName, type ForecastBuildCandidate } from '../forecast/forecast-controller';
import { useForecastController } from '../forecast/use-forecast-controller';
import { ParentCheck } from '../point/parent-check';
import { airspaceAt, UNKNOWN_AIRSPACE } from '../airspace/airspace-query';
import { resetAirspacePresence } from '../airspace/airspace-tiles';
import { constrainedNetwork } from '../../platform/connection';
import { whenIdle } from '../../platform/idle';
import { online } from '../../platform/network';
import { readStored } from '../../platform/storage';
import { FIELDS_STORAGE_KEY, storedAirspace } from '../controls/field-overlays';
import { bandSwatches, starFigure, starSwatch } from '../../layers/bands';
import { createModelComparison, type ModelComparison } from '../point/model-compare';
import { useSelectedStrip } from '../point/use-selected-strip';
import { daySummaries, pointHoursFor } from '../point/day-strip';
import { crestWind, windGround } from '../point/point-crest';
import type { PointHour } from '../point/point-session';
import { pointSky, WeatherIcon } from '../point/point-weather';
import { AirspaceBox, assessedHourPresentation, cardHour, cardWeekday, DayStrip, EdgeBadge, gustWindowLabel, hazardCue, Ceiling, ShearBadge, TierPill, Verdict, WindRose } from '../point/point-widgets';
import { climbSwatch } from '../point/tier-colours';
import { deviceWithdrawals, hasPacks, packsSupported } from '../packs/pack-flag';
import { defaultName, UNSAVED_PLACES, type SavedPlace } from '../sites/saved-places';
import { hasSiteTile } from '@av/client/site-inventory';
import { siteTileAt as tileKey } from '@av/client/sites';
import { groundAlong } from '../route/route-ground';
import { type Site } from '../sites/site-catalog';
import { formatAway, nearestSites } from '../sites/site-search';
import { catalogSlugIndex } from '../sites/site-slug';
import type { LaunchCatalog } from '../sites/launch-catalog';
import { firstVisitTime } from '../timeline/arrival-hour';
import { DisplaySettingsPopover } from './display-settings';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch, syncBrowserPath, type LaunchRoute } from './launch-route';

export interface LaunchPageProps {
  readonly route: LaunchRoute;
  readonly apiBaseUrl: string;
  readonly fetchImpl?: typeof fetch;
  readonly catalog: LaunchCatalog;
  /** The first named link's lookup, started beside this page's import. */
  readonly lookup?: ReturnType<LaunchCatalog['resolveSlug']> | null;
  readonly sessionOnly?: boolean;
  readonly savedList: readonly SavedPlace[];
  readonly saved: (point: GeoPoint) => boolean;
  readonly onToggleSaved: (place: SavedPlace) => void;
  readonly theme: MapTheme;
  readonly wgTheme: WindgramTheme;
  readonly units: DisplayUnits;
  readonly onThemeChange: (theme: MapTheme) => void;
  readonly onWgThemeChange: (theme: WindgramTheme) => void;
  readonly onUnitsChange: (units: UnitPreferences) => void;
  readonly onDirectoryChange?: (directory: string, page: string | null) => void;
  readonly onNavigate: (url: string) => void;
  readonly now?: () => number;
}

const USABLE_PROBE_STATUSES = new Set(['valid', 'no-usable-lift', 'not-evaluated', 'hazard']);
const SITE_TILE_WAIT_MS = 8_000;

/** Merge a saved/earlier launch record under a newer online record without losing directions or leaking `own`. */
function mergeSaved(saved: Site | null, online: Site): Site {
  if (!saved) return online;
  const { own: _, wind, windEstimated, ...rest } = saved;
  return { ...rest, ...(online.wind === undefined && wind !== undefined ? { wind, ...(windEstimated ? { windEstimated } : {}) } : {}), ...online };
}

function patchReadySite(current: SiteLookup, next: Site): SiteLookup {
  return current.kind === 'ready' ? { kind: 'ready', site: mergeSaved(current.site, next) } : current;
}

/** Fallback for Auto on LaunchPage when `resolveAutoBuild` finds no map-horizon model covering `validTimeMs`. */
async function resolvePointHorizonBuild(
  api: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'>,
  { lat, lon, validTimeMs, now, signal }: { readonly lat: number; readonly lon: number; readonly validTimeMs: number; readonly now: () => number; readonly signal: AbortSignal }
): Promise<AutoForecastSelection | null> {
  let models: CatalogModelEntry[];
  try { models = await api.catalog({ signal }); } catch { signal.throwIfAborted(); models = MODEL_OPTIONS.map(({ modelId }) => ({ model: modelId, available: true })); }
  signal.throwIfAborted();
  let bestLate: { s: AutoForecastSelection; dx: number } | null = null;
  let fallback: { s: AutoForecastSelection; late: boolean; dx: number } | null = null;
  for (const { model: { model, freshness }, spacing: dx } of rankCatalogModels({ models, lat, lon, validTimeMs, nowMs: now(), clampTime: true })) {
    if (freshness?.earliestValidTime && validTimeMs < Date.parse(freshness.earliestValidTime)) continue;
    signal.throwIfAborted();
    try {
      const build = await api.latest(model, { signal });
      signal.throwIfAborted();
      const t = now(), exp = expiryMs(build);
      if (exp <= t || !withinGeographicBounds(lat, lon, build.manifest.descriptors.bounds)) continue;
      const frame = selectAutoFrame(build.manifest.frames, validTimeMs);
      const native = frame && build.manifest.surfaces.find(s => s.kind === 'native');
      if (!frame || !native || locateSampleCell(native.grid, lat, lon) === null) continue;
      const late = lateRun(model, build.manifest.cycle, t);
      const layer = native.layers.includes('star-rating') ? 'star-rating' : native.layers[0];
      if (layer) {
        let status: string | undefined;
        try { status = (await api.sample(build, { lat, lon, layers: [layer], frames: [frame.id], signal })).frames[0]?.layers[layer]?.status; }
        catch {
          signal.throwIfAborted();
          if (exp > now() && (!fallback || Number(late) < Number(fallback.late) || (late === fallback.late && dx < fallback.dx))) fallback = { s: { build, frame }, late, dx };
          continue;
        }
        signal.throwIfAborted();
        if (exp <= now() || !status || !USABLE_PROBE_STATUSES.has(status)) continue;
      }
      const s: AutoForecastSelection = { build, frame };
      if (!late) return s;
      if (!bestLate || dx < bestLate.dx) bestLate = { s, dx };
    } catch { signal.throwIfAborted(); }
  }
  signal.throwIfAborted();
  return bestLate?.s ?? fallback?.s ?? null;
}

function hasMapFrame(build: PinnedBuild | null, frameId: string | null) {
  return !!build && !!frameId && renderedFrames(build.manifest).some(frame => frame.id === frameId);
}

/** Both surfaces can return data at the other's mask edge. */
function outsideDomain(series: PointSeries) {
  return series.frames.length > 0 && series.frames.every(frame => {
    const layers = Object.values(frame.layers);
    return (layers.length > 0 || !!frame.profile) && (!frame.profile || frame.profile.status === 'outside-domain')
      && layers.every(layer => layer.status === 'outside-domain');
  });
}

function shouldHandleNav(event: MouseEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
}

function saveScroll(main: HTMLElement): void {
  if (!main.isConnected || main.scrollTop === window.history.state?.launchScroll) return;
  try { window.history.replaceState({ ...window.history.state, launchScroll: main.scrollTop }, ''); } catch { /* history rate limit */ }
}

/** Keep restoring a clamped position as chart rows load, until the user scrolls. */
function trackScroll(main: HTMLElement) {
  const top = window.history.state?.launchScroll;
  let observer: ResizeObserver | undefined, timer: ReturnType<typeof setTimeout> | undefined, applied = 0;
  if (typeof top === 'number' && top > 0 && !main.scrollTop) {
    const restore = () => {
      if (main.scrollTop !== applied) return observer?.disconnect();
      main.scrollTop = top;
      applied = main.scrollTop;
      if (applied >= top - 1) observer?.disconnect();
    };
    observer = new ResizeObserver(restore);
    for (const child of main.children) observer.observe(child);
    restore();
  }
  const scrolled = () => {
    clearTimeout(timer);
    timer = setTimeout(() => saveScroll(main), 180);
  };
  main.addEventListener('scroll', scrolled);
  return () => {
    main.removeEventListener('scroll', scrolled);
    clearTimeout(timer);
    observer?.disconnect();
  };
}

function onResume(check: () => void) {
  const events = new AbortController(), options = { signal: events.signal };
  const run = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) check(); };
  window.addEventListener('pageshow', run, options);
  document.addEventListener('visibilitychange', run, options);
  window.addEventListener('online', run, options);
  return () => events.abort();
}

interface SeriesSnapshot {
  readonly buildId: string;
  readonly series: PointSeries;
  readonly totalFrames: number | undefined;
  readonly loading: boolean;
}

interface PreviousHour {
  readonly point: GeoPoint;
  readonly buildId: string;
  readonly cycle: string;
  readonly expiresAt: number;
  readonly validMs: number;
  readonly values: PointCardValues;
  readonly replacement: PinnedBuild;
}

function summaryWind(values: PointCardValues | null, units: DisplayUnits) {
  const speed = values?.windMps != null ? displayedWindSpeed(values.windMps, units) : null;
  const gust = values?.gustMps != null ? displayedGustSpeed(values.gustMps, units) : null;
  const direction = values?.windFromDeg != null ? compassPoint(values.windFromDeg) : null;
  return {
    readout: speed === null && gust === null ? '–' : `${direction ? `${direction} ` : ''}${speed ?? '–'}${gust !== null ? ` G${gust}` : ''} ${windSpeedUnitLabel(units)}`,
    window: gust !== null ? gustWindowLabel(values?.gustWindowH) : null
  };
}

function WindHours({ build, series, frameId, site, sectorsUnknown, units, timeZone }: {
  build: PinnedBuild; series: PointSeries; frameId: string; site: Site; sectorsUnknown?: boolean; units: DisplayUnits; timeZone: string;
}) {
  const frames = build.manifest.frames;
  const start = frames.findIndex(f => f.id === frameId);
  if (start < 0) return null;
  const ground = windGround(series, build, site.altitude);
  const day = zoneDateKey(Date.parse(frames[start]!.validTime), timeZone);
  return (
    <table class="launch-wind-hours" id="point-wind-ribbon" aria-label="Day wind">
      <thead><tr><th>{formatShortDayLabel(day)}</th><th>10 m wind</th><th>Peak net</th><th class="sr-only">Warnings</th></tr></thead>
      <tbody>
        {frames.slice(start, start + 3).map(frame => {
          const ms = Date.parse(frame.validTime);
          if (zoneDateKey(ms, timeZone) !== day) return null;
          const sample = series.frames.find(f => f.id === frame.id);
          const values = sample ? pointCardValues(sample, build, { aloft: crestWind(sample, ground) }) : null;
          const wind = summaryWind(values, units);
          const hour = assessedHourPresentation({
            values,
            units,
            sectors: site.wind,
            sectorsEstimated: site.windEstimated,
            sectorsUnknown,
            visibility: sample?.layers.visibility
          });
          return <tr key={frame.id}>
            <th scope="row">{cardHour(ms, timeZone)} <small>{shortTimeZoneNameAt(ms, timeZone)}</small></th>
            <td>{wind.readout} <small>{wind.window}</small></td>
            <td>{formatClimbRate(values?.climbMps ?? null, units)}{values?.sheared && <Glyph id="shear" width={13} height={13} aria-hidden="false" role="img" aria-label="Sheared lift" />}</td>
            <td>
              <Verdict stars={hour.stars} visibility={hour.visibility} rough={hour.rough} inlineEdge />
              {hour.lee ? 'LEE' : hour.off ? <span role="img" aria-label="Wind off">!</span> : sectorsUnknown && !site.wind ? <span role="img" aria-label="Launch directions unknown">?</span> : null}
              {!hour.stars ? <span role="img" aria-label="Incomplete checks">?</span> : null}
            </td>
          </tr>;
        })}
      </tbody>
    </table>
  );
}

type SiteLookup =
  | { readonly kind: 'loading'; readonly site?: never }
  | { readonly kind: 'missing'; readonly site?: never }
  | { readonly kind: 'error'; readonly site?: never }
  | { readonly kind: 'ready'; readonly site: Site };

const loadingSite: SiteLookup = { kind: 'loading' };

export function LaunchPage({
  route,
  apiBaseUrl,
  fetchImpl,
  catalog,
  lookup,
  savedList,
  sessionOnly,
  saved,
  onToggleSaved,
  theme,
  wgTheme,
  units,
  onThemeChange,
  onWgThemeChange,
  onUnitsChange,
  onDirectoryChange,
  onNavigate: navigate,
  now = Date.now
}: LaunchPageProps) {
  const api = useMemo(() => new ForecastClient({ baseUrl: apiBaseUrl, now, fetchImpl }), [apiBaseUrl, now, fetchImpl]);
  const seriesApi = useMemo(() => ({ pointSeries: (b: PinnedBuild, pt: GeoPoint) => api.pointSeries(b, pt, { visibility: true }) }), [api]);
  const loadHeld = useCallback(() => import('../packs/launch-offline').then(m => m.fromPack(apiBaseUrl)), [apiBaseUrl]);
  const [{ kind: siteState, site }, setSiteLookup] = useState<SiteLookup>(loadingSite);
  const [directionsUnknown, setDirectionsUnknown] = useState(false);
  const [siteAttempt, setSiteAttempt] = useState({ lookup });
  const retrySite = useCallback(() => setSiteAttempt({ lookup: null }), []);
  const [Download, setDownload] = useState<typeof import('../packs/launch-offline').LaunchDownload | null>(null);
  const [starred, setStarred] = useState(false);
  const [worldLoaded, setWorldLoaded] = useState(catalog.worldLoaded);
  const [reference, setReference] = useState<AltitudeReference>(route.reference);
  const [span, setSpan] = useState<PointViewMode>(route.span ?? '3d');
  const [previous, setPrevious] = useState<PreviousHour | null>(null);
  const [seriesState, setSeriesState] = useState<SeriesSnapshot | null>(null);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [visibleDays, setVisibleDays] = useState<readonly string[] | null>(null);
  const [airspace, setAirspace] = useState<readonly ChartAirspace[]>([]);
  const [hasSounding, setHasSounding] = useState(true);
  const [copyState, setCopyState] = useState<'copied' | { manual: string } | null>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const manualLink = useRef<HTMLInputElement>(null);
  const copyVersion = useRef<symbol | null>(null);
  const [parentClearKey, setParentClearKey] = useState('');
  const [windOpen, setWindOpen] = useState(false);

  const content = useRef<HTMLElement>(null);
  function onNavigate(url: string) {
    if (content.current) saveScroll(content.current);
    navigate(url);
  }
  const windgramHost = useRef<HTMLDivElement>(null);
  const windgramKeyHost = useRef<HTMLDivElement>(null);
  const meteogramHost = useRef<HTMLDivElement>(null);
  const meteogramKeyHost = useRef<HTMLDivElement>(null);
  const soundingHost = useRef<HTMLDivElement>(null);
  const soundingHourHost = useRef<HTMLSpanElement>(null);
  const soundingKeyHost = useRef<HTMLDivElement>(null);
  const modelsHost = useRef<HTMLDivElement>(null);

  const deckRef = useRef<LaunchDeckController | null>(null);
  const compareRef = useRef<ModelComparison | null>(null);
  const [modelsNear, setModelsNear] = useState(typeof IntersectionObserver !== 'function');
  const seriesCtrlRef = useRef<PointSeriesController | null>(null);
  const loadGenRef = useRef(0);
  const fullHorizonLoaded = useRef(false);
  const copyTimerRef = useRef<number | null>(null);

  const siteLat = site?.lat ?? null;
  const siteLon = site?.lon ?? null;
  const point: GeoPoint | null = siteLat !== null && siteLon !== null ? { lat: siteLat, lon: siteLon } : null;
  const timeZone = useMemo(
    () => (siteLat !== null && siteLon !== null ? resolveSiteTimeZone(siteLat, siteLon).timeZone : 'UTC'),
    [siteLat, siteLon]
  );

  // Single mutable snapshot of latest render values for async callbacks
  const live = useRef({
    point, timeZone, span, units,
    build: null as PinnedBuild | null,
    frameId: null as string | null,
    expired: false,
    requestedTime: route.validTime as string | null,
    seriesState
  });
  Object.assign(live.current, { point, timeZone, span, units, seriesState });

  const setSeriesBusy = (buildId: string, loading: boolean) => setSeriesState(p => (p?.buildId === buildId ? { ...p, loading } : p));
  const setSeriesSnap = (buildId: string, next: PointSeries, totalFrames: number | undefined, loading: boolean) => {
    const snap: SeriesSnapshot = { buildId, series: next, totalFrames, loading };
    live.current.seriesState = snap;
    setSeriesState(snap);
  };

  // 3. Stream full horizon for the active committed controller
  const loadFullHorizon = useMemo(() => (expectedGen = loadGenRef.current) => {
    const { build: b, seriesState: s, point: pt, expired: isExp, frameId: fid } = live.current;
    if (!b || !s || s.buildId !== b.manifest.buildId || !pt || isExp || fullHorizonLoaded.current || loadGenRef.current !== expectedGen) return;
    let ctrl = seriesCtrlRef.current;
    if (!ctrl?.current || ctrl.current.build.manifest.buildId !== b.manifest.buildId) {
      ctrl?.dispose();
      ctrl = seriesCtrlRef.current = new PointSeriesController(seriesApi);
      ctrl.open(b, pt);
    }
    const activeCtrl = ctrl, buildId = b.manifest.buildId;
    const ok = () => loadGenRef.current === expectedGen && seriesCtrlRef.current === activeCtrl;
    fullHorizonLoaded.current = true;
    void activeCtrl.load('forecast', fid ?? activeCtrl.frameId, {
      onLoading: () => { if (ok()) setSeriesBusy(buildId, true); },
      onProgress: (next, total, loading) => { if (ok()) setSeriesSnap(buildId, next, total, loading); },
      onError: msg => { if (ok()) { setSeriesError(msg); setSeriesBusy(buildId, false); } }
    });
  }, [seriesApi]);

  const disposeSeries = useCallback((clear = false) => {
    loadGenRef.current += 1;
    seriesCtrlRef.current?.dispose();
    seriesCtrlRef.current = null;
    fullHorizonLoaded.current = false;
    if (clear) { setSeriesState(null); setSeriesError(null); }
  }, []);

  const prepareBuild = (candidate: ForecastBuildCandidate, signal: AbortSignal): Promise<'ok' | 'outside' | { readonly error: string | null }> => {
    const pt = live.current.point, buildId = candidate.build.manifest.buildId;
    if (!pt || !candidate.frameId) return Promise.resolve({ error: null });
    const horizon = hasMapFrame(candidate.build, candidate.frameId) ? 'day' : 'forecast';
    const ctrl = new PointSeriesController(seriesApi);
    ctrl.open(candidate.build, pt);
    return new Promise(resolve => {
      let settled = false, gen = -1, uncovered = false;
      const done = (res: 'ok' | 'outside' | { readonly error: string | null }) => { if (!settled) { settled = true; resolve(res); } };
      const ok = () => (gen < 0 ? !signal.aborted : loadGenRef.current === gen && seriesCtrlRef.current === ctrl);
      const onAbort = () => { if (gen < 0) ctrl.dispose(); done({ error: null }); };
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
      void ctrl.load(horizon, candidate.frameId, {
        onLoading: () => { if (ok() && gen >= 0) setSeriesBusy(buildId, true); },
        onProgress: (next, total, loading) => {
          if (!ok()) return;
          if (gen < 0 && outsideDomain(next)) { uncovered = !loading; return; }
          const first = gen < 0;
          if (first) {
            gen = ++loadGenRef.current;
            seriesCtrlRef.current?.dispose();
            seriesCtrlRef.current = ctrl;
            fullHorizonLoaded.current = horizon === 'forecast';
            setSeriesError(null);
            Object.assign(live.current, { build: candidate.build, frameId: candidate.frameId, expired: false });
          }
          setSeriesSnap(buildId, next, total, loading);
          if (first) done('ok');
          if (!loading && live.current.span === '3d') loadFullHorizon(gen);
        },
        onError: msg => {
          if (!ok()) return;
          if (gen < 0) { ctrl.dispose(); done({ error: msg }); }
          else { if (horizon === 'forecast') fullHorizonLoaded.current = false; setSeriesError(msg); setSeriesBusy(buildId, false); }
        }
      }).then(() => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) { if (!signal.aborted && gen < 0) ctrl.dispose(); done(!signal.aborted && gen < 0 && uncovered ? 'outside' : { error: null }); }
      });
    });
  };

  const { controller, state: forecastState } = useForecastController({
    api,
    now,
    enabled: !!site,
    initial: { model: route.model ?? AUTO_MODEL_ID, run: route.run, requestedTime: route.validTime },
    point: () => live.current.point,
    defaultTime: nowMs => (live.current.point ? firstVisitTime(live.current.point.lat, live.current.point.lon, live.current.timeZone, nowMs) : null),
    fallbackAuto: resolvePointHorizonBuild,
    readWithdrawals: () => deviceWithdrawals(() => import('../packs/launch-offline').then(m => m.readWithdrawals())),
    prepareBuild
  });

  const { catalogModels, withdrawn, discover } = controller;
  const withBuild = forecastState.kind === 'ready' || forecastState.kind === 'expired' ? forecastState : null;
  const build = withBuild?.build ?? null;
  const frameId = withBuild?.frameId ?? null;
  const requestedTime = forecastState.requestedTime;
  const timeRequested = forecastState.timeRequested;
  const offer = forecastState.kind === 'ready' && forecastState.offer !== requestedTime ? forecastState.offer : undefined;
  const expired = forecastState.kind === 'expired';
  const revoked = expired && forecastState.reason === 'withdrawn';
  const refreshing = expired && forecastState.refreshing;
  const unavailable = revoked ? 'Forecast withdrawn' : 'Forecast expired';
  const update = forecastState.kind === 'ready' ? forecastState.newRun : null;
  const runFallbackNotice = forecastState.kind === 'ready' ? forecastState.runFallbackNotice : null;
  const copyBlock = expired ? unavailable : update ? 'Run superseded' : '';
  const pending = withBuild?.pending ?? null;
  const switchError = withBuild?.switchError ?? null;
  const isSwitching = forecastState.kind === 'ready' && pending !== null;
  const displayedModel = pending ? pending.model : forecastState.model;
  const committedModel = forecastState.model;
  const committedRun = forecastState.run;
  const activeId = build?.manifest.buildId ?? pending?.replacing ?? (forecastState.kind === 'loading' || forecastState.kind === 'error' ? forecastState.replacing : undefined) ?? forecastState.run;
  const isSwitchError = switchError !== null && (switchError.replacing === activeId || switchError.model !== committedModel || switchError.run !== committedRun);

  const activeSeries = build && seriesState?.buildId === build.manifest.buildId ? seriesState : null;
  const series = offer ? null : activeSeries?.series ?? null;
  const totalFrames = activeSeries?.totalFrames;
  const seriesLoading = activeSeries?.loading ?? false;

  Object.assign(live.current, { build, frameId, expired, requestedTime });
  const spotLat = route.spot?.lat ?? null;
  const spotLon = route.spot?.lon ?? null;
  const routeSyncedRef = useRef({
    slug: route.slug, spotLat, spotLon,
    model: route.model ?? AUTO_MODEL_ID, run: route.run, validTime: route.validTime
  });

  const interactiveBuild = useRef(build);
  interactiveBuild.current = expired || isSwitching || !series ? null : build;
  const selectFrame = useMemo(() => (id: string) => {
    if (build && build === interactiveBuild.current) controller.selectFrame(id);
  }, [build, controller]);

  const selectModel = useMemo(() => (model: ModelId, replacing?: string) => {
    const s = live.current.seriesState;
    if (s?.loading) {
      disposeSeries();
      setSeriesBusy(s.buildId, false);
    }
    setSeriesError(null);
    return controller.load({ model, run: null, replacing });
  }, [controller, disposeSeries]);

  const retryForecast = () => {
    if (seriesError !== null) {
      setSeriesError(null);
      fullHorizonLoaded.current = false;
      loadFullHorizon();
    } else if (!expired && build && switchError?.replacing === build.manifest.buildId) {
      void updateRun(build);
    } else {
      void controller.retry();
    }
  };

  useEffect(() => {
    setNumberLanguage(navigator.language);
  }, []);

  useEffect(() => () => {
    seriesCtrlRef.current?.dispose();
    seriesCtrlRef.current = null;
  }, []);

  const resetForecast = useCallback(() => {
    disposeSeries(true);
    setVisibleDays(null);
    setHasSounding(true);
  }, [disposeSeries]);

  // One UTC per view, including Back/Forward on the same launch and run.
  useLayoutEffect(() => {
    const nextModel = route.model ?? AUTO_MODEL_ID;
    const prev = routeSyncedRef.current;
    const siteChanged = prev.slug !== route.slug || prev.spotLat !== spotLat || prev.spotLon !== spotLon;
    const timeChanged = prev.validTime !== route.validTime;
    const modelOrRunChanged = prev.model !== nextModel || prev.run !== route.run;
    routeSyncedRef.current = { slug: route.slug, spotLat, spotLon, model: nextModel, run: route.run, validTime: route.validTime };
    setReference(route.reference);
    setSpan(route.span ?? '3d');
    if (siteChanged) return;
    if (timeChanged) {
      resetForecast();
      controller.reset({ model: nextModel, run: route.run, requestedTime: route.validTime });
    }
    if ((timeChanged || modelOrRunChanged) && live.current.point) {
      setSeriesError(null);
      void controller.load({ model: nextModel, run: route.run, requestedTime: route.validTime, reset: timeChanged });
    }
  }, [controller, resetForecast, route.model, route.reference, route.run, route.slug, route.span, route.validTime, spotLat, spotLon]);

  // Global keyboard shortcuts (`←`/`→` step hour, `1`/`3` switch span)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); if (interactiveBuild.current) deckRef.current?.stepHour(-1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); if (interactiveBuild.current) deckRef.current?.stepHour(1); }
      else if (event.key === '1') setSpan('1d');
      else if (event.key === '3') setSpan('3d');
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // 1. Resolve launch from slug or @lat,lon
  useEffect(() => {
    let active = true;
    let tileTimer: ReturnType<typeof setTimeout> | undefined;
    resetForecast();
    controller.reset({ model: routeSyncedRef.current.model, run: routeSyncedRef.current.run, requestedTime: routeSyncedRef.current.validTime });
    setSiteLookup(loadingSite);
    setDirectionsUnknown(false);
    setWindOpen(false);
    setAirspace([]);

    const resolve = async () => {
      let fallback: Site | null = null;
      if (route.slug && hasPacks() && packsSupported()) {
        fallback = await import('../packs/launch-offline').then(module => module.savedLaunch(route.slug!)).catch(() => null);
        if (!active) return;
        if (fallback) {
          setSiteLookup({ kind: 'ready', site: fallback });
          if (!navigator.onLine) return;
        }
      }
      const spot = spotLat !== null && spotLon !== null ? { lat: spotLat, lon: spotLon } : null;
      let found: Site;
      let needsTile = false;
      if (spot) {
        const key = tileKey(spot.lat, spot.lon);
        await Promise.race([
          catalog.loadTile(key),
          new Promise<void>(done => { tileTimer = setTimeout(done, SITE_TILE_WAIT_MS); })
        ]);
        clearTimeout(tileTimer);
        if (!active) return;
        const resolved = catalog.at(spot);
        found = resolved ? mergeSaved(fallback, resolved) : fallback ?? { ...spot, name: defaultName(spot), own: true };
        needsTile = !fallback && hasSiteTile(key) && !catalog.hasLoadedTile(key);
      } else {
        const launch = await (siteAttempt.lookup ?? catalog.resolveSlug(route.slug ?? ''));
        if (!active) return;
        if (!launch) {
          if (!fallback) setSiteLookup({ kind: launch === null ? 'missing' : 'error' });
          return;
        }
        const key = tileKey(launch.lat, launch.lon);
        const loaded = catalog.hasLoadedTile(key);
        const resolved = loaded ? catalog.launchAt(launch) ?? launch : launch;
        found = mergeSaved(fallback, resolved);
        needsTile = !fallback && hasSiteTile(key) && !catalog.hasDirections(launch) && !loaded;
      }
      setSiteLookup({ kind: 'ready', site: found });
      setDirectionsUnknown(needsTile);
      if (catalog.worldLoaded) setWorldLoaded(true);
    };
    resolve();
    return () => { active = false; clearTimeout(tileTimer); };
  }, [catalog, controller, resetForecast, route.slug, siteAttempt, spotLat, spotLon]);

  // Load missing tile directions (legacy shards, directory navigation, or failed/stalled tiles) and retry on resume.
  useEffect(() => {
    if (!directionsUnknown || siteLat === null || siteLon === null) return;
    let active = true;
    const key = tileKey(siteLat, siteLon);
    const at = { lat: siteLat, lon: siteLon };
    const read = async (force: boolean) => {
      await catalog.loadTile(key, force);
      if (!active || !catalog.hasLoadedTile(key)) return;
      const tiled = route.spot ? catalog.at(at) : catalog.launchAt(at);
      if (tiled) setSiteLookup(current => patchReadySite(current, tiled));
      setDirectionsUnknown(false);
    };
    void read(false);
    const stop = onResume(() => { void read(true); });
    return () => { active = false; stop(); };
  }, [catalog, directionsUnknown, route.spot, siteLat, siteLon]);

  // A coordinate matching a catalog tile needs the world index for its launch altitude.
  const needsAltitude = route.spot && site && !site.own && site.altitude === undefined;
  const discovering = forecastState.kind === 'loading' && !needsAltitude;
  const connected = online.value;
  useEffect(() => {
    if (siteState !== 'ready' || worldLoaded || (!catalog.worldLoaded && !connected)) return;
    let active = true;
    const run = () => {
      void catalog.loadWorld().then(() => {
        if (!active || !catalog.worldLoaded) return;
        setWorldLoaded(true);
        const enriched = route.spot && catalog.at(route.spot);
        if (enriched) setSiteLookup(current => patchReadySite(current, enriched));
      });
    };
    const timer = discovering ? setTimeout(run, 10_000) : undefined;
    if (!discovering) run();
    return () => { active = false; clearTimeout(timer); };
  }, [catalog, connected, discovering, route.spot, siteState, worldLoaded]);

  useEffect(() => {
    if (siteState !== 'error') return;
    window.addEventListener('online', retrySite);
    return () => window.removeEventListener('online', retrySite);
  }, [retrySite, siteState]);

  // Update document title
  useEffect(() => {
    document.title = `${site?.english || site?.name || 'Launches'} · AV Layers`;
  }, [site]);

  // Airspace follows the map's Layers switch, as on the point card. Retry missing airspace on resume. Ignore a late
  // response after the launch changes.
  useEffect(() => {
    if (siteLat === null || siteLon === null || !storedAirspace(readStored(FIELDS_STORAGE_KEY))) return;
    let active = true, missing = false;
    const read = async () => {
      missing = false;
      const zones = await airspaceAt(siteLat, siteLon).catch(() => [UNKNOWN_AIRSPACE]);
      if (!active) return;
      missing = zones.some(zone => zone.unknown);
      setAirspace(zones);
    };
    void read();
    const stop = onResume(() => {
      if (missing) {
        resetAirspacePresence();
        void read();
      }
    });
    return () => { active = false; stop(); };
  }, [siteLat, siteLon]);

  // 4. Load forecast when resolved coordinates change (including in-place coordinate enrichment)
  useEffect(() => {
    if (siteLat === null || siteLon === null) return;
    disposeSeries(true);
    const { model, run, validTime } = routeSyncedRef.current;
    void controller.load({ model, run, requestedTime: validTime, reset: true });
  }, [controller, disposeSeries, siteLat, siteLon]);

  // Dispose active series stream when forecast expires or is withdrawn
  useEffect(() => {
    if (expired) disposeSeries();
  }, [disposeSeries, expired]);

  // Keep controller prioritized on the currently focused hour
  useEffect(() => {
    seriesCtrlRef.current?.followMapFrame(frameId);
  }, [frameId]);

  // Trigger full horizon if user switches to 3d after day loaded
  useEffect(() => {
    if (span === '3d' && series && !seriesLoading && !isSwitching && !expired && seriesError === null) loadFullHorizon();
  }, [expired, isSwitching, loadFullHorizon, series, seriesError, seriesLoading, span]);

  // The hill's terrain tiles (130-480 kB) wait until the forecast has loaded and the page idles; Save-Data skips them.
  const [hillReady, setHillReady] = useState(false);
  useEffect(() => {
    if (hillReady || !series || seriesLoading || constrainedNetwork()) return;
    return whenIdle(() => setHillReady(true));
  }, [hillReady, series, seriesLoading]);

  // 5. Mount & refresh the synchronized Windgram + Meteogram + Skew-T deck
  useEffect(() => {
    if (!build || expired || siteLat === null || siteLon === null || !series || !windgramHost.current || !meteogramHost.current || !soundingHost.current) return;
    const opts = {
      point: { lat: siteLat, lon: siteLon },
      frameId,
      unitSystem: units,
      theme: wgTheme,
      timeZone,
      launch: site,
      groundAlong: hillReady ? groundAlong : undefined,
      airspace,
      totalFrames,
      loading: seriesLoading,
      viewMode: span,
      onFrame: selectFrame,
      onViewModeChange: setSpan,
      onRequestFullHorizon: () => { if (build === interactiveBuild.current) loadFullHorizon(); },
      onVisibleDaysChange: setVisibleDays,
      onSoundingAvailable: setHasSounding,
      above: reference === 'agl',
      onAboveChange: (above: boolean) => setReference(above ? 'agl' : 'msl')
    } as const;
    if (!deckRef.current) {
      deckRef.current = mountLaunchDeck({
        windgram: windgramHost.current,
        windgramKey: windgramKeyHost.current,
        meteogram: meteogramHost.current,
        meteogramKey: meteogramKeyHost.current,
        sounding: soundingHost.current,
        soundingHour: soundingHourHost.current,
        soundingKey: soundingKeyHost.current
      }, series, build, opts);
    } else {
      deckRef.current.refresh(series, opts);
    }
  }, [airspace, build, expired, frameId, hillReady, loadFullHorizon, reference, selectFrame, series, seriesLoading, site, siteLat, siteLon, span, timeZone, totalFrames, units, wgTheme]);

  // Dispose deck when build, expiry, or coordinates change
  useEffect(() => () => {
    deckRef.current?.dispose();
    deckRef.current = null;
  }, [build, expired, siteLat, siteLon]);

  // 6. Mount & update Model Comparison table
  useEffect(() => {
    const compare = createModelComparison({
      api: discover,
      now,
      point: () => live.current.point,
      builds: () => live.current.build && !live.current.expired ? [live.current.build] : [],
      units: () => live.current.units,
      currentModel: () => live.current.build?.manifest.model ?? null,
      selectedValidTime: () => live.current.requestedTime,
      selectModel
    });
    compareRef.current = compare;
    return () => {
      compare.close();
      compareRef.current = null;
    };
  }, [discover, now, selectModel]);

  // The table sits below the charts: it loads once its panel nears the screen.
  useEffect(() => {
    const panel = modelsHost.current?.parentElement;
    if (modelsNear || !panel) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setModelsNear(true);
    }, { rootMargin: '0px 0px 50% 0px' });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [modelsNear, visibleDays]);

  useEffect(() => {
    if (!modelsNear || !modelsHost.current || siteLat === null || siteLon === null || !visibleDays?.length || expired) return;
    compareRef.current?.show(modelsHost.current, visibleDays, timeZone);
  }, [expired, modelsNear, siteLat, siteLon, timeZone, visibleDays]);

  // Derived point card summary values for the selected hour
  const selectedFrame = frameId ? series?.frames.find(f => f.id === frameId) : undefined;
  const validIso = selectedFrame?.validTime ?? (frameId ? build?.manifest.frames.find(f => f.id === frameId)?.validTime : undefined) ?? null;
  useEffect(() => {
    if (!validIso || expired) compareRef.current?.close();
    else compareRef.current?.refresh();
  }, [build, expired, units, validIso, api.rollbacks.revision]);
  const validMs = validIso ? Date.parse(validIso) : null;
  const cardValues: PointCardValues | null = useMemo(
    () => selectedFrame && build ? pointCardValues(selectedFrame, build, {
      aloft: crestWind(selectedFrame, windGround(series, build, site?.altitude))
    }) : null,
    [build, selectedFrame, series, site?.altitude]
  );
  const updateRun = async (shown: PinnedBuild) => {
    const { buildId, model } = shown.manifest;
    const updated = await selectModel(committedModel, buildId);
    if (!updated || !point || !cardValues || validMs === null) return;
    const next = controller.getState();
    if (next.kind !== 'ready' || next.offer || next.build.manifest.model !== model) return;
    setPrevious({ point, buildId, cycle: runCycle(shown.manifest), expiresAt: expiryMs(shown), validMs, values: cardValues, replacement: next.build });
  };

  const prior = previous && previous.replacement === build && !expired
    && previous.point.lat === siteLat && previous.point.lon === siteLon && previous.validMs === validMs
    && !withdrawn.has(previous.buildId) && previous.expiresAt > now() ? previous : null;
  useEffect(() => {
    if (!previous) return;
    if (!prior) { setPrevious(null); return; }
    return watchBuildExpiry(prior.expiresAt, () => setPrevious(null), [window, document], now);
  }, [now, previous, prior]);
  useLayoutEffect(() => {
    if (prior) {
      const main = content.current;
      if (main?.querySelector('.launch-wind-hours')) main.scrollTop = 0;
      else main?.querySelector('.launch-summary')?.scrollIntoView({ block: 'end' });
    }
  }, [prior]);

  const pointHours: readonly PointHour[] = useMemo(
    () => (series && build ? pointHoursFor(series, build) : []),
    [build, series]
  );

  const dates = useMemo(() => {
    const map = new Map<string, ReturnType<typeof siteDay>>();
    if (!build || siteLat === null || siteLon === null) return map;
    for (const frame of build.manifest.frames) {
      const key = zoneDateKey(Date.parse(frame.validTime), timeZone);
      if (!map.has(key)) map.set(key, siteDay(key, timeZone, { lat: siteLat, lon: siteLon }));
      if (map.size === 7) break;
    }
    return map;
  }, [build, siteLat, siteLon, timeZone]);
  const availableDays = [...dates.keys()];
  const activeDayKey = validMs !== null ? zoneDateKey(validMs, timeZone) : null;
  const dayStrip = useSelectedStrip('[aria-pressed="true"]', !expired && pointHours.length && activeDayKey ? `${activeId}/${activeDayKey}` : null);
  const summaries = useMemo(() => daySummaries(pointHours, dates, timeZone, build), [build, dates, pointHours, timeZone]);

  const activeDaySummary = activeDayKey ? summaries.get(activeDayKey) : undefined;
  const activeDayPeakId = activeDaySummary?.bestId ?? null;
  const activeDayPeakUnchecked = activeDaySummary?.unchecked ?? false;
  const activeDayPeakCaution = activeDaySummary?.caution ?? false;
  const parentCheckKey = build?.manifest.source?.forcingModel && validMs != null && selectedFrame && site
    ? `${build.manifest.buildId}/${site.lat}/${site.lon}/${validMs}/${api.rollbacks.revision}` : '';
  const sun = activeDayKey ? dates.get(activeDayKey)?.sun : null;
  const daylightStamp = sun ? `☀ ${cardHour(sun.sunrise, timeZone)}–${cardHour(sun.sunset, timeZone)}` : null;

  // Nearest other named launches within 60 km for 1-click aspect switching
  const nearbyLaunches = useMemo(() => {
    if (siteLat === null || siteLon === null || !worldLoaded) return [];
    const slugIdx = catalogSlugIndex(catalog);
    return nearestSites(catalog.named(), { lat: siteLat, lon: siteLon }, 6, 60_000, candidate => Math.abs(candidate.lat - siteLat) > 1e-4 || Math.abs(candidate.lon - siteLon) > 1e-4)
      .slice(0, 5)
      .map(hit => ({ hit, slug: slugIdx?.slugFor(hit) ?? hit }));
  }, [catalog, siteLat, siteLon, worldLoaded]);

  const boxAirspace = airspace.length && selectedFrame
    ? cardAirspace(airspace, frameLimitHour(selectedFrame, series?.siteTerrain), site?.altitude)
    : null;

  const pageUrlOptions = {
    model: committedModel,
    run: committedRun,
    reference,
    validTime: requestedTime,
    span,
    theme,
    wgTheme,
    units: route.units
  };

  const launchPath = (options: typeof pageUrlOptions) => (site && route.slug
    ? launchPageUrl(worldLoaded ? catalogSlugIndex(catalog)?.slugFor(site) ?? site : route.spot ? site : route.slug, options)
    : null);
  // Canonical launch path derived from committed state (upgrading @lat,lon once the world index loads, writing ?t= only when requested)
  const sharePath = launchPath(pageUrlOptions);
  const canonicalPath = timeRequested ? sharePath : launchPath({ ...pageUrlOptions, validTime: null });

  useLayoutEffect(() => {
    setCopyState(null);
    return () => {
      copyVersion.current = null;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, [sharePath, copyBlock]);
  useLayoutEffect(() => {
    if (copyState && copyState !== 'copied') {
      manualLink.current?.focus();
      manualLink.current?.select();
    }
  }, [copyState]);

  const chartsReady = !offer && !!visibleDays?.length;
  useEffect(() => {
    if (chartsReady && content.current) return trackScroll(content.current);
  }, [chartsReady]);

  const isForecastLoading = forecastState.kind === 'loading' || isSwitching || refreshing;

  // Debounce address bar writes while scrubbing to stay within Safari's replaceState limit.
  const pagePath = expired || offer || isForecastLoading ? null : canonicalPath;
  useEffect(() => {
    if (!pagePath) return;
    const timer = window.setTimeout(() => syncBrowserPath(pagePath), 300);
    return () => window.clearTimeout(timer);
  }, [pagePath]);

  const isSaved = siteState === 'ready' && saved(site);
  useEffect(() => {
    if (isSaved && !Download && packsSupported()) void import('../packs/launch-offline').then(module => setDownload(() => module.LaunchDownload), () => {});
  }, [isSaved, Download]);
  const savedFallback = !connected ? savedList.map(item => {
    const url = launchPageUrl(item);
    return <a key={url} class="launch-btn" href={url}>{item.name}</a>;
  }) : null;

  const navTo = (url: string) => (event: MouseEvent) => { if (shouldHandleNav(event)) { event.preventDefault(); onNavigate(url); } };
  const mapBlock = expired ? unavailable : requestedTime && !hasMapFrame(build, frameId) ? 'Map unavailable' : null;
  const comparison = expired ? { ...pageUrlOptions, run: null } : pageUrlOptions;
  const dirUrl = launchDirectoryUrl({ ...comparison, country: site?.country, mapUnavailable: !!mapBlock });
  // Browser Back can arrive before the address bar catches up with a scrub.
  useLayoutEffect(() => {
    if (build || expired) onDirectoryChange?.(dirUrl, pagePath);
  }, [build, expired, dirUrl, onDirectoryChange, pagePath]);

  if (siteState === 'loading') {
    return (
      <>
        <nav class="launch-sticky-bar glass" aria-label="Launch controls">
          <div class="launch-sticky-inner">
            <div class="launch-sticky-left">
              <a class="launch-back" href={dirUrl} onClick={navTo(dirUrl)}>
                <span>← Launches</span>
              </a>
            </div>
          </div>
        </nav>
        <main class="launches-main"><p class="launches-status" role="status">Loading launch…</p></main>
      </>
    );
  }
  if (siteState === 'error') {
    return (
      <main class="launches-main">
        <section class="launch-missing" role="alert">
          <h1>Launch failed to load</h1>
          {savedFallback}
          <button type="button" class="launch-btn" onClick={retrySite}>Retry</button>
        </section>
      </main>
    );
  }
  if (siteState === 'missing') {
    return (
      <main class="launches-main">
        <section class="launch-missing">
          <h1>Launch not found</h1>
          {savedFallback}
          <a class="launch-btn" href={dirUrl} onClick={navTo(dirUrl)}>Browse launches</a>
        </section>
      </main>
    );
  }

  const displayName = site.english || site.name;
  const subParts = [site.regionEnglish || site.region, site.country, site.altitude ? formatAltitude(site.altitude, units) : null].filter(Boolean);
  const copyLink = async () => {
    if (copyBlock) return;
    const shareUrl = sharePath ? new URL(sharePath, window.location.origin).href : window.location.href;
    const version = copyVersion.current = Symbol();
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    if (canonicalPath && !offer && !isSwitching) syncBrowserPath(canonicalPath);
    try {
      await navigator.clipboard.writeText(shareUrl);
      if (version !== copyVersion.current) return;
      setCopyState('copied');
      copyTimerRef.current = window.setTimeout(() => setCopyState(null), 1800);
    } catch {
      if (version === copyVersion.current) setCopyState({ manual: shareUrl });
    }
  };
  const dismissCopy = () => {
    setCopyState(null);
    copyButton.current?.focus();
  };
  const copied = copyState === 'copied';
  const copyLabel = copyBlock || (copied ? 'Link copied' : 'Copy link');
  const climbLabel = formatClimbRate(cardValues?.climbMps ?? null, units).replace('—', '–');
  const { readout: windReadout, window: gustWindow } = summaryWind(cardValues, units);
  const priorWind = prior && summaryWind(prior.values, units);
  const canShowWind = !isSwitching && build && series && selectedFrame;
  const sectorsUnknown = directionsUnknown && !site.wind;
  const hour = assessedHourPresentation({
    values: cardValues,
    units,
    sectors: site.wind,
    sectorsEstimated: site.windEstimated,
    sectorsUnknown,
    visibility: selectedFrame?.layers.visibility,
    suppressAssessment: isSwitching
  });
  const verdict = <Verdict key={`${activeId}/${frameId}`} stars={hour.stars} visibility={hour.visibility} rough={hour.rough} cue={hour.stars && hazardCue(hour.stars, cardValues, units, hour.rough, hour.visibility).text} />;
  const coveringModels = catalogModels
    .filter(entry => entry.available && (!entry.bounds || withinGeographicBounds(site.lat, site.lon, entry.bounds)))
    .map(entry => entry.model);
  if (build && !coveringModels.includes(build.manifest.model)) coveringModels.push(build.manifest.model);
  if (displayedModel !== AUTO_MODEL_ID && !coveringModels.includes(displayedModel)) coveringModels.push(displayedModel);
  const modelChoices: ModelId[] = [AUTO_MODEL_ID, ...coveringModels];
  const stamp = (iso: string) => {
    const ms = Date.parse(iso);
    return `${formatShortDayLabel(zoneDateKey(ms, timeZone))} ${cardHour(ms, timeZone)}`;
  };
  const offset = offer && requestedTime ? Math.round((Date.parse(offer) - Date.parse(requestedTime)) / MINUTE_MS) : 0;
  const hourStamp = validMs !== null ? `${cardWeekday(validMs, timeZone)} ${cardHour(validMs, timeZone)}` : '–';
  const starSwatches = bandSwatches(theme);
  const outside = forecastState.kind === 'outside';
  const hasForecastError = forecastState.kind === 'error' || isSwitchError || seriesError !== null;
  const showSeries = !expired && Boolean(series);
  const showLoadingSkeleton = !showSeries && !hasForecastError && (!expired || isForecastLoading);
  const staleAttr = isSwitching ? '' : undefined;
  const rawError = seriesError ?? (forecastState.kind === 'error' ? forecastState.message : switchError?.message);
  const errorMessage = rawError ?? (isSwitchError ? `${modelDisplayName(switchError.model)} unavailable` : 'Forecast unavailable');
  const keyPop = (label: string, hostRef: { current: HTMLDivElement | null }) => (
    <details class="launch-pop launch-key-pop pop">
      <summary class="launch-chip" aria-label={label}>Key</summary>
      <div class="launch-key-body pop-body av-windgram-key" ref={hostRef} />
    </details>
  );

  const chip = (label: string, onClick: () => void, disabled?: boolean) => (
    <button type="button" class="launch-chip" disabled={disabled} onClick={onClick}>{label}</button>
  );

  return (
    <div class="launch-forecast">
      <nav class="launch-sticky-bar glass" aria-label="Launch controls">
        <div class="launch-sticky-inner">
          <div class="launch-sticky-left">
            <a class="launch-back" href={dirUrl} onClick={navTo(dirUrl)}>
              <span>← Launches</span>
            </a>
            <span class="launch-sticky-sep" aria-hidden="true">/</span>
            <span class="launch-sticky-name">{displayName}</span>
          </div>

          <div class="launch-sticky-right">
            <button
              type="button"
              class="launch-icon-btn"
              aria-pressed={isSaved ? 'true' : 'false'}
              aria-label={isSaved ? 'Remove saved place' : 'Save place'}
              title={isSaved ? 'Remove saved place' : 'Save place'}
              onClick={() => {
                if (isSaved && packsSupported()) void import('../packs/launch-offline').then(module => module.forgetLaunch(apiBaseUrl, site)).catch(() => {});
                setStarred(!isSaved);
                onToggleSaved({ name: displayName, lat: site.lat, lon: site.lon, ...(site.own ? { own: true as const } : {}) });
              }}
            >
              <Glyph id={isSaved ? 'star' : 'star-outline'} width={15} height={15} />
            </button>
            <button
              type="button"
              class="launch-icon-btn"
              ref={copyButton}
              disabled={!!copyBlock}
              aria-label={copyLabel}
              title={copyLabel}
              onClick={copyLink}
            >
              <Glyph id={copied && !copyBlock ? 'check' : 'copy'} width={15} height={15} />
            </button>
            <span class="sr-only" role="status">{copied && !copyBlock ? 'Link copied' : ''}</span>
            <DisplaySettingsPopover
              theme={theme}
              wgTheme={wgTheme}
              units={units}
              onThemeChange={onThemeChange}
              onWgThemeChange={onWgThemeChange}
              onUnitsChange={onUnitsChange}
            />
            <a
              class="launch-btn launch-map-btn"
              href={mapBlock ? undefined : mapUrlForLaunch(site, pageUrlOptions)}
              aria-disabled={mapBlock ? 'true' : undefined}
              tabIndex={mapBlock ? -1 : undefined}
              title={mapBlock ?? 'Open on map'}
            >
              <Glyph id="map" width={15} height={15} />
              <span>Map</span>
            </a>
          </div>
        </div>
        {copyState && copyState !== 'copied' && !copyBlock && (
          <div class="launch-copy" onKeyDown={event => { if (event.key === 'Escape') dismissCopy(); }}>
            <span role="status">Couldn't copy</span>
            <input ref={manualLink} readOnly value={copyState.manual} aria-label="Launch link" onClick={event => event.currentTarget.select()} />
            <button type="button" class="launch-icon-btn" aria-label="Dismiss link" onClick={dismissCopy}>
              <Glyph id="close" width={12} height={12} />
            </button>
          </div>
        )}
        {sessionOnly && <span role="status" class="launch-keep"><Glyph id="warn" class="toast-glyph" width={15} height={15} />{UNSAVED_PLACES}</span>}
      </nav>

      <main class="launches-main launch-page" ref={content} tabIndex={0} aria-label="Forecast">
        <header class="launch-head">
          <div class="launch-identity-row">
            <div class="launch-identity">
              <h1 class="launches-h1">{displayName}</h1>
              {subParts.length || site.ref ? (
                <p class="launch-sub">
                  {subParts.length ? <span>{subParts.join(' · ')}</span> : null}
                  {site.ref ? (
                    <a href={`https://www.paraglidingearth.com/?site=${site.ref}`} target="_blank" rel="noopener noreferrer">
                      ParaglidingEarth
                    </a>
                  ) : null}
                </p>
              ) : null}
              <p class="launch-meta" data-stale={staleAttr}>
                {build ? <span>{expired ? `${modelDisplayName(build.manifest.model)} · ${revoked ? 'Withdrawn' : 'Expired'}` : `${modelDisplayName(build.manifest.model)} · ${formatRunAge(runCycle(build.manifest), now())}`}</span> : null}
                {runFallbackNotice && (
                  <span class="launch-fallback" role="status">
                    <Glyph id="warn" width={15} height={15} />
                    <span>Linked run expired</span>
                    <button class="launch-icon-btn" type="button" aria-label="Dismiss" onClick={() => controller.dismissRunFallback()}>
                      <Glyph id="close" width={12} height={12} />
                    </button>
                  </span>
                )}
                {daylightStamp ? <span>{daylightStamp}</span> : null}
              </p>
            </div>

            <div class="launch-primary-controls">
              {isSaved && Download && route.slug ? <Download key={route.slug} site={site} slug={route.slug.toLowerCase()} api={apiBaseUrl} buildId={expired ? undefined : build?.manifest.buildId} starred={starred} /> : null}
              <label class="launch-control">
                <span class="sr-only">Model</span>
                <select
                  class="launches-select"
                  aria-label="Forecast model"
                  value={displayedModel}
                  onChange={event => selectModel(event.currentTarget.value as ModelId)}
                >
                  {modelChoices.map(id => (
                    <option key={id} value={id}>
                      {id === AUTO_MODEL_ID && displayedModel === id && committedModel === id && build
                        ? `Auto (${modelDisplayName(build.manifest.model)})` : modelDisplayName(id)}
                    </option>
                  ))}
                </select>
              </label>
              <div class="launch-seg" role="group" aria-label="Altitude reference">
                {(['agl', 'msl'] as const).map(ref => (
                  <button key={ref} type="button" class="launch-seg-btn" aria-pressed={reference === ref}
                    onClick={() => setReference(ref)}>{ref.toUpperCase()}</button>
                ))}
              </div>
              <div class="launch-seg" role="group" aria-label="Forecast span">
                {(['1d', '3d'] as const).map(value => (
                  <button key={value} type="button" class="launch-seg-btn" aria-pressed={span === value}
                    aria-keyshortcuts={value[0]} onClick={() => setSpan(value)}>{value}</button>
                ))}
              </div>
            </div>
          </div>

          {!expired && !offer && !outside ? (
            <section class="launch-summary" aria-label="Selected hour" data-stale={staleAttr}>
              <div class="launch-summary-hero">
                <div class="launch-compass-wrap">
                  <WindRose values={cardValues} units={units} sectors={site.wind} sectorsEstimated={site.windEstimated} sectorsUnknown={sectorsUnknown} hazard={hour.hazard} ariaLabel={hour.ariaLabel}
                    expanded={windOpen} onToggle={canShowWind ? () => setWindOpen(!windOpen) : null} />
                </div>
                <div class="launch-summary-metrics">
                  <div class="launch-summary-hour">
                    <span>{hourStamp}</span>
                    {!isSwitching && validMs !== null && selectedFrame ? (
                      <WeatherIcon sky={pointSky(selectedFrame, hour.stars, build)} night={!solarPosition(site.lat, site.lon, validMs).isDaylight} size={26} />
                    ) : null}
                    {parentCheckKey ?
                      <ParentCheck request={{ api, child: build!, point: site, validMs: validMs!, cold: loadHeld, withdrawn }} stars={hour.stars} units={units}
                        onClear={clear => setParentClearKey(clear ? parentCheckKey : '')} key={parentCheckKey} /> : null}
                    {verdict}
                    {hour.stars?.boundaryIncomplete && !(parentCheckKey && parentClearKey === parentCheckKey) ? <EdgeBadge /> : null}
                    {boxAirspace ? <AirspaceBox airspace={boxAirspace} theme={theme} onOpen={null} /> : null}
                  </div>
                  {windOpen && canShowWind ? (
                    <WindHours build={build} series={series} frameId={selectedFrame.id} site={site} sectorsUnknown={sectorsUnknown} units={units} timeZone={timeZone} />
                  ) : (
                    <div class="launch-kpi-grid">
                      <div class="launch-kpi">
                        <span class="launch-kpi-label">
                          <span>Wind</span>
                          {gustWindow ? <span class="launch-kpi-qual">{gustWindow}</span> : null}
                        </span>
                        <span class="launch-kpi-val">{windReadout}</span>
                      </div>
                      <div class="launch-kpi">
                        <span class="launch-kpi-label"><TermTip term={cardValues?.cloudBase ? 'cloud-base' : 'tol'}>{cardValues?.cloudBase ? 'Cloud base' : 'Top of lift'}</TermTip></span>
                        <div class="launch-kpi-val">
                          <Glyph id={cardValues?.cloudBase ? 'cloud-base' : 'tol'} width={12} height={12} />
                          <Ceiling id="launch-terrain" values={cardValues} launch={site.altitude}
                            ground={series?.siteTerrain?.elevationM} units={units} reference={reference} select={setReference} />
                        </div>
                      </div>
                      <div class="launch-kpi">
                        <span class="launch-kpi-label"><TermTip term="peak-net">Peak net</TermTip></span>
                        <div class="launch-kpi-val">
                          <TierPill text={climbLabel} swatch={climbSwatch(cardValues?.climbMps ?? null)} />
                          {cardValues?.sheared && <ShearBadge />}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
              {prior && priorWind && !isSwitching && cardValues ? (
                <div class="launch-meta launch-previous" role="status">
                  <strong>{windOpen && `${hourStamp} · `}Previous · {formatShortDayLabel(prior.cycle.slice(0, 10))} {prior.cycle.slice(11, 13)}Z</strong>
                  <span>10 m wind {priorWind.readout} {priorWind.window}</span>
                  <span>{prior.values.cloudBase ? 'Cloud base' : 'Top of lift'} <Ceiling id="previous-terrain" values={prior.values}
                    launch={site.altitude} units={units} reference={reference} select={null} /></span>
                  <span>Peak net {formatClimbRate(prior.values.climbMps, units).replace('—', '–')}</span>
                </div>
              ) : null}
            </section>
          ) : null}
        </header>

        {expired ? (
          <div class="launches-error-row" role="alert">
            <span>{unavailable}{refreshing ? ' · Refreshing…' : isSwitchError ? ` · ${errorMessage}` : ''}</span>
            {isSwitchError ? chip('Retry', retryForecast)
              : committedRun || revoked ? chip('Latest', () => selectModel(committedModel, revoked ? activeId ?? undefined : undefined), refreshing)
                : !isForecastLoading ? chip('Reload', retryForecast) : null}
          </div>
        ) : outside ? (
          <div class="launches-error-row" role="status">No forecast available</div>
        ) : hasForecastError ? (
          <div class="launches-error-row" role="alert">
            <span>{errorMessage}</span>
            {savedFallback}
            {chip('Retry', retryForecast)}
          </div>
        ) : build && update && !isSwitching ? (
          <div class="launches-notice-row" role="status">
            <span>{update} {modelDisplayName(build.manifest.model)} run</span>
            {chip('Update', () => void updateRun(build))}
          </div>
        ) : null}

        {outside ? null : offer && requestedTime ? !expired && (
          <div class="launches-error-row" role="alert">
            <span>{stamp(requestedTime)} unavailable</span>
            <button type="button" class="launch-chip" disabled={isForecastLoading} onClick={() => {
              void controller.load({ model: committedModel, run: committedRun, requestedTime: offer });
            }}>
              Use {stamp(offer)} · {offset > 0 ? '+' : ''}{offset % 60 ? `${offset} min` : `${offset / 60} h`}
            </button>
            {savedFallback}
          </div>
        ) : <>
        <section class="launch-card-panel launch-wg-panel" inert={isSwitching} aria-labelledby="launch-wg-heading">
          <div class="launch-panel-head">
            <h2 id="launch-wg-heading" class="launch-panel-title">Windgram</h2>
            <div class="launch-panel-tools">
              <TermTip term="windgram" class="launch-chip" ariaLabel="What is a Windgram?">?</TermTip>
              {keyPop('Windgram key', windgramKeyHost)}
            </div>
          </div>
          {showLoadingSkeleton ? <div class="launch-chart-skeleton" role="status">Loading Windgram…</div> : null}
          <div class="launch-chart-host av-chart" ref={windgramHost} hidden={!showSeries} data-stale={staleAttr} />
        </section>

        <section class="launch-card-panel launch-mg-panel" inert={isSwitching} aria-labelledby="launch-mg-heading">
          <div class="launch-panel-head">
            <h2 id="launch-mg-heading" class="launch-panel-title">Meteogram</h2>
            <div class="launch-panel-tools">
              <TermTip term="meteogram" class="launch-chip" ariaLabel="What is a Meteogram?">?</TermTip>
              {keyPop('Meteogram key', meteogramKeyHost)}
            </div>
          </div>
          {showLoadingSkeleton ? <div class="launch-chart-skeleton" role="status">Loading Meteogram…</div> : null}
          <div class="launch-chart-host av-windgram-meteogram" role="region" aria-label="Meteogram" tabIndex={0} ref={meteogramHost} hidden={!showSeries} data-stale={staleAttr} />
        </section>

        <div class="launch-lower-grid" inert={isSwitching}>
          <section class="launch-card-panel launch-snd-panel" aria-labelledby="launch-snd-heading" hidden={!hasSounding && series !== null}>
            <div class="launch-panel-head">
              <h2 id="launch-snd-heading" class="launch-panel-title">Sounding (Skew-T)</h2>
              <div class="launch-panel-tools">
                <TermTip term="sounding" class="launch-chip" ariaLabel="What is a Sounding?">?</TermTip>
                <span class="launch-sounding-hour" ref={soundingHourHost} />
                {keyPop('Sounding key', soundingKeyHost)}
              </div>
            </div>
            {showLoadingSkeleton ? <div class="launch-chart-skeleton" role="status">Loading Sounding…</div> : null}
            <div class="launch-chart-host launch-sounding-host av-chart" ref={soundingHost} hidden={!showSeries} data-stale={staleAttr} />
          </section>

          <section class="launch-card-panel launch-models-panel" aria-labelledby="launch-models-heading">
            <div class="launch-panel-head">
              <h2 id="launch-models-heading" class="launch-panel-title">Models</h2>
            </div>
            {!visibleDays?.length || expired ? (
              <div class="launch-chart-skeleton" role="status">
                {expired ? (isForecastLoading ? 'Loading models…' : unavailable) : hasForecastError ? 'Models unavailable' : 'Loading models…'}
              </div>
            ) : null}
            <div class="launch-models-host" ref={modelsHost} hidden={!visibleDays?.length || expired} />
          </section>
        </div>

        </>}

        {nearbyLaunches.length > 0 ? (
          <section class="launch-card-panel" aria-labelledby="launch-nearby-heading">
            <div class="launch-panel-head">
              <h2 id="launch-nearby-heading" class="launch-panel-title">Nearby launches</h2>
            </div>
            <div class="launch-nearby-grid">
              {nearbyLaunches.map(({ hit, slug }) => {
                const href = launchPageUrl(slug, comparison);
                return (
                  <a
                    key={`${hit.lat},${hit.lon}`}
                    class="launch-nearby-chip"
                    href={href}
                    onClick={navTo(href)}
                  >
                    <span class="launch-nearby-name">{hit.english || hit.name}</span>
                    <span class="launch-nearby-dist">{formatAway(hit, units)}</span>
                  </a>
                );
              })}
            </div>
          </section>
        ) : null}
      </main>

      {!expired && availableDays.length > 0 && validMs !== null && pointHours.length > 0 ? (
        <aside class="launch-time-dock glass" inert={isSwitching} aria-label="Forecast time" data-stale={staleAttr}>
          <div class="launch-dock-top">
            <div class="launch-dock-now">
              <span class="launch-dock-hour">{hourStamp}</span>
              {verdict}
              {seriesError ? (
                <button type="button" class="launch-chip launch-retry" title={seriesError} onClick={retryForecast}>
                  <Glyph id="warn" width={14} height={14} />Retry
                </button>
              ) : activeDayPeakId && activeDayPeakId !== frameId ? (() => {
                const peakLabel = activeDayPeakUnchecked ? 'Jump to unchecked peak' : activeDayPeakCaution ? 'Jump to peak hour with caution' : 'Jump to peak hour';
                return (
                  <button type="button" class="launch-peak-btn" data-unchecked={activeDayPeakUnchecked ? '' : undefined}
                    data-caution={activeDayPeakCaution ? '' : undefined}
                    aria-label={peakLabel} title={peakLabel} onClick={() => selectFrame(activeDayPeakId)}>
                    Peak
                  </button>
                );
              })() : null}
            </div>
            <div ref={dayStrip} class="launch-dock-days" role="group" aria-label="Forecast day">
              {availableDays.map(day => {
                const summary = summaries.get(day);
                const count = summary && summary.n < summary.exp ? `${summary.n}/${summary.exp}` : null;
                const hasStars = typeof summary?.peak === 'number' && summary.peak >= 0.5;
                const swatch = hasStars
                  ? starSwatch(summary!.peak, starSwatches)
                  : summary?.hazard
                    ? starSwatch('hazard', starSwatches)
                    : undefined;
                const fig = hasStars ? starFigure(summary!.peak as number) : null;
                const starsNum = fig ? `${fig}★${summary?.unchecked ? '?' : summary?.caution ? '!' : ''}` : null;
                const starsSpoken = fig ? `, ${fig} ${summary!.peak === 1 ? 'star' : 'stars'}${summary?.unchecked ? ', unchecked' : summary?.caution ? ', caution' : ''}${summary?.hazard ? ', hazard' : ''}` : null;
                return (
                  <button
                    key={day}
                    type="button"
                    class="launch-day-btn"
                    data-partial={count ? '' : undefined}
                    data-unchecked={summary?.unchecked ? '' : undefined}
                    data-caution={summary?.caution ? '' : undefined}
                    data-hazard={summary?.hazard ? '' : undefined}
                    title={summary && summary.exp ? `${summary.n}/${summary.exp} frames` : undefined}
                    aria-pressed={day === activeDayKey ? 'true' : 'false'}
                    onClick={() => deckRef.current?.selectDay(day)}
                  >
                    <span class="launch-day-date">
                      {swatch ? <span class="launch-day-dot" style={{ '--swatch-bg': swatch }} aria-hidden="true" /> : null}
                      {formatShortDayLabel(day)}
                    </span>
                    {starsNum ? <span class="launch-day-stars"><span aria-hidden="true">{starsNum}</span><span class="sr-only">{starsSpoken}</span></span> : summary?.hazard ? <span class="sr-only">, hazard</span> : null}
                    {hasStars && summary?.hazard ? <Glyph id="warn" class="launch-day-hazard" width={12} height={12} /> : null}
                    {count && <small aria-label={`${count} frames`}>{count}</small>}
                  </button>
                );
              })}
            </div>
          </div>
          <div class="launch-dock-track">
            <DayStrip hours={pointHours} validMs={validMs} timeZone={timeZone} theme={theme} onHour={selectFrame} />
          </div>
        </aside>
      ) : null}
    </div>
  );
}
