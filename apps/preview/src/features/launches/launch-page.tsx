import '../point/point-card.css';
import {
  ForecastClient,
  AUTO_MODEL_ID,
  formatAltitude,
  formatClimbRate,
  formatRunAge,
  frameStepMs,
  expectedDaylight,
  siteDay,
  zoneDateKey,
  isGoneRun,
  lateRun,
  pointCardValues,
  pointHourStars,
  PointSeriesController,
  resolveAutoBuild,
  runCycle,
  selectAutoFrame,
  selectHostFrame,
  setNumberLanguage,
  watchBuildExpiry,
  type AutoForecastSelection,
  type GeoPoint,
  type PinnedBuild,
  type PointCardValues,
  type PointFrame,
  type PointSeries,
  type UnitSystem
} from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { locateSampleCell, withinGeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { formatShortDayLabel, type PointViewMode, type WindgramTheme } from '@av/windgram';
import { cardAirspace, frameLimitHour, type ChartAirspace } from '@av/windgram/airspace';
import { mountLaunchDeck, type LaunchDeckController } from '@av/windgram/launch-deck';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AltitudeReference } from '../../layers/registry';
import type { MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import { catalogUpdate, laterBuild, NEW_RUN_CHECK_MS } from '../forecast/run-update';
import { ParentCheck } from '../point/parent-check';
import { airspaceAt, UNKNOWN_AIRSPACE } from '../airspace/airspace-query';
import { resetAirspacePresence } from '../airspace/airspace-tiles';
import { online } from '../../platform/network';
import { bandSwatches, starFigure, starSwatch } from '../../layers/bands';
import { createModelComparison, type ModelComparison } from '../point/model-compare';
import type { PointHour } from '../point/point-session';
import { AirspaceBox, assessedHourPresentation, cardHour, cardWeekday, DayStrip, gustWindowLabel, Ceiling, TierPill, Verdict, WindRose } from '../point/point-widgets';
import { climbSwatch } from '../point/tier-colours';
import { hasPacks, packsSupported } from '../packs/pack-flag';
import { defaultName, type SavedPlace } from '../sites/saved-places';
import { tileKey, type Site, type SiteCatalog } from '../sites/site-catalog';
import { formatAway, nearestSites } from '../sites/site-search';
import { catalogSlugIndex } from '../sites/site-slug';
import { firstVisitTime } from '../timeline/arrival-hour';
import { DisplaySettingsPopover } from './display-settings';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch, type LaunchRoute } from './launch-route';

export interface LaunchPageProps {
  readonly route: LaunchRoute;
  readonly apiBaseUrl: string;
  readonly catalog: SiteCatalog;
  readonly savedList: readonly SavedPlace[];
  readonly saved: (point: GeoPoint) => boolean;
  readonly onToggleSaved: (place: SavedPlace) => void;
  readonly theme: MapTheme;
  readonly wgTheme: WindgramTheme;
  readonly units: UnitSystem;
  readonly onThemeChange: (theme: MapTheme) => void;
  readonly onWgThemeChange: (theme: WindgramTheme) => void;
  readonly onUnitsChange: (units: UnitSystem) => void;
  readonly onNavigate: (url: string) => void;
  readonly now?: () => number;
}

const loadHeld = () => import('../packs/launch-offline').then(m => m.fromPack);
const MODEL_LABELS = new Map<string, string>(MODEL_OPTIONS.map(option => [option.modelId, option.label]));
const USABLE_PROBE_STATUSES = new Set(['valid', 'no-usable-lift', 'not-evaluated', 'hazard']);

/** Both surfaces can return data at the other's mask edge. */
function outsideDomain(series: PointSeries) {
  return series.frames.length > 0 && series.frames.every(frame => {
    const layers = Object.values(frame.layers);
    return (layers.length > 0 || !!frame.profile) && (!frame.profile || frame.profile.status === 'outside-domain')
      && layers.every(layer => layer.status === 'outside-domain');
  });
}

/**
 * Fallback for Auto on LaunchPage when `resolveAutoBuild` finds no map-horizon model covering `validTimeMs`.
 * Ranks covering catalog models by freshness and native spacing, then checks full `manifest.frames` and native
 * (`star-rating`) point coverage.
 */
async function resolvePointHorizonBuild(
  api: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'>,
  options: {
    readonly lat: number;
    readonly lon: number;
    readonly validTimeMs: number;
    readonly now: () => number;
    readonly signal: AbortSignal;
  }
): Promise<AutoForecastSelection | null> {
  const { lat, lon, validTimeMs, now, signal } = options;
  let models: CatalogModelEntry[];
  try {
    models = await api.catalog({ signal });
    signal.throwIfAborted();
  } catch {
    signal.throwIfAborted();
    models = MODEL_OPTIONS.map(({ modelId }) => ({ model: modelId, available: true }));
  }
  const nowMs = now();
  const candidates = models.flatMap(entry => {
    const id = entry.model;
    const published = MODEL_OPTIONS.find(option => option.modelId === id);
    const bounds = entry.bounds ?? published?.bounds;
    const spacing = entry.nominalDxMeters ?? published?.nominalDxMeters;
    const expiresAt = entry.expiresAt ?? entry.freshness?.expiresAt;
    if (!entry.available || id === AUTO_MODEL_ID || !bounds || spacing === undefined || !(spacing > 0) || !Number.isFinite(spacing)) return [];
    if (expiresAt !== undefined && !(Date.parse(expiresAt) > nowMs)) return [];
    if (!withinGeographicBounds(lat, lon, bounds)) return [];
    const earliestMs = entry.freshness?.earliestValidTime !== undefined ? Date.parse(entry.freshness.earliestValidTime) : Number.NaN;
    if (Number.isFinite(earliestMs) && validTimeMs < earliestMs) return [];
    return [{
      model: id,
      spacing,
      cycle: Date.parse(entry.cycle ?? '') || 0,
      late: lateRun(id, entry.cycle, nowMs)
    }];
  });
  candidates.sort((a, b) =>
    Number(a.late) - Number(b.late)
    || a.spacing - b.spacing
    || b.cycle - a.cycle
    || (a.model < b.model ? -1 : Number(a.model > b.model))
  );

  let bestLate: { selection: AutoForecastSelection; spacing: number } | null = null;
  let fallback: { selection: AutoForecastSelection; late: boolean; spacing: number } | null = null;
  for (const { model, spacing } of candidates) {
    signal.throwIfAborted();
    try {
      const build = await api.latest(model, { signal });
      signal.throwIfAborted();
      const checkNow = now();
      const parsedExpiry = Date.parse(build.manifest.expiresAt);
      const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : build.expiresAtMs;
      if (expiresAtMs <= checkNow) continue;
      if (!withinGeographicBounds(lat, lon, build.manifest.descriptors.bounds)) continue;
      const frame = selectAutoFrame(build.manifest.frames, validTimeMs);
      if (!frame) continue;
      const native = build.manifest.surfaces.find(surface => surface.kind === 'native');
      if (!native || locateSampleCell(native.grid, lat, lon) === null) continue;
      const actualLate = lateRun(model, build.manifest.cycle, checkNow);
      const probeLayer = native.layers.includes('star-rating') ? 'star-rating' : native.layers[0];
      if (probeLayer) {
        let status: string | undefined;
        try {
          const sample = await api.sample(build, { lat, lon, layers: [probeLayer], frames: [frame.id], signal });
          status = sample.frames[0]?.layers[probeLayer]?.status;
        } catch {
          signal.throwIfAborted();
          if (expiresAtMs > now() && (!fallback || Number(actualLate) < Number(fallback.late) || (actualLate === fallback.late && spacing < fallback.spacing))) {
            fallback = { selection: { build, frame }, late: actualLate, spacing };
          }
          continue;
        }
        signal.throwIfAborted();
        if (expiresAtMs <= now()) continue;
        if (!status || !USABLE_PROBE_STATUSES.has(status)) continue;
      }
      const selection: AutoForecastSelection = { build, frame };
      if (!actualLate) return selection;
      if (!bestLate || spacing < bestLate.spacing) bestLate = { selection, spacing };
    } catch {
      signal.throwIfAborted();
    }
  }
  signal.throwIfAborted();
  return bestLate?.selection ?? fallback?.selection ?? null;
}

