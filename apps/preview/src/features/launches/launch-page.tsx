import '../point/point-card.css';
import {
  AUTO_MODEL_ID,
  formatAltitude,
  formatClimbRate,
  formatRunAge,
  pointCardValues,
  pointHourStars,
  PointSeriesController,
  resolveAutoBuild,
  selectHostFrame,
  type ApiClient,
  type GeoPoint,
  type PinnedBuild,
  type PointCardValues,
  type PointFrame,
  type PointSeries,
  type UnitSystem
} from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { sunriseSunsetInRange } from '@av/solar';
import { formatShortDayLabel, type PointViewMode, type WindgramTheme } from '@av/windgram';
import { cardAirspace, frameLimitHour, type ChartAirspace } from '@av/windgram/airspace';
import { mountLaunchDeck, type LaunchDeckController } from '@av/windgram/launch-deck';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AltitudeReference } from '../../layers/registry';
import { THEME_OPTIONS, type MapTheme } from '../../themes/registry';
import { CHART_THEMES } from '../../themes/windgram';
import { Glyph } from '../../ui/glyphs';
import { airspaceAt, UNKNOWN_AIRSPACE } from '../airspace/airspace-query';
import { bandSwatches, starFigure, starSwatch } from '../controls/legend-model';
import { createModelComparison, type ModelComparison } from '../point/model-compare';
import type { PointHour } from '../point/point-session';
import { AirspaceBox, cardHour, cardWeekday, DayStrip, signedAltitude, TierPill, Verdict, WindRose } from '../point/point-widgets';
import { climbSwatch } from '../point/tier-colours';
import { defaultName, type SavedPlace } from '../sites/saved-places';
import { tileKey, type Site, type SiteCatalog } from '../sites/site-catalog';
import { formatAway, nearestSites } from '../sites/site-search';
import { firstVisitTime } from '../timeline/arrival-hour';
import { localTimeFromMs } from '../timeline/day-scale';
import { localMs, nextDay } from '../timeline/hour-scale';
import { launchDirectoryUrl, launchPageUrl, mapUrlForLaunch, type LaunchRoute } from './launch-route';

export interface LaunchPageProps {
  readonly route: LaunchRoute;
  readonly api: ApiClient;
  readonly catalog: SiteCatalog;
  readonly saved: (point: GeoPoint) => boolean;
  readonly onToggleSaved: (place: SavedPlace) => void;
  readonly theme: MapTheme;
  readonly wgTheme: WindgramTheme;
  readonly units: UnitSystem;
  readonly onThemeChange: (theme: MapTheme) => void;
  readonly onWgThemeChange: (theme: WindgramTheme) => void;
  readonly onUnitsChange: (units: UnitSystem) => void;
  readonly onNavigate: (url: string) => void;
}

const MODEL_LABELS = new Map<string, string>(MODEL_OPTIONS.map(option => [option.modelId, option.label]));

function modelLabel(id: ModelId): string {
  return id === AUTO_MODEL_ID ? 'Auto' : MODEL_LABELS.get(id) ?? id.toUpperCase();
}

function localDayKey(validMs: number, timeZone: string): string {
  return localTimeFromMs(validMs, timeZone)?.day ?? new Date(validMs).toISOString().slice(0, 10);
}

