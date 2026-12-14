import '../point/point-card.css';
import {
  ApiClient,
  AUTO_MODEL_ID,
  formatAltitude,
  formatClimbRate,
  formatRunAge,
  frameStepMs,
  isGoneRun,
  pointCardValues,
  pointHourStars,
  PointSeriesController,
  resolveAutoBuild,
  runCycle,
  selectHostFrame,
  setNumberLanguage,
  watchBuildExpiry,
  type GeoPoint,
  type PinnedBuild,
  type PointCardValues,
  type PointFrame,
  type PointSeries,
  type UnitSystem
} from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { sunriseSunsetInRange } from '@av/solar';
import { formatShortDayLabel, type PointViewMode, type WindgramTheme } from '@av/windgram';
import { cardAirspace, frameLimitHour, type ChartAirspace } from '@av/windgram/airspace';
import { mountLaunchDeck, type LaunchDeckController } from '@av/windgram/launch-deck';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AltitudeReference } from '../../layers/registry';
import type { MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import { airspaceAt, UNKNOWN_AIRSPACE } from '../airspace/airspace-query';
import { bandSwatches, starFigure, starSwatch } from '../controls/legend-model';
import { createModelComparison, type ModelComparison } from '../point/model-compare';
import type { PointHour } from '../point/point-session';
import { AirspaceBox, cardHour, cardWeekday, DayStrip, gustWindowLabel, signedAltitude, TierPill, Verdict, WindRose } from '../point/point-widgets';
import { climbSwatch } from '../point/tier-colours';
import { defaultName, type SavedPlace } from '../sites/saved-places';
import { tileKey, type Site, type SiteCatalog } from '../sites/site-catalog';
import { formatAway, nearestSites } from '../sites/site-search';
import { catalogSlugIndex } from '../sites/site-slug';
import { firstVisitTime } from '../timeline/arrival-hour';
import { localTimeFromMs } from '../timeline/day-scale';
import { localMs, nextDay } from '../timeline/hour-scale';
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

const MODEL_LABELS = new Map<string, string>(MODEL_OPTIONS.map(option => [option.modelId, option.label]));

function modelLabel(id: ModelId): string {
  return id === AUTO_MODEL_ID ? 'Auto' : MODEL_LABELS.get(id) ?? id.toUpperCase();
}

function localDayKey(validMs: number, timeZone: string): string {
  return localTimeFromMs(validMs, timeZone)?.day ?? new Date(validMs).toISOString().slice(0, 10);
}

function shouldHandleNav(event: MouseEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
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
  onNavigate,
  now = Date.now
}: LaunchPageProps) {
  const api = useMemo(() => new ApiClient({ baseUrl: apiBaseUrl, now }), [apiBaseUrl, now]);
  const [site, setSite] = useState<Site | null>(null);
  const [siteState, setSiteState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [worldLoaded, setWorldLoaded] = useState(catalog.worldLoaded);
  const [selectedModel, setSelectedModel] = useState<ModelId>(route.model ?? AUTO_MODEL_ID);
  const [pinnedRun, setPinnedRun] = useState<string | null>(route.run);
  const [runFallbackNotice, setRunFallbackNotice] = useState<string | null>(null);
  const [reference, setReference] = useState<AltitudeReference>(route.reference);
  const [span, setSpan] = useState<PointViewMode>(route.span ?? '3d');
  const [catalogModels, setCatalogModels] = useState<readonly CatalogModelEntry[]>([]);
  const [build, setBuild] = useState<PinnedBuild | null>(null);
  const [buildStatus, setBuildStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [expired, setExpired] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [series, setSeries] = useState<PointSeries | null>(null);
  const [totalFrames, setTotalFrames] = useState<number | undefined>(undefined);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [frameId, setFrameId] = useState<string | null>(null);
  const [visibleDays, setVisibleDays] = useState<readonly string[] | null>(null);
  const [airspace, setAirspace] = useState<readonly ChartAirspace[]>([]);
  const [canSnapTol, setCanSnapTol] = useState(false);
  const [hasSounding, setHasSounding] = useState(true);
  const [copied, setCopied] = useState(false);

  const windgramHost = useRef<HTMLDivElement>(null);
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
  const fullHorizonLoaded = useRef(false);
  const spanRef = useRef(span);
  spanRef.current = span;
  const frameIdRef = useRef(frameId);
  frameIdRef.current = frameId;
  const expiredRef = useRef(expired);
  expiredRef.current = expired;
  const pinnedRunRef = useRef(pinnedRun);
  pinnedRunRef.current = pinnedRun;
  const validIsoRef = useRef<string | null>(route.validTime);
  const fallbackRunModelRef = useRef<ModelId | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setNumberLanguage(navigator.language);
  }, []);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  // Sync query-driven view state on Back/Forward navigation on the same slug
  useEffect(() => {
    fallbackRunModelRef.current = null;
    setSelectedModel(route.model ?? AUTO_MODEL_ID);
    setPinnedRun(route.run);
    setRunFallbackNotice(null);
    setReference(route.reference);
    setSpan(route.span ?? '3d');
  }, [route.model, route.reference, route.run, route.span]);

  // Global keyboard shortcuts (`←`/`→` step hour, `1`/`3` switch span)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); if (!expiredRef.current) deckRef.current?.stepHour(-1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); if (!expiredRef.current) deckRef.current?.stepHour(1); }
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
    setSiteState('loading');
    setSite(null);
    setBuild(null);
    setExpired(false);
    setSeries(null);
    setTotalFrames(undefined);
    setFrameId(null);
    setVisibleDays(null);
    setAirspace([]);
    setCanSnapTol(false);
    setHasSounding(true);
    setSeriesError(null);

    const resolve = async () => {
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
      await catalog.loadWorld();
      if (!active) return;
      setWorldLoaded(catalog.worldLoaded);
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
  }, [catalog, route.slug, spotLat, spotLon]);

  // Update document title
  useEffect(() => {
    document.title = site ? `${site.english || site.name} · Windmark` : 'Launches · Windmark';
  }, [site]);

  const siteLat = site?.lat ?? null;
  const siteLon = site?.lon ?? null;

  const timeZone = useMemo(
    () => (siteLat !== null && siteLon !== null ? resolveSiteTimeZone(siteLat, siteLon).timeZone : 'UTC'),
    [siteLat, siteLon]
  );

  // 2. Load catalog models and OpenAIP airspace for the site (keyed on coordinates, not enriched site object)
  useEffect(() => {
    if (siteLat === null || siteLon === null) return;
    const ac = new AbortController();
    api.catalog({ signal: ac.signal }).then(
      models => { if (!ac.signal.aborted) setCatalogModels(models); },
      () => {}
    );
    airspaceAt(siteLat, siteLon).then(
      boxes => { if (!ac.signal.aborted) setAirspace(boxes); },
      () => { if (!ac.signal.aborted) setAirspace([UNKNOWN_AIRSPACE]); }
    );
    return () => ac.abort();
  }, [api, siteLat, siteLon]);

  // 3. Resolve forecast build (Auto or selected model) — keyed on coordinates, not enriched site object
  useEffect(() => {
    if (siteLat === null || siteLon === null) return;
    const ac = new AbortController();
    setBuildStatus('loading');
    setSeriesError(null);
    fullHorizonLoaded.current = false;

    const nowMs = now();
    const targetIso = validIsoRef.current ?? route.validTime ?? firstVisitTime(siteLat, siteLon, timeZone, nowMs);
    const targetMs = targetIso ? Date.parse(targetIso) : nowMs;

    const loadBuild = async () => {
      try {
        let nextBuild: PinnedBuild | null = null;
        let preferredFrameId: string | null = null;
        if (selectedModel === AUTO_MODEL_ID) {
          const picked = await resolveAutoBuild(api, {
            lat: siteLat,
            lon: siteLon,
            validTimeMs: Number.isFinite(targetMs) ? targetMs : undefined,
            layers: ['usable-lift-agl', 'usable-lift-msl'],
            now,
            signal: ac.signal
          });
          if (picked) {
            nextBuild = picked.build;
            preferredFrameId = picked.frame.id;
          }
        } else if (pinnedRun) {
          try {
            nextBuild = await api.run(selectedModel, pinnedRun, { signal: ac.signal });
          } catch (error) {
            if (ac.signal.aborted) return;
            if (isGoneRun(error)) {
              fallbackRunModelRef.current = selectedModel;
              setPinnedRun(null);
              return;
            }
            throw error;
          }
        } else {
          nextBuild = await api.latest(selectedModel, { signal: ac.signal });
        }
        if (ac.signal.aborted) return;
        if (!nextBuild) {
          setBuildStatus('error');
          return;
        }
        const parsedExpiry = Date.parse(nextBuild.manifest.expiresAt);
        const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : nextBuild.expiresAtMs;
        if (expiresAtMs <= now()) {
          setExpired(true);
          setBuildStatus('error');
          return;
        }
        if (fallbackRunModelRef.current === nextBuild.manifest.model) {
          fallbackRunModelRef.current = null;
          setRunFallbackNotice(`Linked ${modelLabel(nextBuild.manifest.model)} run expired — showing latest`);
        }
        const frames = renderedFrames(nextBuild.manifest);
        const pickedFrame = preferredFrameId && frames.some(f => f.id === preferredFrameId)
          ? preferredFrameId
          : selectHostFrame(frames, Number.isFinite(targetMs) ? targetMs : nowMs)?.id ?? nextBuild.manifest.frames[0]?.id ?? null;
        setBuild(nextBuild);
        setFrameId(pickedFrame);
        setExpired(false);
        setBuildStatus('ready');
      } catch {
        if (!ac.signal.aborted) setBuildStatus('error');
      }
    };
    loadBuild();
    return () => ac.abort();
  }, [api, now, pinnedRun, retryCount, route.validTime, selectedModel, siteLat, siteLon, timeZone]);

  // 3b. Watch active build expiry via timer plus visibilitychange, pageshow, and focus resume events
  useEffect(() => {
    if (!build || expired) return;
    const parsedExpiry = Date.parse(build.manifest.expiresAt);
    const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : build.expiresAtMs;
    return watchBuildExpiry(expiresAtMs, () => {
      setExpired(true);
      if (!pinnedRunRef.current) {
        setSeries(null);
        setRetryCount(n => n + 1);
      }
    }, [document, window], now);
  }, [build, expired, now]);

  // 4. Stream point series for the pinned build
  const loadFullHorizon = useMemo(() => () => {
    const ctrl = seriesCtrlRef.current;
    if (!ctrl || !ctrl.current || fullHorizonLoaded.current) return;
    fullHorizonLoaded.current = true;
    void ctrl.load('forecast', frameIdRef.current ?? ctrl.frameId, {
      onLoading: () => setSeriesLoading(true),
      onProgress: (next, total, loading) => {
        setSeries(next);
        setTotalFrames(total);
        setSeriesLoading(loading);
      },
      onError: msg => {
        fullHorizonLoaded.current = false;
        setSeriesError(msg);
        setSeriesLoading(false);
      }
    });
  }, []);

  useEffect(() => {
    if (!build || expired || siteLat === null || siteLon === null) return;
    const ctrl = new PointSeriesController(api);
    seriesCtrlRef.current = ctrl;
    ctrl.open(build, { lat: siteLat, lon: siteLon });
    fullHorizonLoaded.current = false;
    setSeries(null);
    setTotalFrames(undefined);
    setSeriesError(null);
    void ctrl.load('day', frameIdRef.current, {
      onLoading: () => setSeriesLoading(true),
      onProgress: (next, total, loading) => {
        setSeries(next);
        setTotalFrames(total);
        setSeriesLoading(loading);
        if (!loading && spanRef.current === '3d') loadFullHorizon();
      },
      onError: msg => { setSeriesError(msg); setSeriesLoading(false); }
    });
    return () => {
      ctrl.dispose();
      seriesCtrlRef.current = null;
    };
  }, [api, build, expired, loadFullHorizon, retryCount, siteLat, siteLon]);

  // Keep controller prioritized on the currently focused hour
  useEffect(() => {
    seriesCtrlRef.current?.followMapFrame(frameId);
  }, [frameId]);

  // Trigger full horizon if user switches to 3d after day loaded
  useEffect(() => {
    if (span === '3d' && series && !seriesLoading) loadFullHorizon();
  }, [loadFullHorizon, series, seriesLoading, span]);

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
      onFrame: (id: string) => setFrameId(id),
      onViewModeChange: (mode: PointViewMode) => setSpan(mode),
      onRequestFullHorizon: loadFullHorizon,
      onVisibleDaysChange: (days: readonly string[] | null) => setVisibleDays(days),
      onCanSnapToTol: (canSnap: boolean) => setCanSnapTol(canSnap),
      onSoundingAvailable: (available: boolean) => setHasSounding(available)
    } as const;
    if (!deckRef.current) {
      deckRef.current = mountLaunchDeck({
        windgram: windgramHost.current,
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
  }, [airspace, build, expired, frameId, loadFullHorizon, series, seriesLoading, site?.altitude, siteLat, siteLon, span, timeZone, totalFrames, units, wgTheme]);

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
  const pointRef = useRef<GeoPoint | null>(null);
  pointRef.current = siteLat !== null && siteLon !== null ? { lat: siteLat, lon: siteLon } : null;
  const buildRef = useRef<PinnedBuild | null>(build);
  buildRef.current = build;

  useEffect(() => {
    const compare = createModelComparison({
      api,
      point: () => pointRef.current,
      builds: () => (buildRef.current && !expiredRef.current ? [buildRef.current] : []),
      units: () => unitsRef.current,
      currentModel: () => currentModelRef.current,
      selectedValidTime: () => validIsoRef.current,
      selectModel: model => {
        fallbackRunModelRef.current = null;
        setRunFallbackNotice(null);
        setPinnedRun(null);
        setSelectedModel(model);
      }
    });
    compareRef.current = compare;
    return () => {
      compare.close();
      compareRef.current = null;
    };
  }, [api]);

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
  validIsoRef.current = validIso;
  useEffect(() => {
    compareRef.current?.refresh();
  }, [build, units, validIso]);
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

  // Daylight days only (drops night-only partial days like the evening before the first flying day)
  const availableDays = useMemo(() => {
    if (!build) return [];
    const counts = new Map<string, number>();
    for (const frame of build.manifest.frames) {
      const local = localTimeFromMs(Date.parse(frame.validTime), timeZone);
      if (!local) continue;
      if (local.hour >= 7 && local.hour <= 19) counts.set(local.day, (counts.get(local.day) ?? 0) + 1);
    }
    const days = [...counts.entries()].filter(([, n]) => n >= 2).map(([day]) => day);
    if (days.length) return days.slice(0, 7);
    const fallback = new Set<string>();
    for (const frame of build.manifest.frames) fallback.add(localDayKey(Date.parse(frame.validTime), timeZone));
    return [...fallback].slice(0, 7);
  }, [build, timeZone]);

  const activeDayKey = validMs !== null ? localDayKey(validMs, timeZone) : availableDays[0] ?? null;

  // Peak XC star summary per day (for day-chip swatches/badges) and peak hour for the active day
  const daySummaries = useMemo(() => {
    const map = new Map<string, { peak: PointHour['stars'] | null; bestFrameId: string | null; bestStars: number }>();
    for (const hour of pointHours) {
      const local = localTimeFromMs(hour.validMs, timeZone);
      if (!local || local.hour < 6 || local.hour > 21) continue;
      const cur = map.get(local.day) ?? { peak: null, bestFrameId: null, bestStars: -1 };
      const score = typeof hour.stars === 'number' ? hour.stars : hour.stars === 'hazard' ? -0.5 : -1;
      if (score > cur.bestStars) {
        cur.bestStars = score;
        cur.peak = hour.stars;
        cur.bestFrameId = hour.id;
      }
      map.set(local.day, cur);
    }
    return map;
  }, [pointHours, timeZone]);

  const activeDayPeakId = activeDayKey ? daySummaries.get(activeDayKey)?.bestFrameId ?? null : null;

  // Sunrise / sunset for the active day at the launch
  const daylightStamp = useMemo(() => {
    if (siteLat === null || siteLon === null || !activeDayKey) return null;
    const sun = sunriseSunsetInRange(siteLat, siteLon, localMs(activeDayKey, 0, timeZone), localMs(nextDay(activeDayKey), 0, timeZone));
    if (!sun) return null;
    return `☀ ${cardHour(sun.sunrise, timeZone)}–${cardHour(sun.sunset, timeZone)}`;
  }, [activeDayKey, siteLat, siteLon, timeZone]);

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
    const box = cardAirspace(airspace, frameLimitHour(selectedFrame, series?.siteTerrain), site?.altitude);
    return box && !box.unknown ? box : null;
  }, [airspace, selectedFrame, series?.siteTerrain, site?.altitude]);

  // Debounced URL sync (upgrading @lat,lon to its canonical slug once the world index loads, preserving ?t= while loading)
  useEffect(() => {
    if (!site || !route.slug || expired) return;
    const timer = window.setTimeout(() => {
      const canonicalSlug = worldLoaded ? catalogSlugIndex(catalog)?.slugFor(site) ?? site : route.spot ? site : route.slug!;
      const nextUrl = launchPageUrl(canonicalSlug, {
        model: selectedModel,
        run: pinnedRun,
        reference,
        validTime: validIso ?? route.validTime,
        span,
        theme,
        wgTheme,
        units
      });
      if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
        try { window.history.replaceState(null, '', nextUrl); } catch { /* Safari rate limit */ }
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [catalog, expired, pinnedRun, reference, route.slug, route.spot, route.validTime, selectedModel, site, span, theme, units, validIso, wgTheme, worldLoaded]);

  if (siteState === 'loading') {
    const dirUrl = launchDirectoryUrl({ theme, wgTheme, units });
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
  if (siteState === 'missing' || !site) {
    const dirUrl = launchDirectoryUrl({ theme, wgTheme, units });
    return (
      <main class="launches-main">
        <section class="launch-missing">
          <h1>Launch not found</h1>
          <a class="launch-btn" href={dirUrl} onClick={event => { if (shouldHandleNav(event)) { event.preventDefault(); onNavigate(dirUrl); } }}>Browse launches</a>
        </section>
      </main>
    );
  }

  // `savedList` prop ensures reactive updates when the user toggles the star
  const isSaved = savedList.length >= 0 && saved(site);
  const displayName = site.english || site.name;
  const subParts = [site.regionEnglish || site.region, site.country, site.altitude ? formatAltitude(site.altitude, units) : null].filter(Boolean);
  const mapHref = mapUrlForLaunch(site, {
    model: selectedModel,
    run: pinnedRun,
    reference,
    validTime: validIso ?? route.validTime ?? undefined,
    theme,
    units
  });
  const backUrl = launchDirectoryUrl({ country: site.country, theme, wgTheme, units });
  const copyLink = () => {
    if (expired) return;
    navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => { setCopied(false); copyTimerRef.current = null; }, 1800);
    }, () => {});
  };
  const refTag = reference === 'msl' ? 'MSL' : 'AGL';
  const ceilingMetres = reference === 'msl' ? cardValues?.liftMslM ?? null : cardValues?.liftAglM ?? null;
  const ceilingLabel = cardValues?.noLift
    ? `0 ${units === 'imperial' ? 'ft' : 'm'} ${refTag}`
    : ceilingMetres === null
      ? '–'
      : `${signedAltitude(ceilingMetres, units)} ${refTag}`;
  const climbLabel = formatClimbRate(cardValues?.climbMps ?? null, units).replace('—', '–');
  const windSpd = cardValues?.windMps != null ? displayedWindSpeed(cardValues.windMps, units) : null;
  const windGust = cardValues?.gustMps != null ? displayedGustSpeed(cardValues.gustMps, units) : null;
  const gustWindow = windGust !== null ? gustWindowLabel(cardValues?.gustWindowH) : null;
  const windDir = cardValues?.windFromDeg != null ? compassPoint(cardValues.windFromDeg) : null;
  const windReadout = windSpd === null ? '–' : `${windDir ? `${windDir} ` : ''}${windSpd}${windGust !== null ? ` G${windGust}` : ''} ${windSpeedUnitLabel(units)}${gustWindow ? ` · ${gustWindow}` : ''}`;
  const hazard = cardValues?.stars?.status === 'hazard';
  const coveringModels = catalogModels
    .filter(entry => entry.available && (!entry.bounds || withinGeographicBounds(site.lat, site.lon, entry.bounds)))
    .map(entry => entry.model);
  if (build && !coveringModels.includes(build.manifest.model)) coveringModels.push(build.manifest.model);
  const modelChoices: ModelId[] = [AUTO_MODEL_ID, ...coveringModels];
  const hourStamp = validMs !== null ? `${cardWeekday(validMs, timeZone)} ${cardHour(validMs, timeZone)}` : '–';
  const starSwatches = bandSwatches('star-rating', theme);
  const hasForecastError = buildStatus === 'error' || Boolean(seriesError);
  const showSeries = !expired && Boolean(series);
  const showLoadingSkeleton = !showSeries && !hasForecastError && (!expired || buildStatus === 'loading');

  return (
    <>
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
              onClick={() => onToggleSaved({ name: displayName, lat: site.lat, lon: site.lon, ...(site.own ? { own: true as const } : {}) })}
            >
              <Glyph id={isSaved ? 'star' : 'star-outline'} width={15} height={15} />
            </button>
            <button
              type="button"
              class="launch-icon-btn"
              disabled={expired}
              aria-label={expired ? 'Forecast expired' : copied ? 'Link copied' : 'Copy link'}
              title={expired ? 'Forecast expired' : copied ? 'Link copied' : 'Copy link'}
              onClick={copyLink}
            >
              <Glyph id={copied && !expired ? 'check' : 'copy'} width={15} height={15} />
            </button>
            <span class="sr-only" role="status">{copied && !expired ? 'Link copied' : ''}</span>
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
              title={expired ? 'Forecast expired' : 'Open on map'}
              onClick={expired ? event => event.preventDefault() : undefined}
            >
              <Glyph id="map" width={15} height={15} />
              <span>Map</span>
            </a>
          </div>
        </div>
      </nav>

      <main class="launches-main launch-page">
        <header class="launch-head">
          <div class="launch-identity-row">
            <div class="launch-identity">
              <h1 class="launches-h1">{displayName}</h1>
              {subParts.length ? <p class="launch-sub">{subParts.join(' · ')}</p> : null}
              <p class="launch-meta">
                {build ? <span>{expired ? `${modelLabel(build.manifest.model)} · Expired` : `${modelLabel(build.manifest.model)} · ${formatRunAge(runCycle(build.manifest), now())}`}</span> : null}
                {daylightStamp ? <span>{daylightStamp}</span> : null}
                {site.ref ? (
                  <a href={`https://www.paraglidingearth.com/?site=${site.ref}`} target="_blank" rel="noopener noreferrer">
                    ParaglidingEarth
                  </a>
                ) : null}
              </p>
            </div>

            <div class="launch-primary-controls">
              <label class="launch-control">
                <span class="sr-only">Model</span>
                <select
                  class="launches-select"
                  aria-label="Forecast model"
                  value={selectedModel}
                  onChange={event => {
                    fallbackRunModelRef.current = null;
                    setRunFallbackNotice(null);
                    setPinnedRun(null);
                    setSelectedModel((event.currentTarget as HTMLSelectElement).value as ModelId);
                  }}
                >
                  {modelChoices.map(id => (
                    <option key={id} value={id}>
                      {id === AUTO_MODEL_ID && build ? `Auto (${modelLabel(build.manifest.model)})` : modelLabel(id)}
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

          {!expired ? (
            <section class="launch-summary" aria-label="Selected hour">
              <div class="launch-summary-hero">
                <div class="launch-compass-wrap">
                  <WindRose values={cardValues} units={units} sectors={site.wind} sectorsEstimated={site.windEstimated} hazard={hazard} />
                </div>
                <div class="launch-summary-metrics">
                  <div class="launch-summary-hour">
                    <span>{hourStamp}</span>
                    <Verdict stars={cardValues?.stars} />
                    {boxAirspace ? <AirspaceBox airspace={boxAirspace} theme={theme} onOpen={null} /> : null}
                  </div>
                  <div class="launch-kpi-grid">
                    <div class="launch-kpi">
                      <span class="launch-kpi-label">Wind</span>
                      <span class="launch-kpi-val">{windReadout}</span>
                    </div>
                    <div class="launch-kpi">
                      <span class="launch-kpi-label">{cardValues?.cloudBase ? 'Cloud base' : 'Top of lift'}</span>
                      <span class="launch-kpi-val">
                        <Glyph id={cardValues?.cloudBase ? 'cloud-base' : 'tol'} width={12} height={12} />
                        <span>{ceilingLabel}</span>
                      </span>
                    </div>
                    <div class="launch-kpi">
                      <span class="launch-kpi-label">Climb</span>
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
            <span>{buildStatus === 'loading' ? 'Forecast expired · Refreshing…' : 'Forecast expired'}</span>
            {pinnedRun ? (
              <button type="button" class="launch-chip" onClick={() => setPinnedRun(null)}>Latest</button>
            ) : buildStatus !== 'loading' ? (
              <button type="button" class="launch-chip" onClick={() => setRetryCount(n => n + 1)}>Reload</button>
            ) : null}
          </div>
        ) : hasForecastError ? (
          <div class="launches-error-row" role="alert">
            <span>{seriesError ?? 'Forecast unavailable'}</span>
            <button type="button" class="launch-chip" onClick={() => setRetryCount(n => n + 1)}>Retry</button>
          </div>
        ) : runFallbackNotice ? (
          <div class="launches-notice-row" role="status">
            <span>{runFallbackNotice}</span>
            <button type="button" class="launch-chip" onClick={() => setRunFallbackNotice(null)}>Dismiss</button>
          </div>
        ) : null}

        <section class="launch-card-panel launch-wg-panel" aria-labelledby="launch-wg-heading">
          <div class="launch-panel-head">
            <h2 id="launch-wg-heading" class="launch-panel-title">Windgram</h2>
            <div class="launch-panel-tools">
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
          <div class="launch-chart-host av-windgram-host" ref={windgramHost} hidden={!showSeries} />
        </section>

        <section class="launch-card-panel launch-mg-panel" aria-labelledby="launch-mg-heading">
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
          <div class="launch-chart-host av-windgram-meteogram" role="region" aria-label="Meteogram" tabIndex={0} ref={meteogramHost} hidden={!showSeries} />
        </section>

        <div class="launch-lower-grid">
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
            <div class="launch-chart-host launch-sounding-host" ref={soundingHost} hidden={!showSeries} />
            <p class="wg-sounding-read launch-sounding-read" ref={soundingReadoutHost} aria-hidden="true" />
          </section>

          <section class="launch-card-panel launch-models-panel" aria-labelledby="launch-models-heading">
            <div class="launch-panel-head">
              <h2 id="launch-models-heading" class="launch-panel-title">Models</h2>
            </div>
            {!visibleDays?.length || expired ? (
              <div class="launch-chart-skeleton" role="status">
                {expired ? (buildStatus === 'loading' ? 'Loading models…' : 'Forecast expired') : hasForecastError ? 'Models unavailable' : 'Loading models…'}
              </div>
            ) : null}
            <div class="launch-models-host" ref={modelsHost} hidden={!visibleDays?.length || expired} />
          </section>
        </div>

        {nearbyLaunches.length > 0 ? (
          <section class="launch-card-panel" aria-labelledby="launch-nearby-heading">
            <div class="launch-panel-head">
              <h2 id="launch-nearby-heading" class="launch-panel-title">Nearby launches</h2>
            </div>
            <div class="launch-nearby-grid">
              {nearbyLaunches.map(({ hit, slug }) => {
                const href = launchPageUrl(slug, {
                  model: selectedModel,
                  run: pinnedRun,
                  reference,
                  validTime: validIso ?? route.validTime,
                  span,
                  theme,
                  wgTheme,
                  units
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
        <aside class="launch-time-dock glass" aria-label="Forecast time">
          <div class="launch-dock-top">
            <div class="launch-dock-now">
              <span class="launch-dock-hour">{hourStamp}</span>
              <Verdict stars={cardValues?.stars} />
              {activeDayPeakId && activeDayPeakId !== frameId ? (
                <button type="button" class="launch-peak-btn" title="Jump to peak hour" onClick={() => setFrameId(activeDayPeakId)}>
                  Peak
                </button>
              ) : null}
            </div>
            <div class="launch-dock-days" role="group" aria-label="Forecast day">
              {availableDays.map(day => {
                const summary = daySummaries.get(day);
                const swatch = summary?.peak ? starSwatch(summary.peak, starSwatches) : undefined;
                const starsNum = typeof summary?.peak === 'number' && summary.peak >= 0.5 ? `${starFigure(summary.peak)}★` : null;
                return (
                  <button
                    key={day}
                    type="button"
                    class="launch-day-btn"
                    aria-pressed={day === activeDayKey ? 'true' : 'false'}
                    onClick={() => deckRef.current?.selectDay(day)}
                  >
                    {swatch ? <span class="launch-day-dot" style={{ '--swatch-bg': swatch }} aria-hidden="true" /> : null}
                    <span>{formatShortDayLabel(day)}</span>
                    {starsNum ? <span class="launch-day-stars">{starsNum}</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
          {validMs !== null && pointHours.length > 0 ? (
            <div class="launch-dock-track">
              <DayStrip hours={pointHours} validMs={validMs} timeZone={timeZone} theme={theme} onHour={id => setFrameId(id)} />
            </div>
          ) : null}
        </aside>
      ) : null}
    </>
  );
}