function modelLabel(id: ModelId): string {
  return id === AUTO_MODEL_ID ? 'Auto' : MODEL_LABELS.get(id) ?? id.toUpperCase();
}

function shouldHandleNav(event: MouseEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
}

function syncBrowserPath(nextUrl: string): void {
  if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
    try { window.history.replaceState(window.history.state, '', nextUrl); } catch { /* Safari rate limit */ }
  }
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

interface CommittedForecast {
  readonly model: ModelId;
  readonly run: string | null;
  readonly build: PinnedBuild;
  readonly series: PointSeries | null;
  readonly offer?: string;
  readonly totalFrames: number | undefined;
}

interface ForecastRequest {
  readonly model: ModelId;
  readonly run: string | null;
  readonly replacing?: string;
}

function onResume(check: () => void) {
  const events = new AbortController(), options = { signal: events.signal };
  window.addEventListener('pageshow', check, options);
  document.addEventListener('visibilitychange', check, options);
  window.addEventListener('online', check, options);
  return () => events.abort();
}

/** The worker can have no catalog during a rollback. Read persisted withdrawals even then. */
async function deviceWithdrawals() {
  if (!hasPacks() || !packsSupported()) return;
  const { openPackStore, withdrawn } = await import('../packs/launch-offline');
  const db = await openPackStore();
  try {
    const blocked = withdrawn(await db.get('meta', 'withdrawn'));
    if (!blocked.size) return;
    const raw = await db.get('meta', 'catalog');
    const models: CatalogModelEntry[] = raw ? JSON.parse(raw).models : [];
    return Array.from(blocked.keys(), id =>
      [id, models.find(entry => entry.rolledBackFrom?.includes(id))?.latestBuildId] as const);
  } finally { db.close(); }
}

/** Keep the choices current, and remember withdrawals even after the next publication. */
function useRunCatalog(api: ForecastClient, enabled: boolean) {
  const [models, setModels] = useState<readonly CatalogModelEntry[]>([]);
  const withdrawn = useMemo(() => new Map<string, string | undefined>(), []);
  const latest = useMemo(() => new Map<string, CatalogModelEntry>(), []);
  useEffect(() => {
    if (!enabled) return;
    let pending: AbortController | null = null;
    const cancel = () => { pending?.abort(); pending = null; };
    const check = () => {
      if (document.hidden) return cancel();
      if (pending) return;
      pending = new AbortController();
      const { signal } = pending;
      const stored = deviceWithdrawals().then(ids => {
        if (!ids || signal.aborted) return;
        for (const [id, target] of ids) if (!withdrawn.get(id)) withdrawn.set(id, target);
        setModels(old => [...old]);
      });
      const live = api.catalog({ signal }).then(entries => {
        if (signal.aborted) return;
        for (const entry of entries) {
          entry.rolledBackFrom?.forEach(id => withdrawn.set(id, entry.latestBuildId));
          const prior = latest.get(entry.model);
          // A lagging device catalog cannot clear a known supersession.
          if (!prior?.cycle || !prior.latestBuildId || withdrawn.has(prior.latestBuildId)
            || catalogUpdate(entry, { cycle: prior.cycle, buildId: prior.latestBuildId })) latest.set(entry.model, entry);
        }
        setModels(entries);
      });
      void Promise.allSettled([stored, live]).then(() => { if (!signal.aborted) pending = null; });
    };
    const timer = setInterval(check, NEW_RUN_CHECK_MS);
    const stop = onResume(check);
    window.addEventListener('pagehide', cancel);
    check();
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', cancel);
      cancel();
      stop();
    };
  }, [api, enabled, latest, withdrawn]);
  return { models, withdrawn, latest };
}