export function LaunchPage({
  route,
  api,
  catalog,
  saved,
  onToggleSaved,
  theme,
  wgTheme,
  units,
  onThemeChange,
  onWgThemeChange,
  onUnitsChange,
  onNavigate
}: LaunchPageProps) {
  const [site, setSite] = useState<Site | null>(null);
  const [siteState, setSiteState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [selectedModel, setSelectedModel] = useState<ModelId>(route.model ?? AUTO_MODEL_ID);
  const [reference] = useState<AltitudeReference>(route.reference);
  const [span, setSpan] = useState<PointViewMode>(route.span ?? '3d');
  const [catalogModels, setCatalogModels] = useState<readonly CatalogModelEntry[]>([]);
  const [build, setBuild] = useState<PinnedBuild | null>(null);
  const [buildStatus, setBuildStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [series, setSeries] = useState<PointSeries | null>(null);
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

  // Close open `<details>` popovers on Escape or outside click, and support keyboard hour/day/span shortcuts
  useEffect(() => {
    const closeAll = (except?: Element | null) => {
      document.querySelectorAll<HTMLDetailsElement>('details.launch-pop[open]').forEach(el => {
        if (!except || !el.contains(except)) el.open = false;
      });
    };
    const onPointerDown = (event: PointerEvent) => closeAll(event.target as Element | null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { closeAll(); return; }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); deckRef.current?.stepHour(-1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); deckRef.current?.stepHour(1); }
      else if (event.key === '1') setSpan('1d');
      else if (event.key === '3') setSpan('3d');
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // 1. Resolve launch from slug or @lat,lon
  useEffect(() => {
    let active = true;
    setSiteState('loading');
    setSite(null);
    setBuild(null);
    setSeries(null);
    setFrameId(null);

    const resolve = async () => {
      if (route.spot) {
        const spot = route.spot;
        await catalog.loadTile(tileKey(spot.lat, spot.lon));
        if (!active) return;
        const found = catalog.at(spot) ?? { name: defaultName(spot), lat: spot.lat, lon: spot.lon, own: true as const };
        setSite(found);
        setSiteState('ready');
        if (!catalog.worldLoaded) {
          catalog.loadWorld().then(() => {
            if (!active) return;
            const enriched = catalog.at(spot);
            if (enriched) setSite(enriched);
          });
        }
        return;
      }
      await catalog.loadWorld();
      if (!active) return;
      const found = route.slug ? catalog.slugIndex()?.find(route.slug) ?? null : null;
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
  }, [catalog, route.slug, route.spot]);

  // Update document title
  useEffect(() => {
    document.title = site ? `${site.english || site.name} · Windmark` : 'Launches · Windmark';
  }, [site]);

  const timeZone = useMemo(
    () => (site ? resolveSiteTimeZone(site.lat, site.lon).timeZone : 'UTC'),
    [site]
  );

  // 2. Load catalog models and OpenAIP airspace for the site
  useEffect(() => {
    if (!site) return;
    const ac = new AbortController();
    api.catalog({ signal: ac.signal }).then(setCatalogModels, () => {});
    airspaceAt(site.lat, site.lon).then(setAirspace, () => setAirspace([UNKNOWN_AIRSPACE]));
    return () => ac.abort();
  }, [api, site]);

  // 3. Resolve forecast build (Auto or selected model)
  useEffect(() => {
    if (!site) return;
    const ac = new AbortController();
    setBuildStatus('loading');
    setSeriesError(null);
    fullHorizonLoaded.current = false;

    const nowMs = Date.now();
    const targetIso = route.validTime ?? firstVisitTime(site.lat, site.lon, timeZone, nowMs);
    const targetMs = targetIso ? Date.parse(targetIso) : nowMs;

    const loadBuild = async () => {
      try {
        let nextBuild: PinnedBuild | null = null;
        let preferredFrameId: string | null = null;
        if (selectedModel === AUTO_MODEL_ID) {
          const picked = await resolveAutoBuild(api, {
            lat: site.lat,
            lon: site.lon,
            validTimeMs: Number.isFinite(targetMs) ? targetMs : undefined,
            layers: ['usable-lift-agl', 'usable-lift-msl'],
            signal: ac.signal
          });
          if (picked) {
            nextBuild = picked.build;
            preferredFrameId = picked.frame.id;
          }
        } else {
          nextBuild = await api.latest(selectedModel, { signal: ac.signal });
        }
        if (ac.signal.aborted) return;
        if (!nextBuild) {
          setBuildStatus('error');
          return;
        }
        const frames = renderedFrames(nextBuild.manifest);
        const pickedFrame = preferredFrameId && frames.some(f => f.id === preferredFrameId)
          ? preferredFrameId
          : selectHostFrame(frames, Number.isFinite(targetMs) ? targetMs : nowMs)?.id ?? nextBuild.manifest.frames[0]?.id ?? null;
        setBuild(nextBuild);
        setFrameId(prev => (prev && nextBuild!.manifest.frames.some(f => f.id === prev) ? prev : pickedFrame));
        setBuildStatus('ready');
      } catch {
        if (!ac.signal.aborted) setBuildStatus('error');
      }
    };
    loadBuild();
    return () => ac.abort();
  }, [api, route.validTime, selectedModel, site, timeZone]);

  // 4. Stream point series for the pinned build
  const loadFullHorizon = useMemo(() => () => {
    const ctrl = seriesCtrlRef.current;
    if (!ctrl || !ctrl.current || fullHorizonLoaded.current) return;
    fullHorizonLoaded.current = true;
    void ctrl.load('forecast', ctrl.frameId, {
      onLoading: () => setSeriesLoading(true),
      onProgress: (next, _total, loading) => { setSeries(next); setSeriesLoading(loading); },
      onError: msg => { setSeriesError(msg); setSeriesLoading(false); }
    });
  }, []);

  useEffect(() => {
    if (!build || !site) return;
    const ctrl = new PointSeriesController(api);
    seriesCtrlRef.current = ctrl;
    ctrl.open(build, { lat: site.lat, lon: site.lon });
    fullHorizonLoaded.current = false;
    setSeries(null);
    setSeriesError(null);
    void ctrl.load('day', frameId, {
      onLoading: () => setSeriesLoading(true),
      onProgress: (next, _total, loading) => {
        setSeries(next);
        setSeriesLoading(loading);
        if (!loading && span === '3d') loadFullHorizon();
      },
      onError: msg => { setSeriesError(msg); setSeriesLoading(false); }
    });
    return () => {
      ctrl.dispose();
      seriesCtrlRef.current = null;
    };
    // Intentionally keyed on build + site identity; frameId changes do not restart series stream.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, build, site?.lat, site?.lon]);

  // Trigger full horizon if user switches to 3d after day loaded
  useEffect(() => {
    if (span === '3d' && series && !seriesLoading) loadFullHorizon();
  }, [loadFullHorizon, series, seriesLoading, span]);

  // 5. Mount & refresh the synchronized Windgram + Meteogram + Skew-T deck
  useEffect(() => {
    if (!build || !site || !series || !windgramHost.current || !meteogramHost.current || !soundingHost.current) return;
    const opts = {
      point: { lat: site.lat, lon: site.lon },
      frameId,
      unitSystem: units,
      theme: wgTheme,
      timeZone,
      launchM: site.altitude ?? null,
      airspace,
      totalFrames: build.manifest.frames.length,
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
  }, [airspace, build, frameId, loadFullHorizon, series, seriesLoading, site, span, timeZone, units, wgTheme]);

  // Dispose deck when build or site changes
  useEffect(() => () => {
    deckRef.current?.dispose();
    deckRef.current = null;
  }, [build, site?.lat, site?.lon]);

  // 6. Mount & update Model Comparison table
  const currentModelRef = useRef<ModelId | null>(null);
  currentModelRef.current = build?.manifest.model ?? null;
  const unitsRef = useRef<UnitSystem>(units);
  unitsRef.current = units;
  const siteRef = useRef<Site | null>(site);
  siteRef.current = site;
  const buildRef = useRef<PinnedBuild | null>(build);
  buildRef.current = build;

  useEffect(() => {
    const compare = createModelComparison({
      api,
      point: () => (siteRef.current ? { lat: siteRef.current.lat, lon: siteRef.current.lon } : null),
      builds: () => (buildRef.current ? [buildRef.current] : []),
      units: () => unitsRef.current,
      currentModel: () => currentModelRef.current,
      selectModel: model => setSelectedModel(model)
    });
    compareRef.current = compare;
    return () => {
      compare.close();
      compareRef.current = null;
    };
  }, [api]);

  useEffect(() => {
    if (!modelsHost.current || !site || !visibleDays?.length) return;
    compareRef.current?.show(modelsHost.current, visibleDays, timeZone);
  }, [site, timeZone, visibleDays]);

  useEffect(() => {
    compareRef.current?.refresh();
  }, [build, units]);

  // Derived point card summary values for the selected hour
  const framesById = useMemo(() => new Map<string, PointFrame>((series?.frames ?? []).map(f => [f.id, f])), [series]);
  const selectedFrame = frameId ? framesById.get(frameId) : undefined;
  const selectedManifestFrame = useMemo(
    () => (build && frameId ? build.manifest.frames.find(f => f.id === frameId) : undefined),
    [build, frameId]
  );
  const validIso = selectedFrame?.validTime ?? selectedManifestFrame?.validTime ?? null;
  const validMs = validIso ? Date.parse(validIso) : null;
  const cardValues: PointCardValues | null = useMemo(
    () => (selectedFrame && build ? pointCardValues(selectedFrame, build) : null),
    [build, selectedFrame]
  );
  const pointHours: readonly PointHour[] = useMemo(() => {
    if (!series) return [];
    return series.frames.map(frame => ({
      id: frame.id,
      validMs: Date.parse(frame.validTime),
      stars: pointHourStars(frame)
    }));
  }, [series]);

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
    if (!site || !activeDayKey) return null;
    const sun = sunriseSunsetInRange(site.lat, site.lon, localMs(activeDayKey, 0, timeZone), localMs(nextDay(activeDayKey), 0, timeZone));
    if (!sun) return null;
    return `☀ ${cardHour(sun.sunrise, timeZone)}–${cardHour(sun.sunset, timeZone)}`;
  }, [activeDayKey, site, timeZone]);

  // Nearest other named launches within 60 km for 1-click aspect switching
  const nearbyLaunches = useMemo(() => {
    if (!site || !catalog.worldLoaded) return [];
    const slugIdx = catalog.slugIndex();
    return nearestSites(catalog.named(), site, 6, 60_000, candidate => Math.abs(candidate.lat - site.lat) > 1e-4 || Math.abs(candidate.lon - site.lon) > 1e-4)
      .slice(0, 5)
      .map(hit => ({ hit, slug: slugIdx?.slugFor(hit) ?? hit }));
  }, [catalog, site]);

  const boxAirspace = useMemo(() => {
    if (!airspace.length || !selectedFrame) return null;
    const box = cardAirspace(airspace, frameLimitHour(selectedFrame, series?.siteTerrain), site?.altitude);
    return box && !box.unknown ? box : null;
  }, [airspace, selectedFrame, series?.siteTerrain, site?.altitude]);

  // Keep URL query synchronized with user choices (upgrading @lat,lon to its canonical slug once the world index loads)
  useEffect(() => {
    if (!site || !route.slug) return;
    const canonicalSlug = catalog.worldLoaded ? catalog.slugIndex()?.slugFor(site) ?? site : route.spot ? site : route.slug;
    const nextUrl = launchPageUrl(canonicalSlug, {
      model: selectedModel,
      reference,
      validTime: validIso,
      span,
      theme,
      wgTheme,
      units
    });
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, [catalog, reference, route.slug, route.spot, selectedModel, site, span, theme, units, validIso, wgTheme]);

  if (siteState === 'loading') {
    return <main class="launches-main"><p class="launches-status" role="status">Loading launch…</p></main>;
  }
  if (siteState === 'missing' || !site) {
    const dirUrl = launchDirectoryUrl({ theme, wgTheme, units });
    return (
      <main class="launches-main">
        <section class="launch-missing">
          <h1>Launch not found</h1>
          <a class="launch-btn" href={dirUrl} onClick={event => { event.preventDefault(); onNavigate(dirUrl); }}>Browse launches</a>
        </section>
      </main>
    );
  }

  const isSaved = saved(site);
  const displayName = site.english || site.name;
  const subParts = [site.regionEnglish || site.region, site.country, site.altitude ? formatAltitude(site.altitude, units) : null].filter(Boolean);
  const mapHref = mapUrlForLaunch(site, {
    model: selectedModel,
    reference,
    validTime: validIso ?? undefined,
    theme,
    units
  });
  const backUrl = launchDirectoryUrl({ country: site.country, theme, wgTheme, units });
  const copyLink = () => {
    navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }, () => {});
  };
  const ceilingMetres = reference === 'msl' ? cardValues?.liftMslM ?? null : cardValues?.liftAglM ?? null;
  const ceilingLabel = ceilingMetres === null ? '–' : signedAltitude(ceilingMetres, units);
  const climbLabel = formatClimbRate(cardValues?.climbMps ?? null, units).replace('—', '–');
  const windSpd = cardValues?.windMps != null ? displayedWindSpeed(cardValues.windMps, units) : null;
  const windGust = cardValues?.gustMps != null ? displayedGustSpeed(cardValues.gustMps, units) : null;
  const windDir = cardValues?.windFromDeg != null ? compassPoint(cardValues.windFromDeg) : null;
  const windReadout = windSpd === null ? '–' : `${windDir ? `${windDir} ` : ''}${windSpd}${windGust !== null ? ` G${windGust}` : ''} ${windSpeedUnitLabel(units)}`;
  const hazard = cardValues?.stars?.status === 'hazard';
  const coveringModels = catalogModels
    .filter(entry => entry.available && (!entry.bounds || withinGeographicBounds(site.lat, site.lon, entry.bounds)))
    .map(entry => entry.model);
  if (build && !coveringModels.includes(build.manifest.model)) coveringModels.push(build.manifest.model);
  const modelChoices: ModelId[] = [AUTO_MODEL_ID, ...coveringModels];
  const hourStamp = validMs !== null ? `${cardWeekday(validMs, timeZone)} ${cardHour(validMs, timeZone)}` : '–';
  const starSwatches = bandSwatches('star-rating', theme);
  const stepDay = (delta: -1 | 1) => {
    if (!activeDayKey || availableDays.length < 2) return;
    const idx = availableDays.indexOf(activeDayKey);
    const next = availableDays[idx + delta];
    if (next) deckRef.current?.selectDay(next);
  };

  return (
    <>
      <nav class="launch-sticky-bar glass" aria-label="Launch controls">
        <div class="launch-sticky-inner">
          <div class="launch-sticky-left">
            <a class="launch-back" href={backUrl} onClick={event => { if (!event.metaKey && !event.ctrlKey) { event.preventDefault(); onNavigate(backUrl); } }}>
              <span>← Launches</span>
            </a>
            <span class="launch-sticky-sep" aria-hidden="true">/</span>
            <span class="launch-sticky-name">{displayName}</span>
          </div>

          <div class="launch-sticky-center">
            <button type="button" class="launch-step-btn" aria-label="Previous hour" title="Previous hour" onClick={() => deckRef.current?.stepHour(-1)}>‹</button>
            <span class="launch-sticky-hour">{hourStamp}</span>
            <button type="button" class="launch-step-btn" aria-label="Next hour" title="Next hour" onClick={() => deckRef.current?.stepHour(1)}>›</button>
            <Verdict stars={cardValues?.stars} />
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
            <button type="button" class="launch-icon-btn" aria-label="Copy link" title="Copy link" onClick={copyLink}>
              <Glyph id={copied ? 'check' : 'copy'} width={15} height={15} />
            </button>
            <details class="launch-pop launch-display-pop pop">
              <summary class="launch-icon-btn" aria-label="Display settings" title="Display settings">
                <Glyph id="ellipsis" width={16} height={16} />
              </summary>
              <div class="launch-display-body pop-body">
                <div class="launch-display-row">
                  <span class="launch-display-label">Units</span>
                  <div class="launch-seg" role="group" aria-label="Units">
                    <button type="button" class="launch-seg-btn" aria-pressed={units === 'metric' ? 'true' : 'false'} onClick={() => onUnitsChange('metric')}>km</button>
                    <button type="button" class="launch-seg-btn" aria-pressed={units === 'imperial' ? 'true' : 'false'} onClick={() => onUnitsChange('imperial')}>mi</button>
                  </div>
                </div>
                <label class="launch-display-row">
                  <span class="launch-display-label">Theme</span>
                  <select class="launches-select" aria-label="Theme" value={theme} onChange={event => onThemeChange((event.currentTarget as HTMLSelectElement).value as MapTheme)}>
                    {THEME_OPTIONS.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
                  </select>
                </label>
                <label class="launch-display-row">
                  <span class="launch-display-label">Charts</span>
                  <select class="launches-select" aria-label="Chart style" value={wgTheme} onChange={event => onWgThemeChange((event.currentTarget as HTMLSelectElement).value as WindgramTheme)}>
                    {CHART_THEMES.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
                  </select>
                </label>
              </div>
            </details>
            <a class="launch-btn launch-map-btn" href={mapHref} title="Open on map">
              <Glyph id="field" width={15} height={15} />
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
                {build ? <span>{`${modelLabel(build.manifest.model)} · ${formatRunAge(build.manifest.cycle)}`}</span> : null}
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
                  onChange={event => setSelectedModel((event.currentTarget as HTMLSelectElement).value as ModelId)}
                >
                  {modelChoices.map(id => (
                    <option key={id} value={id}>
                      {id === AUTO_MODEL_ID && build ? `Auto (${modelLabel(build.manifest.model)})` : modelLabel(id)}
                    </option>
                  ))}
                </select>
              </label>
              <div class="launch-seg" role="group" aria-label="Forecast span">
                <button type="button" class="launch-seg-btn" aria-pressed={span === '1d' ? 'true' : 'false'} onClick={() => setSpan('1d')}>1d</button>
                <button type="button" class="launch-seg-btn" aria-pressed={span === '3d' ? 'true' : 'false'} onClick={() => setSpan('3d')}>3d</button>
              </div>
            </div>
          </div>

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

            <div class="launch-summary-right">
              <div class="launch-day-bar">
                {availableDays.length > 0 ? (
                  <div class="launch-days" role="group" aria-label="Forecast day">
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
                ) : null}
                {activeDayPeakId && activeDayPeakId !== frameId ? (
                  <button type="button" class="launch-peak-btn" title="Jump to peak hour" onClick={() => setFrameId(activeDayPeakId)}>
                    Peak
                  </button>
                ) : null}
              </div>
              {validMs !== null && pointHours.length > 0 ? (
                <div class="launch-scrubber">
                  <button type="button" class="launch-step-btn" aria-label="Previous day" title="Previous day" disabled={availableDays.indexOf(activeDayKey ?? '') <= 0} onClick={() => stepDay(-1)}>«</button>
                  <button type="button" class="launch-step-btn" aria-label="Previous hour" title="Previous hour (←)" onClick={() => deckRef.current?.stepHour(-1)}>‹</button>
                  <div class="launch-scrubber-track">
                    <DayStrip hours={pointHours} validMs={validMs} timeZone={timeZone} theme={theme} onHour={id => setFrameId(id)} />
                  </div>
                  <button type="button" class="launch-step-btn" aria-label="Next hour" title="Next hour (→)" onClick={() => deckRef.current?.stepHour(1)}>›</button>
                  <button type="button" class="launch-step-btn" aria-label="Next day" title="Next day" disabled={availableDays.indexOf(activeDayKey ?? '') >= availableDays.length - 1} onClick={() => stepDay(1)}>»</button>
                </div>
              ) : null}
            </div>
          </section>
        </header>

        {buildStatus === 'error' || seriesError ? (
          <p class="launches-status" role="alert">{seriesError ?? 'Forecast unavailable'}</p>
        ) : null}

        <section class="launch-card-panel" aria-labelledby="launch-wg-heading">
          <div class="launch-panel-head">
            <h2 id="launch-wg-heading" class="launch-panel-title">Windgram</h2>
            <div class="launch-panel-tools">
              {canSnapTol ? (
                <button type="button" class="launch-chip" onClick={() => deckRef.current?.snapToTol()}>↺ TOL</button>
              ) : null}
              <details class="launch-pop launch-key-pop">
                <summary class="launch-chip" aria-label="Windgram key">Key</summary>
                <div class="launch-key-body av-windgram-key" ref={windgramKeyHost} />
              </details>
            </div>
          </div>
          <div class="launch-chart-host av-windgram-host" ref={windgramHost}>
            {!series ? <p class="launches-status">Loading Windgram…</p> : null}
          </div>
        </section>

        <section class="launch-card-panel" aria-labelledby="launch-mg-heading">
          <div class="launch-panel-head">
            <h2 id="launch-mg-heading" class="launch-panel-title">Meteogram</h2>
            <div class="launch-panel-tools">
              <details class="launch-pop launch-key-pop">
                <summary class="launch-chip" aria-label="Meteogram key">Key</summary>
                <div class="launch-key-body av-windgram-key" ref={meteogramKeyHost} />
              </details>
            </div>
          </div>
          <div class="launch-chart-host av-windgram-meteogram" tabIndex={0} ref={meteogramHost}>
            {!series ? <p class="launches-status">Loading Meteogram…</p> : null}
          </div>
        </section>

        <div class="launch-lower-grid">
          <section class="launch-card-panel" aria-labelledby="launch-snd-heading" hidden={!hasSounding && series !== null}>
            <div class="launch-panel-head">
              <h2 id="launch-snd-heading" class="launch-panel-title">Sounding (Skew-T)</h2>
              <div class="launch-panel-tools">
                <button type="button" class="launch-step-btn" aria-label="Previous hour" onClick={() => deckRef.current?.stepHour(-1)}>‹</button>
                <span class="launch-sounding-hour" ref={soundingHourHost} />
                <button type="button" class="launch-step-btn" aria-label="Next hour" onClick={() => deckRef.current?.stepHour(1)}>›</button>
                <details class="launch-pop launch-key-pop">
                  <summary class="launch-chip" aria-label="Sounding key">Key</summary>
                  <div class="launch-key-body av-windgram-key" ref={soundingKeyHost} />
                </details>
              </div>
            </div>
            <div class="launch-chart-host launch-sounding-host" ref={soundingHost}>
              {!series ? <p class="launches-status">Loading Sounding…</p> : null}
            </div>
            <p class="wg-sounding-read launch-sounding-read" ref={soundingReadoutHost} aria-hidden="true" />
          </section>

          <section class="launch-card-panel launch-models-panel" aria-labelledby="launch-models-heading">
            <div class="launch-panel-head">
              <h2 id="launch-models-heading" class="launch-panel-title">Models</h2>
            </div>
            <div class="launch-models-host" ref={modelsHost} />
          </section>
        </div>

        {nearbyLaunches.length > 0 ? (
          <section class="launch-card-panel" aria-labelledby="launch-nearby-heading">
            <div class="launch-panel-head">
              <h2 id="launch-nearby-heading" class="launch-panel-title">Nearby launches</h2>
            </div>
            <div class="launch-nearby-grid">
              {nearbyLaunches.map(({ hit, slug }) => {
                const href = launchPageUrl(slug, { model: selectedModel, reference, span, theme, wgTheme, units });
                return (
                  <a
                    key={`${hit.lat},${hit.lon}`}
                    class="launch-nearby-chip"
                    href={href}
                    onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) { event.preventDefault(); onNavigate(href); } }}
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
    </>
  );
}