export function LaunchPage({
  route,
  apiBaseUrl,
  catalog,
  savedList,
  saved,
  onToggleSaved,
  theme,
  wgTheme,
  units,
  onThemeChange,
  onWgThemeChange,
  onUnitsChange,
  onNavigate: navigate,
  now = Date.now
}: LaunchPageProps) {
  const api = useMemo(() => new ForecastClient({ baseUrl: apiBaseUrl, now }), [apiBaseUrl, now]);
  const [site, setSite] = useState<Site | null>(null);
  const [siteState, setSiteState] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [siteAttempt, setSiteAttempt] = useState(0);
  const [Download, setDownload] = useState<typeof import('../packs/launch-offline').LaunchDownload | null>(null);
  const [starred, setStarred] = useState(false);
  const [worldLoaded, setWorldLoaded] = useState(catalog.worldLoaded);
  const [request, setRequest] = useState<ForecastRequest>(() => ({
    model: route.model ?? AUTO_MODEL_ID,
    run: route.run
  }));
  const [requestStatus, setRequestStatus] = useState<'loading' | 'ready' | 'error' | 'outside'>('loading');
  const [requestError, setRequestError] = useState<string | null>(null);
  const [committed, setCommitted] = useState<CommittedForecast | null>(null);
  const [runFallbackNotice, setRunFallbackNotice] = useState<string | null>(null);
  const [reference, setReference] = useState<AltitudeReference>(route.reference);
  const [span, setSpan] = useState<PointViewMode>(route.span ?? '3d');
  const { models: catalogModels, withdrawn, latest } = useRunCatalog(api, !!site);
  const [elapsed, setExpired] = useState(false);
  const build = committed?.build ?? null;
  const activeId = build?.manifest.buildId ?? request.replacing ?? request.run;
  const revoked = !!activeId && withdrawn.has(activeId);
  const expired = elapsed || revoked;
  const refreshing = requestStatus === 'loading' && (!revoked || request.run !== activeId);
  const unavailable = revoked ? 'Forecast withdrawn' : 'Forecast expired';
  const entry = build && latest.get(build.manifest.model);
  const update = build && !expired && entry && (!entry.latestBuildId || !withdrawn.has(entry.latestBuildId))
    && catalogUpdate(entry, build.manifest);
  const copyBlock = expired ? unavailable : update ? 'Run superseded' : '';
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [requestedTime, setRequestedTime] = useState(route.validTime);
  const [frameId, setFrameId] = useState<string | null>(null);
  const [visibleDays, setVisibleDays] = useState<readonly string[] | null>(null);
  const [airspace, setAirspace] = useState<readonly ChartAirspace[]>([]);
  const [canSnapTol, setCanSnapTol] = useState(false);
  const [hasSounding, setHasSounding] = useState(true);
  const [copied, setCopied] = useState(false);

  const content = useRef<HTMLElement>(null);
  function onNavigate(url: string) {
    if (content.current) saveScroll(content.current);
    navigate(url);
  }
  const windgramHost = useRef<HTMLDivElement>(null);
  const windgramTools = useRef<HTMLDivElement>(null);
  const windgramKeyHost = useRef<HTMLDivElement>(null);
  const meteogramHost = useRef<HTMLDivElement>(null);
  const meteogramKeyHost = useRef<HTMLDivElement>(null);
  const soundingHost = useRef<HTMLDivElement>(null);
  const soundingHourHost = useRef<HTMLSpanElement>(null);
  const soundingReadoutHost = useRef<HTMLParagraphElement>(null);
  const soundingKeyHost = useRef<HTMLDivElement>(null);
  const modelsHost = useRef<HTMLDivElement>(null);

  const deckRef = useRef<LaunchDeckController | null>(null);
  const compareRef = useRef<ModelComparison | null>(null);
  const seriesCtrlRef = useRef<PointSeriesController | null>(null);
  const loadGenRef = useRef(0);
  const fullHorizonLoaded = useRef(false);
  const spanRef = useRef(span);
  spanRef.current = span;
  const frameIdRef = useRef(frameId);
  frameIdRef.current = frameId;
  const expiredRef = useRef(expired);
  expiredRef.current = expired;
  const committedRef = useRef(committed);
  committedRef.current = committed;
  const pinnedRunRef = useRef<string | null>(committed?.run ?? request.run);
  pinnedRunRef.current = committed?.run ?? request.run;
  const requestedRef = useRef(requestedTime);
  requestedRef.current = requestedTime;
  const fallbackRunModelRef = useRef<ModelId | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const series = committed?.series ?? null;
  const offer = committed?.offer !== requestedTime ? committed?.offer : undefined;
  const totalFrames = committed?.totalFrames;
  const isSwitching = !expired && requestStatus === 'loading' && committed !== null;
  const isSwitchError = requestStatus === 'error' && (request.replacing === activeId
    || committed && (request.model !== committed.model || request.run !== committed.run));
  const displayedModel = isSwitchError && committed ? committed.model : request.model;
  const committedModel = committed?.model ?? displayedModel;
  const committedRun = committed ? committed.run : request.run;

  const interactiveBuild = useRef(build);
  interactiveBuild.current = expired || isSwitching || !series ? null : build;
  const selectFrame = useMemo(() => (id: string) => {
    const frame = build?.manifest.frames.find(item => item.id === id);
    if (!frame || build !== interactiveBuild.current) return;
    setRequestedTime(frame.validTime);
    setFrameId(id);
  }, [build]);

  const selectModel = useMemo(() => (model: ModelId, replacing?: string) => {
    fallbackRunModelRef.current = null;
    setRunFallbackNotice(null);
    setRequestError(null);
    setRequest({ model, run: null, replacing });
  }, []);

  const retryForecast = useMemo(() => () => {
    setRequestError(null);
    setRequest(prev => ({ ...prev }));
  }, []);

  useEffect(() => {
    setNumberLanguage(navigator.language);
  }, []);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    seriesCtrlRef.current?.dispose();
    seriesCtrlRef.current = null;
  }, []);

  function resetForecast() {
    setCommitted(null);
    setExpired(false);
    setRequestStatus('loading');
    setRequestError(null);
    setSeriesLoading(false);
    setFrameId(null);
    setVisibleDays(null);
    setCanSnapTol(false);
    setHasSounding(true);
  }

  // One UTC per view, including Back/Forward on the same launch and run.
  useLayoutEffect(() => {
    const nextModel = route.model ?? AUTO_MODEL_ID;
    const timeChanged = requestedRef.current !== route.validTime;
    if (timeChanged) resetForecast();
    setRequestedTime(route.validTime);
    fallbackRunModelRef.current = null;
    setRunFallbackNotice(null);
    setRequestError(null);
    setRequest(prev => (
      !timeChanged && prev.model === nextModel && prev.run === route.run
        ? prev
        : { model: nextModel, run: route.run }
    ));
    setReference(route.reference);
    setSpan(route.span ?? '3d');
  }, [route]);

  // Global keyboard shortcuts (`←`/`→` step hour, `1`/`3` switch span)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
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

  const spotLat = route.spot?.lat ?? null;
  const spotLon = route.spot?.lon ?? null;

  // 1. Resolve launch from slug or @lat,lon
  useEffect(() => {
    let active = true;
    loadGenRef.current += 1;
    seriesCtrlRef.current?.dispose();
    seriesCtrlRef.current = null;
    setSiteState('loading');
    setSite(null);
    resetForecast();
    setAirspace([]);

    const resolve = async () => {
      let fallback: Site | null = null;
      if (route.slug && hasPacks() && packsSupported()) {
        fallback = await import('../packs/launch-offline').then(module => module.savedLaunch(route.slug!)).catch(() => null);
        if (!active) return;
        if (fallback) {
          setSite(fallback);
          setSiteState('ready');
          if (!navigator.onLine) return;
        }
      }
      if (spotLat !== null && spotLon !== null) {
        const spot = { lat: spotLat, lon: spotLon };
        await catalog.loadTile(tileKey(spot.lat, spot.lon));
        if (!active) return;
        const found = catalog.at(spot) ?? { name: defaultName(spot), lat: spot.lat, lon: spot.lon, own: true as const };
        setSite(found);
        setSiteState('ready');
        if (!catalog.worldLoaded) {
          catalog.loadWorld().then(() => {
            if (!active) return;
            setWorldLoaded(catalog.worldLoaded);
            const enriched = catalog.at(spot);
            if (enriched) setSite(enriched);
          });
        } else {
          setWorldLoaded(true);
        }
        return;
      }
      try {
        await catalog.loadWorld();
      } catch {
        // Handled below via !catalog.worldLoaded
      }
      if (!active) return;
      setWorldLoaded(catalog.worldLoaded);
      if (!catalog.worldLoaded) {
        if (fallback) return;
        setSiteState('error');
        return;
      }
      const found = route.slug ? catalogSlugIndex(catalog)?.find(route.slug) ?? null : null;
      if (!found) {
        setSiteState('missing');
        return;
      }
      setSite(found);
      setSiteState('ready');
      catalog.loadTile(tileKey(found.lat, found.lon)).then(() => {
        if (!active) return;
        const enriched = catalog.launchAt(found);
        if (enriched) setSite(enriched);
      });
    };
    resolve();
    return () => { active = false; };
  }, [catalog, route.slug, siteAttempt, spotLat, spotLon]);

  useEffect(() => {
    if (siteState !== 'error') return;
    const onOnline = () => setSiteAttempt(n => n + 1);
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [siteState]);

  // Update document title
  useEffect(() => {
    document.title = `${site?.english || site?.name || 'Launches'} · AV Layers`;
  }, [site]);

  const siteLat = site?.lat ?? null;
  const siteLon = site?.lon ?? null;
  const pointRef = useRef<GeoPoint | null>(null);
  pointRef.current = siteLat !== null && siteLon !== null ? { lat: siteLat, lon: siteLon } : null;

  const timeZone = useMemo(
    () => (siteLat !== null && siteLon !== null ? resolveSiteTimeZone(siteLat, siteLon).timeZone : 'UTC'),
    [siteLat, siteLon]
  );

  // Retry missing airspace on resume. Ignore a late response after the launch changes.
  useEffect(() => {
    if (siteLat === null || siteLon === null) return;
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
      if (missing && document.visibilityState === 'visible' && navigator.onLine !== false) {
        resetAirspacePresence();
        void read();
      }
    });
    return () => { active = false; stop(); };
  }, [siteLat, siteLon]);

  // 3. Stream full horizon for the active committed controller
  const loadFullHorizon = useMemo(() => (expectedGen = loadGenRef.current) => {
    const current = committedRef.current;
    const point = pointRef.current;
    if (!current?.series || !point || expiredRef.current || fullHorizonLoaded.current || loadGenRef.current !== expectedGen) return;
    let ctrl = seriesCtrlRef.current;
    if (!ctrl || !ctrl.current || ctrl.current.build.manifest.buildId !== current.build.manifest.buildId) {
      ctrl?.dispose();
      ctrl = new PointSeriesController(api);
      ctrl.open(current.build, point);
      seriesCtrlRef.current = ctrl;
    }
    const activeCtrl = ctrl;
    const { model: targetModel, run: targetRun, build: buildForLoad } = current;
    fullHorizonLoaded.current = true;
    void activeCtrl.load('forecast', frameIdRef.current ?? activeCtrl.frameId, {
      onLoading: () => {
        if (loadGenRef.current !== expectedGen || seriesCtrlRef.current !== activeCtrl) return;
        setSeriesLoading(true);
      },
      onProgress: (next, total, loading) => {
        if (loadGenRef.current !== expectedGen || seriesCtrlRef.current !== activeCtrl) return;
        const nextCommitted: CommittedForecast = {
          model: targetModel,
          run: targetRun,
          build: buildForLoad,
          series: next,
          totalFrames: total
        };
        committedRef.current = nextCommitted;
        setCommitted(nextCommitted);
        setSeriesLoading(loading);
      },
      onError: msg => {
        if (loadGenRef.current !== expectedGen || seriesCtrlRef.current !== activeCtrl) return;
        fullHorizonLoaded.current = false;
        setRequestError(msg);
        setRequestStatus('error');
        setSeriesLoading(false);
      }
    });
  }, [api]);

  // 4. Resolve forecast build and initial day series atomically — keyed on coordinates, not enriched site object
  useEffect(() => {
    if (siteLat === null || siteLon === null) return;
    const gen = ++loadGenRef.current;
    const ac = new AbortController();
    let activeCtrl: PointSeriesController | null = null;
    let committedThisLoad = false;
    let failedThisLoad = false, uncovered = false;

    seriesCtrlRef.current?.dispose();
    seriesCtrlRef.current = null;
    setRequestStatus('loading');
    setRequestError(null);
    fullHorizonLoaded.current = false;

    const isActive = () => !ac.signal.aborted && loadGenRef.current === gen;
    const fail = (message: string | null) => {
      if (!isActive()) return;
      failedThisLoad = true;
      setRequestError(message);
      setRequestStatus('error');
      setSeriesLoading(false);
    };

    const noCoverage = () => {
      if (request.replacing) return fail('Run not ready');
      resetForecast();
      setRequestStatus('outside');
    };
    const nowMs = now();
    const requested = requestedRef.current;
    const targetIso = requested ?? firstVisitTime(siteLat, siteLon, timeZone, nowMs);
    const targetMs = targetIso ? Date.parse(targetIso) : nowMs;

    const loadForecast = async () => {
      try {
        let nextBuild: PinnedBuild | null = null;
        let preferredFrameId: string | null = null;
        const previous = committedRef.current;
        if (requested && previous?.offer === requested && previous.model === request.model && previous.run === request.run && previous.build.expiresAtMs > nowMs) {
          nextBuild = previous.build;
        } else if (request.model === AUTO_MODEL_ID) {
          // Auto can return null after a failed probe. Share metadata across the map, point and clamped passes.
          let failed = false, catalog: Promise<CatalogModelEntry[]> | undefined;
          const latest = new Map<string, Promise<PinnedBuild>>();
          const lost = (error: unknown): never => { failed = true; throw error; };
          const probes: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'> = {
            catalog: options => catalog ??= api.catalog(options).then(rows => {
              failed ||= !rows.some(row => row.available);
              return rows;
            }, lost),
            latest(model, options) {
              if (!latest.has(model)) latest.set(model, api.latest(model, options).catch(lost));
              return latest.get(model)!;
            },
            sample: (build, options) => api.sample(build, options).catch(lost)
          };
          const point = { lat: siteLat, lon: siteLon, now, signal: ac.signal };
          const resolve = (validTimeMs?: number) => resolveAutoBuild(probes, {
            ...point, validTimeMs, layers: ['usable-lift-agl', 'usable-lift-msl']
          });
          let picked = await resolve(targetMs);
          if (!isActive()) return;
          if (!picked) {
            picked = await resolvePointHorizonBuild(probes, { ...point, validTimeMs: targetMs });
            if (!isActive()) return;
          }
          if (picked) {
            nextBuild = picked.build;
            preferredFrameId = picked.frame.id;
          } else {
            const clamped = await resolve();
            if (!isActive()) return;
            if (clamped) nextBuild = clamped.build;
            else if (!failed && navigator.onLine !== false) return noCoverage();
          }
        } else if (request.run) {
          try {
            nextBuild = await api.run(request.model, request.run, { signal: ac.signal });
          } catch (error) {
            if (!isActive()) return;
            if (navigator.onLine !== false && isGoneRun(error)) {
              fallbackRunModelRef.current = request.model;
              setRequest(prev => ({ ...prev, run: null }));
              return;
            }
            throw error;
          }
        } else {
          nextBuild = await api.latest(request.model, { signal: ac.signal });
        }
        if (!isActive()) return;
        if (!nextBuild) {
          fail(null);
          return;
        }
        const parsedExpiry = Date.parse(nextBuild.manifest.expiresAt);
        const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : nextBuild.expiresAtMs;
        if (expiresAtMs <= now()) {
          const currentCommitted = committedRef.current;
          if (!currentCommitted || (currentCommitted.model === request.model && currentCommitted.run === request.run)) {
            setExpired(true);
          }
          fail('Forecast expired');
          return;
        }
        // Offline latest has no rollback history. Accept the exact restoration already seen in the catalog.
        if (request.replacing && (withdrawn.has(nextBuild.manifest.buildId) || (
          previous?.build.manifest.buildId === request.replacing && previous.build.manifest.model === nextBuild.manifest.model
          && withdrawn.get(request.replacing) !== nextBuild.manifest.buildId && !laterBuild(nextBuild, previous.build)))) {
          fail('Run not ready');
          return;
        }
        const allFrames = nextBuild.manifest.frames;
        if (!allFrames.length) { fail(null); return; }
        const distance = (iso: string) => Math.abs(Date.parse(iso) - targetMs);
        const frame = requested
          ? allFrames.reduce((a, b) => distance(a.validTime) <= distance(b.validTime) ? a : b)
          : allFrames.find(item => item.id === preferredFrameId) ?? selectHostFrame(allFrames, targetMs) ?? allFrames[0]!;
        const commit = () => {
          if (fallbackRunModelRef.current === nextBuild.manifest.model) {
            fallbackRunModelRef.current = null;
            setRunFallbackNotice(`Linked ${modelLabel(nextBuild.manifest.model)} run expired — showing latest`);
          }
          setExpired(false);
          setRequestStatus('ready');
          setRequestError(null);
        };
        if (requested && distance(frame.validTime)) {
          commit();
          setFrameId(null);
          setVisibleDays(null);
          setSeriesLoading(false);
          setCommitted({ model: request.model, run: request.run, build: nextBuild, series: null, totalFrames: undefined, offer: frame.validTime });
          return;
        }
        const pickedFrame = frame.id;
        const initialHorizon = renderedFrames(nextBuild.manifest).some(f => f.id === pickedFrame) ? 'day' : 'forecast';

        const ctrl = new PointSeriesController(api);
        activeCtrl = ctrl;
        ctrl.open(nextBuild, { lat: siteLat, lon: siteLon });
        const buildForLoad = nextBuild;

        await ctrl.load(initialHorizon, pickedFrame, {
          onLoading: () => {
            if (!isActive() || activeCtrl !== ctrl) return;
            setSeriesLoading(true);
          },
          onProgress: (nextSeries, total, loading) => {
            if (!isActive() || activeCtrl !== ctrl) return;
            if (!committedThisLoad && outsideDomain(nextSeries)) {
              uncovered = !loading;
              return;
            }
            const firstCommit = !committedThisLoad;
            committedThisLoad = true;
            if (firstCommit) {
              seriesCtrlRef.current?.dispose();
              seriesCtrlRef.current = ctrl;
              if (initialHorizon === 'forecast') fullHorizonLoaded.current = true;
              commit();
              setRequestedTime(requested ?? frame.validTime);
              setFrameId(pickedFrame);
            }
            const nextCommitted: CommittedForecast = {
              model: request.model,
              run: request.run,
              build: buildForLoad,
              series: nextSeries,
              totalFrames: total
            };
            committedRef.current = nextCommitted;
            setCommitted(nextCommitted);
            setSeriesLoading(loading);
            if (!loading && spanRef.current === '3d') loadFullHorizon(gen);
          },
          onError: msg => {
            if (!isActive() || activeCtrl !== ctrl) return;
            if (initialHorizon === 'forecast') fullHorizonLoaded.current = false;
            if (!committedThisLoad) {
              ctrl.dispose();
              activeCtrl = null;
            }
            fail(msg);
          }
        });
        if (isActive() && !committedThisLoad && !failedThisLoad) {
          ctrl.dispose();
          activeCtrl = null;
          if (uncovered) return noCoverage();
          fail(null);
        }
      } catch {
        fail(null);
      }
    };
    void loadForecast();
    return () => {
      ac.abort();
      if (activeCtrl) {
        activeCtrl.dispose();
        if (seriesCtrlRef.current === activeCtrl) seriesCtrlRef.current = null;
        activeCtrl = null;
      }
    };
  }, [api, loadFullHorizon, now, request, siteLat, siteLon, timeZone, withdrawn]);

  // 4b. Watch active build expiry via timer plus visibilitychange, pageshow, and focus resume events
  useEffect(() => {
    if (!build || expired) return;
    const parsedExpiry = Date.parse(build.manifest.expiresAt);
    const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : build.expiresAtMs;
    return watchBuildExpiry(expiresAtMs, () => {
      setExpired(true);
      if (!pinnedRunRef.current) {
        setRequest(prev => ({ ...prev }));
      }
    }, [document, window], now);
  }, [build, expired, now]);

  // Keep controller prioritized on the currently focused hour
  useEffect(() => {
    seriesCtrlRef.current?.followMapFrame(frameId);
  }, [frameId]);

  // Trigger full horizon if user switches to 3d after day loaded
  useEffect(() => {
    if (span === '3d' && series && !seriesLoading && !isSwitching && !expired) loadFullHorizon();
  }, [expired, isSwitching, loadFullHorizon, series, seriesLoading, span]);

  // 5. Mount & refresh the synchronized Windgram + Meteogram + Skew-T deck
  useEffect(() => {
    if (!build || expired || siteLat === null || siteLon === null || !series || !windgramHost.current || !meteogramHost.current || !soundingHost.current) return;
    const opts = {
      point: { lat: siteLat, lon: siteLon },
      frameId,
      unitSystem: units,
      theme: wgTheme,
      timeZone,
      launchM: site?.altitude ?? null,
      airspace,
      totalFrames,
      loading: seriesLoading,
      viewMode: span,
      onFrame: selectFrame,
      onViewModeChange: (mode: PointViewMode) => setSpan(mode),
      onRequestFullHorizon: () => { if (build === interactiveBuild.current) loadFullHorizon(); },
      onVisibleDaysChange: (days: readonly string[] | null) => setVisibleDays(days),
      onCanSnapToTol: (canSnap: boolean) => setCanSnapTol(canSnap),
      onSoundingAvailable: (available: boolean) => setHasSounding(available)
    } as const;
    if (!deckRef.current) {
      deckRef.current = mountLaunchDeck({
        windgram: windgramHost.current,
        windgramTools: windgramTools.current,
        windgramKey: windgramKeyHost.current,
        meteogram: meteogramHost.current,
        meteogramKey: meteogramKeyHost.current,
        sounding: soundingHost.current,
        soundingHour: soundingHourHost.current,
        soundingReadout: soundingReadoutHost.current,
        soundingKey: soundingKeyHost.current
      }, { frames: series.frames, siteTerrain: series.siteTerrain }, build, opts);
    } else {
      deckRef.current.refresh({ frames: series.frames, siteTerrain: series.siteTerrain }, opts);
    }
  }, [airspace, build, expired, frameId, loadFullHorizon, selectFrame, series, seriesLoading, site?.altitude, siteLat, siteLon, span, timeZone, totalFrames, units, wgTheme]);

  // Dispose deck when build, expiry, or coordinates change
  useEffect(() => () => {
    deckRef.current?.dispose();
    deckRef.current = null;
  }, [build, expired, siteLat, siteLon]);

  // 6. Mount & update Model Comparison table
  const currentModelRef = useRef<ModelId | null>(null);
  currentModelRef.current = build?.manifest.model ?? null;
  const unitsRef = useRef<UnitSystem>(units);
  unitsRef.current = units;
  const buildRef = useRef<PinnedBuild | null>(build);
  buildRef.current = build;

  useEffect(() => {
    const compare = createModelComparison({
      api,
      point: () => pointRef.current,
      builds: () => (buildRef.current && !expiredRef.current ? [buildRef.current] : []),
      units: () => unitsRef.current,
      currentModel: () => currentModelRef.current,
      selectedValidTime: () => requestedRef.current,
      selectModel: model => {
        selectModel(model);
      }
    });
    compareRef.current = compare;
    return () => {
      compare.close();
      compareRef.current = null;
    };
  }, [api, selectModel]);

  useEffect(() => {
    if (!modelsHost.current || siteLat === null || siteLon === null || !visibleDays?.length || expired) return;
    compareRef.current?.show(modelsHost.current, visibleDays, timeZone);
  }, [expired, siteLat, siteLon, timeZone, visibleDays]);

  // Derived point card summary values for the selected hour
  const framesById = useMemo(() => new Map<string, PointFrame>((series?.frames ?? []).map(f => [f.id, f])), [series]);
  const selectedFrame = frameId ? framesById.get(frameId) : undefined;
  const selectedManifestFrame = useMemo(
    () => (build && frameId ? build.manifest.frames.find(f => f.id === frameId) : undefined),
    [build, frameId]
  );
  const validIso = selectedFrame?.validTime ?? selectedManifestFrame?.validTime ?? null;
  useEffect(() => {
    if (!validIso || expired) compareRef.current?.close();
    else compareRef.current?.refresh();
  }, [build, expired, units, validIso]);
  const validMs = validIso ? Date.parse(validIso) : null;
  const cardValues: PointCardValues | null = useMemo(
    () => (selectedFrame && build ? pointCardValues(selectedFrame, build) : null),
    [build, selectedFrame]
  );
  const pointHours: readonly PointHour[] = useMemo(() => {
    if (!series || !build) return [];
    return series.frames.map(frame => ({
      id: frame.id,
      validMs: Date.parse(frame.validTime),
      stars: pointHourStars(frame),
      stepMs: frameStepMs(build.manifest, frame)
    }));
  }, [build, series]);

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
  const daySummaries = useMemo(() => {
    const map = new Map<string, { peak: PointHour['stars']; bestFrameId: string | null; received: number; expected: number }>();
    if (!build) return map;
    for (const [day, date] of dates) {
      map.set(day, { peak: null, bestFrameId: null, received: 0, expected: expectedDaylight(date, build) });
    }
    for (const hour of pointHours) {
      const day = zoneDateKey(hour.validMs, timeZone);
      const cur = map.get(day);
      if (!cur || !dates.get(day)?.daylight(hour.validMs)) continue;
      cur.received++;
      if (typeof hour.stars === 'number' && (typeof cur.peak !== 'number' || hour.stars > cur.peak)) {
        cur.peak = hour.stars;
        if (hour.stars >= 0.5) cur.bestFrameId = hour.id;
      } else if (cur.peak === null && hour.stars === 'hazard') cur.peak = 'hazard';
    }
    return map;
  }, [build, dates, pointHours, timeZone]);
  const activeDayPeakId = activeDayKey ? daySummaries.get(activeDayKey)?.bestFrameId : null;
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

  const boxAirspace = useMemo(() => {
    if (!airspace.length || !selectedFrame) return null;
    return cardAirspace(airspace, frameLimitHour(selectedFrame, series?.siteTerrain), site?.altitude);
  }, [airspace, selectedFrame, series?.siteTerrain, site?.altitude]);

  // Canonical launch path derived from committed state (upgrading @lat,lon once the world index loads, preserving ?t= while loading)
  const canonicalPath = useMemo(() => {
    if (!site || !route.slug) return null;
    const canonicalSlug = worldLoaded ? catalogSlugIndex(catalog)?.slugFor(site) ?? site : route.spot ? site : route.slug;
    return launchPageUrl(canonicalSlug, {
      model: committedModel,
      run: committedRun,
      reference,
      validTime: requestedTime,
      span,
      theme,
      wgTheme
    });
  }, [catalog, committedModel, committedRun, reference, requestedTime, route.slug, route.spot, site, span, theme, wgTheme, worldLoaded]);

  const chartsReady = !!visibleDays?.length;
  useEffect(() => {
    if (chartsReady && content.current) return trackScroll(content.current);
  }, [chartsReady]);

  // Debounced URL sync so scrubbing hours does not hit Safari's replaceState rate limit
  useEffect(() => {
    if (!canonicalPath || expired || offer || requestStatus === 'loading') return;
    const timer = window.setTimeout(() => {
      syncBrowserPath(canonicalPath);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [canonicalPath, expired, offer, requestStatus]);

  const isSaved = site !== null && saved(site);
  useEffect(() => {
    if (isSaved && !Download && packsSupported()) void import('../packs/launch-offline').then(module => setDownload(() => module.LaunchDownload), () => {});
  }, [isSaved, Download]);
  const savedFallback = !online.value ? savedList.map(item =>
    <a key={launchPageUrl(item)} class="launch-btn" href={launchPageUrl(item)}>{item.name}</a>) : null;

  if (siteState === 'loading') {
    const dirUrl = launchDirectoryUrl({ theme, wgTheme });
    return (
      <>
        <nav class="launch-sticky-bar glass" aria-label="Launch controls">
          <div class="launch-sticky-inner">
            <div class="launch-sticky-left">
              <a class="launch-back" href={dirUrl} onClick={event => { if (shouldHandleNav(event)) { event.preventDefault(); onNavigate(dirUrl); } }}>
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
          <button type="button" class="launch-btn" onClick={() => setSiteAttempt(n => n + 1)}>Retry</button>
        </section>
      </main>
    );
  }
  if (siteState === 'missing' || !site) {
    const dirUrl = launchDirectoryUrl({ theme, wgTheme });
    return (
      <main class="launches-main">
        <section class="launch-missing">
          <h1>Launch not found</h1>
          {savedFallback}
          <a class="launch-btn" href={dirUrl} onClick={event => { if (shouldHandleNav(event)) { event.preventDefault(); onNavigate(dirUrl); } }}>Browse launches</a>
        </section>
      </main>
    );
  }

  const displayName = site.english || site.name;
  const subParts = [site.regionEnglish || site.region, site.country, site.altitude ? formatAltitude(site.altitude, units) : null].filter(Boolean);
  const mapHref = mapUrlForLaunch(site, {
    model: committedModel,
    run: committedRun,
    reference,
    validTime: requestedTime,
    theme
  });
  const backUrl = launchDirectoryUrl({ country: site.country, theme, wgTheme });
  const copyLink = () => {
    if (copyBlock) return;
    const shareUrl = canonicalPath ? new URL(canonicalPath, window.location.origin).href : window.location.href;
    if (canonicalPath && !offer && !isSwitching) syncBrowserPath(canonicalPath);
    navigator.clipboard?.writeText(shareUrl).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => { setCopied(false); copyTimerRef.current = null; }, 1800);
    }, () => {});
  };
  const copyLabel = copyBlock || (copied ? 'Link copied' : 'Copy link');
  const climbLabel = formatClimbRate(cardValues?.climbMps ?? null, units).replace('—', '–');
  const windSpd = cardValues?.windMps != null ? displayedWindSpeed(cardValues.windMps, units) : null;
  const windGust = cardValues?.gustMps != null ? displayedGustSpeed(cardValues.gustMps, units) : null;
  const gustWindow = windGust !== null ? gustWindowLabel(cardValues?.gustWindowH) : null;
  const windDir = cardValues?.windFromDeg != null ? compassPoint(cardValues.windFromDeg) : null;
  const windReadout = windSpd === null ? '–' : `${windDir ? `${windDir} ` : ''}${windSpd}${windGust !== null ? ` G${windGust}` : ''} ${windSpeedUnitLabel(units)}${gustWindow ? ` · ${gustWindow}` : ''}`;
  const hour = assessedHourPresentation({
    values: cardValues,
    units,
    sectors: site.wind,
    sectorsEstimated: site.windEstimated,
    suppressAssessment: isSwitching
  });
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
  const offset = offer && requestedTime ? Math.round((Date.parse(offer) - Date.parse(requestedTime)) / 60_000) : 0;
  const hourStamp = validMs !== null ? `${cardWeekday(validMs, timeZone)} ${cardHour(validMs, timeZone)}` : '–';
  const starSwatches = bandSwatches(theme);
  const outside = requestStatus === 'outside';
  const hasForecastError = requestStatus === 'error' || Boolean(requestError);
  const showSeries = !expired && Boolean(series);
  const showLoadingSkeleton = !showSeries && !hasForecastError && (!expired || requestStatus === 'loading');
  const staleAttr = isSwitching ? '' : undefined;
  const errorMessage = requestError ?? (isSwitchError ? `${modelLabel(request.model)} unavailable` : 'Forecast unavailable');

  return (
    <div class="launch-forecast">
      <nav class="launch-sticky-bar glass" aria-label="Launch controls">
        <div class="launch-sticky-inner">
          <div class="launch-sticky-left">
            <a class="launch-back" href={backUrl} onClick={event => { if (shouldHandleNav(event)) { event.preventDefault(); onNavigate(backUrl); } }}>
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
              href={expired ? undefined : mapHref}
              aria-disabled={expired ? 'true' : undefined}
              tabIndex={expired ? -1 : undefined}
              title={expired ? unavailable : 'Open on map'}
              onClick={expired ? event => event.preventDefault() : undefined}
            >
              <Glyph id="map" width={15} height={15} />
              <span>Map</span>
            </a>
          </div>
        </div>
      </nav>

      <main class="launches-main launch-page" ref={content} tabIndex={0} aria-label="Forecast">
        <header class="launch-head">
          <div class="launch-identity-row">
            <div class="launch-identity">
              <h1 class="launches-h1">{displayName}</h1>
              {subParts.length ? <p class="launch-sub">{subParts.join(' · ')}</p> : null}
              <p class="launch-meta" data-stale={staleAttr}>
                {build ? <span>{expired ? `${modelLabel(build.manifest.model)} · ${revoked ? 'Withdrawn' : 'Expired'}` : `${modelLabel(build.manifest.model)} · ${formatRunAge(runCycle(build.manifest), now())}`}</span> : null}
                {daylightStamp ? <span>{daylightStamp}</span> : null}
                {site.ref ? (
                  <a href={`https://www.paraglidingearth.com/?site=${site.ref}`} target="_blank" rel="noopener noreferrer">
                    ParaglidingEarth
                  </a>
                ) : null}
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
                  onChange={event => {
                    selectModel((event.currentTarget as HTMLSelectElement).value as ModelId);
                  }}
                >
                  {modelChoices.map(id => (
                    <option key={id} value={id}>
                      {id === AUTO_MODEL_ID && displayedModel === id && committed?.model === id
                        ? `Auto (${modelLabel(committed.build.manifest.model)})` : modelLabel(id)}
                    </option>
                  ))}
                </select>
              </label>
              <div class="launch-seg" role="group" aria-label="Forecast span">
                <button type="button" class="launch-seg-btn" aria-pressed={span === '1d' ? 'true' : 'false'} aria-keyshortcuts="1" onClick={() => setSpan('1d')}>1d</button>
                <button type="button" class="launch-seg-btn" aria-pressed={span === '3d' ? 'true' : 'false'} aria-keyshortcuts="3" onClick={() => setSpan('3d')}>3d</button>
              </div>
            </div>
          </div>

          {!expired && !offer && !outside ? (
            <section class="launch-summary" aria-label="Selected hour" data-stale={staleAttr}>
              <div class="launch-summary-hero">
                <div class="launch-compass-wrap">
                  <WindRose values={cardValues} units={units} sectors={site.wind} sectorsEstimated={site.windEstimated} hazard={hour.hazard} ariaLabel={hour.ariaLabel} />
                </div>
                <div class="launch-summary-metrics">
                  <div class="launch-summary-hour">
                    <span>{hourStamp}</span>
                    {build?.manifest.source?.forcingModel && validMs != null && selectedFrame ?
                      <ParentCheck request={{ api, child: build, point: site, validMs, cold: loadHeld }} stars={hour.stars} units={units}
                        key={`${build.manifest.buildId}/${site.lat}/${site.lon}/${validMs}`} /> : null}
                    <Verdict stars={hour.stars} />
                    {boxAirspace ? <AirspaceBox airspace={boxAirspace} theme={theme} onOpen={null} /> : null}
                  </div>
                  <div class="launch-kpi-grid">
                    <div class="launch-kpi">
                      <span class="launch-kpi-label">Wind</span>
                      <span class="launch-kpi-val">{windReadout}</span>
                    </div>
                    <div class="launch-kpi">
                      <span class="launch-kpi-label">{cardValues?.cloudBase ? 'Cloud base' : 'Top of lift'}</span>
                      <div class="launch-kpi-val">
                        <Glyph id={cardValues?.cloudBase ? 'cloud-base' : 'tol'} width={12} height={12} />
                        <Ceiling id="launch-terrain" values={cardValues} launch={site.altitude}
                          ground={series?.siteTerrain?.elevationM} units={units} reference={reference} select={setReference} />
                      </div>
                    </div>
                    <div class="launch-kpi">
                      <span class="launch-kpi-label">Peak net</span>
                      <TierPill text={climbLabel} swatch={climbSwatch(cardValues?.climbMps ?? null)} />
                    </div>
                  </div>
                </div>
              </div>
            </section>
          ) : null}
        </header>

        {expired ? (
          <div class="launches-error-row" role="alert">
            <span>{unavailable}{refreshing ? ' · Refreshing…' : isSwitchError ? ` · ${errorMessage}` : ''}</span>
            {isSwitchError ? (
              <button type="button" class="launch-chip" onClick={retryForecast}>Retry</button>
            ) : committedRun || revoked ? (
              <button type="button" class="launch-chip" disabled={refreshing} onClick={() => selectModel(committedModel, revoked ? activeId : undefined)}>Latest</button>
            ) : requestStatus !== 'loading' ? (
              <button type="button" class="launch-chip" onClick={retryForecast}>Reload</button>
            ) : null}
          </div>
        ) : outside ? (
          <div class="launches-error-row" role="status">No forecast available</div>
        ) : hasForecastError ? (
          <div class="launches-error-row" role="alert">
            <span>{errorMessage}</span>
            {savedFallback}
            <button type="button" class="launch-chip" onClick={retryForecast}>Retry</button>
          </div>
        ) : build && update && !isSwitching ? (
          <div class="launches-notice-row" role="status">
            <span>{update} {modelLabel(build.manifest.model)} run</span>
            <button type="button" class="launch-chip" onClick={() => selectModel(committedModel, build.manifest.buildId)}>Update</button>
          </div>
        ) : runFallbackNotice ? (
          <div class="launches-notice-row" role="status">
            <span>{runFallbackNotice}</span>
            <button type="button" class="launch-chip" onClick={() => setRunFallbackNotice(null)}>Dismiss</button>
          </div>
        ) : null}

        {outside ? null : offer && requestedTime ? !expired && (
          <div class="launches-error-row" role="alert">
            <span>{stamp(requestedTime)} unavailable</span>
            <button type="button" class="launch-chip" disabled={requestStatus === 'loading'} onClick={() => {
              setRequestedTime(offer);
              setRequest({ model: committedModel, run: committedRun });
            }}>
              Use {stamp(offer)} · {offset > 0 ? '+' : ''}{offset % 60 ? `${offset} min` : `${offset / 60} h`}
            </button>
            {savedFallback}
          </div>
        ) : <>
        <section class="launch-card-panel launch-wg-panel" inert={isSwitching} aria-labelledby="launch-wg-heading">
          <div class="launch-panel-head">
            <h2 id="launch-wg-heading" class="launch-panel-title">Windgram</h2>
            <div class="launch-panel-tools" ref={windgramTools}>
              {canSnapTol ? (
                <button type="button" class="launch-chip" onClick={() => deckRef.current?.snapToTol()}>↺ TOL</button>
              ) : null}
              <details class="launch-pop launch-key-pop pop">
                <summary class="launch-chip" aria-label="Windgram key">Key</summary>
                <div class="launch-key-body av-windgram-key" ref={windgramKeyHost} />
              </details>
            </div>
          </div>
          {showLoadingSkeleton ? <div class="launch-chart-skeleton" role="status">Loading Windgram…</div> : null}
          <div class="launch-chart-host av-windgram-host" ref={windgramHost} hidden={!showSeries} data-stale={staleAttr} />
        </section>

        <section class="launch-card-panel launch-mg-panel" inert={isSwitching} aria-labelledby="launch-mg-heading">
          <div class="launch-panel-head">
            <h2 id="launch-mg-heading" class="launch-panel-title">Meteogram</h2>
            <div class="launch-panel-tools">
              <details class="launch-pop launch-key-pop pop">
                <summary class="launch-chip" aria-label="Meteogram key">Key</summary>
                <div class="launch-key-body av-windgram-key" ref={meteogramKeyHost} />
              </details>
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
                <span class="launch-sounding-hour" ref={soundingHourHost} />
                <details class="launch-pop launch-key-pop pop">
                  <summary class="launch-chip" aria-label="Sounding key">Key</summary>
                  <div class="launch-key-body av-windgram-key" ref={soundingKeyHost} />
                </details>
              </div>
            </div>
            {showLoadingSkeleton ? <div class="launch-chart-skeleton" role="status">Loading Sounding…</div> : null}
            <div class="launch-chart-host launch-sounding-host" ref={soundingHost} hidden={!showSeries} data-stale={staleAttr} />
            <p class="wg-sounding-read launch-sounding-read" ref={soundingReadoutHost} aria-hidden="true" />
          </section>

          <section class="launch-card-panel launch-models-panel" aria-labelledby="launch-models-heading">
            <div class="launch-panel-head">
              <h2 id="launch-models-heading" class="launch-panel-title">Models</h2>
            </div>
            {!visibleDays?.length || expired ? (
              <div class="launch-chart-skeleton" role="status">
                {expired ? (requestStatus === 'loading' ? 'Loading models…' : unavailable) : hasForecastError ? 'Models unavailable' : 'Loading models…'}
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
                const href = launchPageUrl(slug, {
                  model: committedModel,
                  run: expired ? null : committedRun,
                  reference,
                  validTime: requestedTime,
                  span,
                  theme,
                  wgTheme
                });
                return (
                  <a
                    key={`${hit.lat},${hit.lon}`}
                    class="launch-nearby-chip"
                    href={href}
                    onClick={event => { if (shouldHandleNav(event)) { event.preventDefault(); onNavigate(href); } }}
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
              <Verdict stars={hour.stars} />
              {activeDayPeakId && activeDayPeakId !== frameId ? (
                <button type="button" class="launch-peak-btn" title="Jump to peak hour" onClick={() => selectFrame(activeDayPeakId)}>
                  Peak
                </button>
              ) : null}
            </div>
            <div class="launch-dock-days" role="group" aria-label="Forecast day">
              {availableDays.map(day => {
                const summary = daySummaries.get(day);
                const count = summary && summary.received < summary.expected ? `${summary.received}/${summary.expected}` : null;
                const swatch = summary?.peak ? starSwatch(summary.peak, starSwatches) : undefined;
                const starsNum = typeof summary?.peak === 'number' && summary.peak >= 0.5 ? `${starFigure(summary.peak)}★` : null;
                return (
                  <button
                    key={day}
                    type="button"
                    class="launch-day-btn"
                    data-partial={count ? '' : undefined}
                    title={summary && summary.expected ? `${summary.received}/${summary.expected} frames` : undefined}
                    aria-pressed={day === activeDayKey ? 'true' : 'false'}
                    onClick={() => deckRef.current?.selectDay(day)}
                  >
                    {swatch ? <span class="launch-day-dot" style={{ '--swatch-bg': swatch }} aria-hidden="true" /> : null}
                    <span>{formatShortDayLabel(day)}</span>
                    {starsNum ? <span class="launch-day-stars">{starsNum}</span> : null}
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
