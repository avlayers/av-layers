import { GLIDE_DEFAULT_SETTINGS, DEFAULT_GLIDE_MODE } from '../glide/glide-settings';
import {
  ApiClient, baseUnitSystem, formatAltitude, formatClimbRate, lateRun,
  pointCardValues, PointSeriesController, type DisplayUnits, type GeoPoint, type PointFrame, type PointSeries
} from '@av/client';
import { withinGeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { cloudBaseM, compassPoint, displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { GLIDE_CLEARANCE_M } from '@av/soaring/glide';
import { useComputed } from '@preact/signals';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PreviewCommands } from '../../app/preview-commands';
import { routeOpen } from '../../app/route-wiring';
import { apiBaseUrl, type Services } from '../../app/services';
import {
  setOnBeforeSnowglobeClose, setSnowglobeLiveUrlConfig, snowglobeGlide, snowglobeRoute,
  snowglobeUrlConfig, snowglobeZoom, withSnowglobeUrl, type SnowglobeGlideState
} from '../../app/snowglobe-state';
import { COARSE_MEDIA, prefersReducedMotion } from '../../platform/layout';
import { lruSet } from '../../platform/lru';
import { online } from '../../platform/network';
import type { PreviewStore } from '../../stores/app-store';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { modelCreditHtml } from '../map/basemap';
import { formatShareText, shareLink } from '../navigation/share-link';
import { previewQuery } from '../navigation/url-state';
import { crestWind } from '../point/point-crest';
import { pointHourFrame } from '../point/point-weather';
import { assessedHourPresentation, gustWindowLabel, hazardCue } from '../point/point-widgets';
import { climbSwatch, gustSwatch, HAZARD_SWATCH } from '../point/tier-colours';
import { GUST_CROSS_KMH, tailWind } from '../sites/launch-fit';
import type { SiteCatalog } from '../sites/site-catalog';
import { hourLaunchHazard } from '../sites/site-hazards';
import {
  buildSnowglobeFrameData, extractLevels, loadSnowglobeFrame, resolveSnowglobeRoutePlan,
  sampleLocalSpatial, sunDirectionWorld, upgradeSnowglobeFrameProfile, type ForecastApiSeam, type SnowglobeFrameData
} from './snowglobe-data';
import { createSnowglobeGestures, SnowglobeRenderer, type SnowglobeAnchors, type SnowglobeGestureCallbacks } from './snowglobe-gl';
import { createSnowglobePinDom, SnowglobeCredits, SnowglobeDock, SnowglobeHeader, SnowglobePins, syncSnowglobePins } from './snowglobe-pins';
import {
  clearSnowglobeTileCaches, latLonToLocal, loadSnowglobeAirspace3D, loadSnowglobeLaunchPois,
  loadSnowglobeRidge, loadSnowglobeSatellite, loadSnowglobeTerrain, localToLatLon, lonScale, SNOWGLOBE_RADIUS_M,
  type SnowglobeLaunchPoi, type SnowglobeTerrain, type TileRequestSource
} from './snowglobe-tiles';
import { CLIMB_LABEL_MIN_MPS, GLIDE_START_MIN_AGL_M } from './snowglobe-thresholds';
import './snowglobe.css';

const GLIDE_RATIO_TOLERANCE = 0.05, WIND_DIRECTION_MIN_MPS = 0.2;

type SnowglobeServices = Pick<Services, 'api' | 'mapSource'> & {
  readonly pointSeries?: PointSeriesController;
  readonly sites?: () => SiteCatalog | null;
};
const GLIDE_RATIOS = [6, 8, 10, 12] as const;
const MAX_CACHED_3D_FRAMES = 16;

const formatMslAlt = (mslM: number | null | undefined, units: DisplayUnits): string | null =>
  mslM != null && Number.isFinite(mslM) ? `${formatAltitude(mslM, units)} MSL` : null;

function isSeriesOutsideDomain(series: PointSeries | null | undefined): boolean {
  if (!series) return false;
  if ((series as { readonly siteTerrain?: { readonly status?: string } }).siteTerrain?.status === 'outside-domain') return true;
  return Boolean(series.frames.length) && series.frames.every(frame => {
    const layers = Object.values(frame.layers);
    return layers.length > 0 && layers.every(layer => layer.status === 'outside-domain');
  });
}

const frameHasUsableData = (frame: PointFrame | undefined): boolean =>
  Boolean(frame && Object.values(frame.layers).some(layer => layer.status === 'valid' || layer.status === 'no-usable-lift'));
const nearPt = (a: GeoPoint, b: GeoPoint): boolean => Math.hypot(a.lat - b.lat, a.lon - b.lon) < 2e-4;

export function SnowglobeView({ store, commands, services, onClose }: {
  readonly store: PreviewStore; readonly commands: PreviewCommands; readonly services?: SnowglobeServices; readonly onClose: () => void;
}) {
  const point = useComputed(() => store.view.point.value).value;
  const forecast = useComputed(() => store.view.forecast.value).value;
  const intent = useComputed(() => store.view.intent.value).value;
  const notices = useComputed(() => store.view.notices.value).value, runAge = notices.runAge;
  const isOnline = useComputed(() => online.value).value;
  const glideState = useComputed(() => snowglobeGlide.value).value;
  const liveRoute = useComputed(() => snowglobeRoute.value).value;
  const liveUrlCfg = useComputed(() => snowglobeUrlConfig.value).value;
  const initUrlCfg = useMemo(() => snowglobeUrlConfig.peek(), []);

  const api: ForecastApiSeam = useMemo(() => services?.api ?? new ApiClient({ baseUrl: apiBaseUrl }), [services?.api]);
  const tileSource: TileRequestSource | undefined = services?.mapSource;
  const baseUrl = services?.mapSource.baseUrl ?? apiBaseUrl;
  const siteCatalog = services?.sites?.() ?? null;

  const rootRef = useRef<HTMLElement>(null), headRef = useRef<HTMLElement>(null), creditRef = useRef<HTMLParagraphElement>(null);
  const backBtnRef = useRef<HTMLButtonElement>(null), canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<SnowglobeRenderer | null>(null);
  const framesCacheRef = useRef<Map<string, SnowglobeFrameData>>(new Map());
  const firstFrameLoadedRef = useRef(false);
  const appliedUrlCfgRef = useRef(initUrlCfg);
  const cameraMovedRef = useRef(initUrlCfg?.azimuthDeg !== undefined || initUrlCfg?.elevDeg !== undefined);

  const [reducedMotion, setReducedMotion] = useState(() => prefersReducedMotion());
  const [showLift, setShowLift] = useState(() => intent.liftVisible), [showClouds, setShowClouds] = useState(() => intent.cloudsVisible);
  const [showWind, setShowWind] = useState(() => intent.windVisible), [showRidge, setShowRidge] = useState(() => initUrlCfg?.ridge ?? intent.ridge);
  const [showGlide, setShowGlide] = useState(() => snowglobeGlide.peek() !== null || Boolean(initUrlCfg?.glide));
  const [glideRatio, setGlideRatio] = useState(() => initUrlCfg?.glideRatio ?? snowglobeGlide.peek()?.ratio ?? GLIDE_DEFAULT_SETTINGS.ratio);
  const [glideFromTol, setGlideFromTol] = useState(() => Boolean(initUrlCfg?.glideFromTol));
  const [glideTarget, setGlideTarget] = useState<GeoPoint | null>(() => initUrlCfg?.glideTo ?? snowglobeGlide.peek()?.to ?? null);
  const [showAirspace, setShowAirspace] = useState(() => AIRSPACE_TAG !== '' && Boolean(initUrlCfg?.airspace ?? (intent.airspaceVisible || point.airspace || point.airspaceNearby)));
  const [routeIdx, setRouteIdx] = useState(0), [routeFocus, setRouteFocus] = useState<{ readonly at: GeoPoint; readonly name?: string } | null>(null);
  const [pendingHop, setPendingHop] = useState<{ readonly at: GeoPoint; readonly name?: string; readonly fromBuildId: string } | null>(null);
  const [basinGlide, setBasinGlide] = useState<SnowglobeGlideState | null>(() => snowglobeGlide.peek()), [glideSolveTick, setGlideSolveTick] = useState(0);
  const [terrain, setTerrain] = useState<SnowglobeTerrain | null>(null), [loadingTerrain, setLoadingTerrain] = useState(true);
  const [terrainError, setTerrainError] = useState(false), [terrainRetryTick, setTerrainRetryTick] = useState(0);
  const [loadingForecast, setLoadingForecast] = useState(false), [forecastRetryTick, setForecastRetryTick] = useState(0);
  const [activeSpatial, setActiveSpatial] = useState<SnowglobeFrameData | null>(null);
  const [fetchedSeries, setFetchedSeries] = useState<{ readonly key: string; readonly series: PointSeries } | null>(null);
  const [seriesFailedKey, setSeriesFailedKey] = useState(''), [loadingSeries, setLoadingSeries] = useState(false);
  const [credits, setCredits] = useState<readonly string[]>([]), [launchPois, setLaunchPois] = useState<readonly SnowglobeLaunchPoi[]>([]);
  const [airspaceCount, setAirspaceCount] = useState(0), [airspaceUnknown, setAirspaceUnknown] = useState(false);
  const [ridgeUnknown, setRidgeUnknown] = useState(false), [footPx, setFootPx] = useState<number | null>(null);

  const didHopRef = useRef(false);
  const urlRatioSeedRef = useRef<number | undefined>(initUrlCfg?.glideRatio);
  const prevGlideRatioRef = useRef<number | null>(snowglobeGlide.peek()?.ratio ?? null);
  const launchPoisRef = useRef<readonly SnowglobeLaunchPoi[]>([]); launchPoisRef.current = launchPois;
  const pinDom = useMemo(createSnowglobePinDom, []);
  const lastAnchorsRef = useRef<SnowglobeAnchors | null>(null);
  const unitsRef = useRef(intent.units); unitsRef.current = intent.units;

  const syncAnchorDom = useCallback((a: SnowglobeAnchors) => {
    lastAnchorsRef.current = a;
    syncSnowglobePins(pinDom, a, unitsRef.current, launchPoisRef.current);
  }, [pinDom]);

  const syncRendererBoxes = useCallback(() => {
    const rootRect = rootRef.current?.getBoundingClientRect(), rLeft = rootRect?.left ?? 0, rTop = rootRect?.top ?? 0;
    if (headRef.current) { const hb = Math.round(headRef.current.getBoundingClientRect().bottom - rTop); if (hb > 40) rendererRef.current?.setHeadClearancePx(hb); }
    if (creditRef.current) {
      const cr = creditRef.current.getBoundingClientRect();
      if (cr.width > 0) rendererRef.current?.setCreditCutout(Math.round(cr.left - rLeft), Math.round(cr.top - rTop));
    }
  }, []);

  useLayoutEffect(() => {
    const appEl = rootRef.current?.closest<HTMLElement>('.app') ?? document.getElementById('app');
    if (appEl) appEl.dataset.snowglobe = '';
    const framesCache = framesCacheRef.current;
    setOnBeforeSnowglobeClose(() => { if (didHopRef.current && !snowglobeGlide.peek()) commands.revealPoint(); });
    backBtnRef.current?.focus({ preventScroll: true });
    snowglobeZoom.value = factor => rendererRef.current?.zoomBy(factor);

    const mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const onMotion = () => { if (mql) setReducedMotion(mql.matches); };
    mql?.addEventListener?.('change', onMotion);

    const clockFoot = document.getElementById('clock-foot'), headEl = headRef.current, creditEl = creditRef.current;
    const measure = () => {
      if (clockFoot) { const h = Math.round(clockFoot.getBoundingClientRect().height); if (h > 40) setFootPx(h); }
      syncRendererBoxes();
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && clockFoot) ro.observe(clockFoot);
    if (ro && headEl) ro.observe(headEl);
    if (ro && creditEl) ro.observe(creditEl);

    return () => {
      if (appEl) delete appEl.dataset.snowglobe;
      mql?.removeEventListener?.('change', onMotion);
      ro?.disconnect();
      snowglobeZoom.value = null;
      setOnBeforeSnowglobeClose(null);
      framesCache.clear();
      clearSnowglobeTileCaches();
    };
  }, [commands, syncRendererBoxes]);

  useEffect(() => {
    if (!liveUrlCfg) appliedUrlCfgRef.current = null;
    else if (liveUrlCfg !== appliedUrlCfgRef.current) {
      appliedUrlCfgRef.current = liveUrlCfg;
      if (liveUrlCfg.azimuthDeg !== undefined || liveUrlCfg.elevDeg !== undefined) {
        cameraMovedRef.current = true;
        rendererRef.current?.setCameraAngles(liveUrlCfg.azimuthDeg, liveUrlCfg.elevDeg);
      }
      if (liveUrlCfg.glide !== undefined) setShowGlide(liveUrlCfg.glide);
      if (liveUrlCfg.glideRatio !== undefined) setGlideRatio(liveUrlCfg.glideRatio);
      if (liveUrlCfg.glideFromTol !== undefined) setGlideFromTol(liveUrlCfg.glideFromTol);
      if (liveUrlCfg.glideTo !== undefined) setGlideTarget(liveUrlCfg.glideTo ?? null);
      if (liveUrlCfg.ridge !== undefined) setShowRidge(liveUrlCfg.ridge);
      if (liveUrlCfg.airspace !== undefined && AIRSPACE_TAG !== '') setShowAirspace(liveUrlCfg.airspace);
    }
    if (!glideState) { prevGlideRatioRef.current = null; return; }
    setShowGlide(true);
    if (urlRatioSeedRef.current !== undefined) {
      const seeded = urlRatioSeedRef.current;
      urlRatioSeedRef.current = undefined;
      prevGlideRatioRef.current = glideState.ratio;
      setGlideRatio(seeded);
      if (Math.abs(glideState.ratio - seeded) > GLIDE_RATIO_TOLERANCE) glideState.setRatio?.(seeded);
    } else if (prevGlideRatioRef.current !== glideState.ratio) {
      prevGlideRatioRef.current = glideState.ratio;
      setGlideRatio(glideState.ratio);
    }
    if (glideState.to) setGlideTarget(glideState.to);
  }, [liveUrlCfg, glideState]);

  const build = forecast.expired ? null : forecast.build, buildId = build?.manifest.buildId ?? '';
  const buildRef = useRef(build); buildRef.current = build;
  const completedSeriesKeyRef = useRef(''), prevBuildIdRef = useRef(buildId);
  if (prevBuildIdRef.current !== buildId) {
    prevBuildIdRef.current = buildId; framesCacheRef.current.clear(); firstFrameLoadedRef.current = false; completedSeriesKeyRef.current = '';
  }
  if (pendingHop && (glideState || routeFocus || forecast.expired || !isOnline || Boolean(notices.error) || (point.open && point.at && nearPt(point.at, pendingHop.at)))) setPendingHop(null);

  const selectedFrameId = forecast.selectedFrame, selectedFrameIdRef = useRef(selectedFrameId); selectedFrameIdRef.current = selectedFrameId;
  const frameEntry = useMemo(() => build?.manifest.frames.find(f => f.id === selectedFrameId) ?? null, [build, selectedFrameId]);
  const validMs = frameEntry ? Date.parse(frameEntry.validTime) : (point.validMs ?? null);
  const validMsRef = useRef(validMs); validMsRef.current = validMs;
  const altitudeFeet = baseUnitSystem(intent.units) === 'imperial';
  const coldUrlQuery = useMemo(() => (typeof window !== 'undefined' && window.location.search ? previewQuery(window.location.search, false) : null), []);
  const routePlan = useMemo(() => resolveSnowglobeRoutePlan(liveRoute, coldUrlQuery, build, validMs), [liveRoute, coldUrlQuery, build, validMs]);

  const selectedAt: GeoPoint | null = useMemo(() => {
    if (glideState) return { lat: glideState.from.lat, lon: glideState.from.lon };
    if (routeFocus) return routeFocus.at;
    if (pendingHop) return pendingHop.at;
    if (point.at) return point.at;
    if (coldUrlQuery?.glide) return { lat: coldUrlQuery.glide.from.lat, lon: coldUrlQuery.glide.from.lon };
    if (routePlan?.turnpoints.length) { const tp = routePlan.turnpoints[Math.min(routeIdx, routePlan.turnpoints.length - 1)]!; return { lat: tp.lat, lon: tp.lon }; }
    return forecast.mapCenter ? { lat: forecast.mapCenter.lat, lon: forecast.mapCenter.lng } : null;
  }, [glideState, coldUrlQuery, routeFocus, pendingHop, point.at, routePlan, routeIdx, forecast.mapCenter]);
  const selectedAtRef = useRef(selectedAt); selectedAtRef.current = selectedAt;

  const [basinOrigin, setBasinOrigin] = useState<GeoPoint | null>(() =>
    selectedAt && Number.isFinite(selectedAt.lat) && Number.isFinite(selectedAt.lon) ? { lat: selectedAt.lat, lon: selectedAt.lon } : null
  );
  if (selectedAt && Number.isFinite(selectedAt.lat) && Number.isFinite(selectedAt.lon)) {
    const needRecenter = !basinOrigin || Math.hypot(...latLonToLocal(basinOrigin, lonScale(basinOrigin.lat), selectedAt)) > 11_500;
    if (needRecenter) setBasinOrigin({ lat: selectedAt.lat, lon: selectedAt.lon });
  }

  const atLat = basinOrigin?.lat ?? selectedAt?.lat ?? NaN, atLon = basinOrigin?.lon ?? selectedAt?.lon ?? NaN;
  const pointOffset = useMemo((): [number, number] => {
    const base = terrain?.center ?? basinOrigin;
    return base && selectedAt && Number.isFinite(selectedAt.lat) && Number.isFinite(selectedAt.lon)
      ? latLonToLocal(base, terrain?.metresPerLon ?? lonScale(base.lat), selectedAt)
      : [0, 0];
  }, [terrain, basinOrigin, selectedAt]);

  const pointMatchesSelected = Boolean(point.at && selectedAt && nearPt(point.at, selectedAt));
  const validPointSeries = useMemo(() => {
    if (!pointMatchesSelected || !point.series || !build || point.failed || point.outside) return null;
    return point.seriesBuild && point.seriesBuild.manifest.buildId !== build.manifest.buildId ? null : point.series;
  }, [pointMatchesSelected, point.series, point.seriesBuild, point.failed, point.outside, build]);

  const hasLivePointCard = Boolean(
    pointMatchesSelected && !point.failed && !point.outside && !point.busy && point.card &&
    validMs !== null && point.validMs === validMs && build && (!point.seriesBuild || point.seriesBuild.manifest.buildId === build.manifest.buildId)
  );

  const activeTp = routePlan && routePlan.turnpoints.length >= 2 ? routePlan.turnpoints[Math.min(routeIdx, routePlan.turnpoints.length - 1)] ?? null : null;
  const routeTpHopped = Boolean(selectedAt && activeTp && !nearPt(selectedAt, activeTp));
  const routeTpUnreached = Boolean(routePlan && activeTp && !routeTpHopped && !activeTp.frameId);

  const outOfBuildBounds = Boolean(build && selectedAt && !withinGeographicBounds(selectedAt.lat, selectedAt.lon, build.manifest.descriptors.bounds));
  const autoSwitchingDomain = Boolean(
    (outOfBuildBounds && ((pendingHop && !point.open && pendingHop.fromBuildId === buildId) || forecast.pendingModel !== null || forecast.resolving)) ||
    (pendingHop && !point.open && (forecast.pendingModel !== null || forecast.resolving))
  );

  const ctrlCtx = services?.pointSeries?.current;
  const pointSessionLoading = Boolean(
    (point.open && pointMatchesSelected && point.busy) ||
    (ctrlCtx && selectedAt && ctrlCtx.build.manifest.buildId === buildId && nearPt(ctrlCtx.point, selectedAt) && services?.pointSeries?.pending)
  );
  const effectiveLoadingSeries = loadingSeries || pointSessionLoading || autoSwitchingDomain;

  const seriesLoadCountRef = useRef(0);
  const selectedAtKey = selectedAt ? `${buildId}:${selectedAt.lat.toFixed(4)},${selectedAt.lon.toFixed(4)}` : '';
  useEffect(() => {
    const curBuild = buildRef.current, curAt = selectedAtRef.current;
    if (!curBuild || !curAt || routeTpUnreached || autoSwitchingDomain || pointSessionLoading || validPointSeries || hasLivePointCard || (pointMatchesSelected && (point.failed || point.outside)) || completedSeriesKeyRef.current === selectedAtKey) {
      setLoadingSeries(false);
      return;
    }
    const loader = api.pointSeries?.(curBuild, curAt, { visibility: true });
    if (!loader) { setLoadingSeries(false); return; }
    const ac = new AbortController();
    seriesLoadCountRef.current += 1; setLoadingSeries(true); setSeriesFailedKey('');
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      seriesLoadCountRef.current = Math.max(0, seriesLoadCountRef.current - 1);
      if (seriesLoadCountRef.current === 0) setLoadingSeries(false);
    };
    const apply = (series: PointSeries, done = false) => {
      if (!ac.signal.aborted) { completedSeriesKeyRef.current = done ? selectedAtKey : ''; setSeriesFailedKey(''); setFetchedSeries({ key: selectedAtKey, series }); }
    };
    void loader.load('day', ac.signal, { frameId: selectedFrameIdRef.current ?? undefined, onProgress: s => apply(s) })
      .then(series => apply(series, true), () => { if (!ac.signal.aborted) setSeriesFailedKey(selectedAtKey); })
      .finally(finish);
    return () => { ac.abort(); finish(); loader.dispose(); };
  }, [buildId, selectedAtKey, routeTpUnreached, autoSwitchingDomain, pointSessionLoading, validPointSeries, hasLivePointCard, pointMatchesSelected, point.failed, point.outside, api, forecastRetryTick]);

  const effectivePointSeries = validPointSeries ?? (fetchedSeries?.key === selectedAtKey ? fetchedSeries.series : null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const isMobile = typeof window.matchMedia === 'function' && window.matchMedia(COARSE_MEDIA).matches;
    let renderer: SnowglobeRenderer;
    try { renderer = new SnowglobeRenderer(canvas, isMobile, syncAnchorDom); }
    catch { commands.hint('3D unavailable', 'warn'); onClose(); return; }
    rendererRef.current = renderer;
    if (initUrlCfg?.azimuthDeg !== undefined || initUrlCfg?.elevDeg !== undefined) renderer.setCameraAngles(initUrlCfg.azimuthDeg, initUrlCfg.elevDeg);
    syncRendererBoxes();
    renderer.start();
    return () => { renderer.destroy(); rendererRef.current = null; };
  }, [syncAnchorDom, syncRendererBoxes, initUrlCfg, commands, onClose]);

  const ridgeLoadedForRef = useRef(''), airspaceLoadedForRef = useRef('');
  useEffect(() => {
    if (!Number.isFinite(atLat) || !Number.isFinite(atLon)) return;
    const ac = new AbortController();
    setLoadingTerrain(true); setTerrainError(false); setTerrain(null); setActiveSpatial(null);
    setLaunchPois([]); setCredits([]); setAirspaceCount(0); setAirspaceUnknown(false); setRidgeUnknown(false);
    ridgeLoadedForRef.current = airspaceLoadedForRef.current = '';
    framesCacheRef.current.clear(); firstFrameLoadedRef.current = false; setLoadingForecast(false);

    void loadSnowglobeTerrain({ lat: atLat, lon: atLon }, ac.signal).then(loadedTerrain => {
      if (ac.signal.aborted) return;
      if (!loadedTerrain) { rendererRef.current?.clearTerrain(); setLoadingTerrain(false); setTerrainError(true); return; }
      setTerrain(loadedTerrain); rendererRef.current?.setTerrain(loadedTerrain);
      setLoadingTerrain(false); setGlideSolveTick(n => n + 1);
    }).catch(() => {
      if (!ac.signal.aborted) { rendererRef.current?.clearTerrain(); setLoadingTerrain(false); setTerrainError(true); }
    });
    return () => ac.abort();
  }, [atLat, atLon, terrainRetryTick]);

  useEffect(() => {
    if (!terrain || !intent.satelliteVisible) {
      rendererRef.current?.clearSatellite();
      setCredits([]);
      return;
    }
    const ac = new AbortController();
    const isMobile = typeof window.matchMedia === 'function' && window.matchMedia(COARSE_MEDIA).matches;
    const ms = validMsRef.current;
    const validIso = ms !== null && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    void loadSnowglobeSatellite(terrain, intent.satelliteSeason, validIso, isMobile, ac.signal, (satCanvas, satCredits) => {
      if (!ac.signal.aborted) { rendererRef.current?.setSatelliteCanvas(satCanvas); setCredits(satCredits); }
    });
    return () => ac.abort();
  }, [terrain, intent.satelliteVisible, intent.satelliteSeason]);

  useEffect(() => {
    if (!terrain) {
      setLaunchPois([]);
      rendererRef.current?.setLaunchPois([]);
      return;
    }
    const ac = new AbortController();
    void loadSnowglobeLaunchPois(terrain, ac.signal, siteCatalog, intent.sitesVisible).then(pois => {
      if (!ac.signal.aborted) { setLaunchPois(pois); rendererRef.current?.setLaunchPois(pois); }
    });
    return () => ac.abort();
  }, [terrain, siteCatalog, intent.sitesVisible]);

  const activeSite = useMemo(() => {
    if (pointMatchesSelected && point.site) return point.site;
    if (!selectedAt) return null;
    return siteCatalog?.at(selectedAt) ?? launchPois.find(p => nearPt(p, selectedAt)) ?? null;
  }, [pointMatchesSelected, point.site, selectedAt, siteCatalog, launchPois]);

  const localDemM = terrain ? terrain.elevAt(pointOffset[0], pointOffset[1]) : null;
  const hasValidPointElev = pointMatchesSelected && !point.failed && !point.outside && !point.elevationModel && (Boolean(validPointSeries) || (!point.busy && hasLivePointCard));
  const groundM = glideState
    ? (glideState.groundM ?? localDemM ?? null)
    : ((activeSite && 'altitude' in activeSite ? activeSite.altitude : undefined) ?? (hasValidPointElev ? point.elevationM : null) ?? localDemM ?? null);

  const colocatedWithCenter = Boolean(
    selectedAt !== null && terrain !== null &&
    Math.hypot(pointOffset[0], pointOffset[1]) <= 1_500 &&
    Math.abs((groundM ?? terrain.centerElevM) - terrain.centerElevM) <= 150
  );

  const selectedSeriesFrame = useMemo(
    () => (selectedFrameId ? effectivePointSeries?.frames.find(f => f.id === selectedFrameId) : undefined),
    [effectivePointSeries, selectedFrameId]
  );

  const activePressureLevels = useMemo(() => {
    if (selectedSeriesFrame?.profile?.status === 'valid' && selectedSeriesFrame.profile.levels.length > 0) return selectedSeriesFrame.profile.levels;
    if (pointMatchesSelected && point.levels?.length) return point.levels;
    return activeSpatial?.levels.length ? activeSpatial.levels.map(l => ({ pressureHpa: l.pressureHpa, heightM: l.heightM })) : undefined;
  }, [selectedSeriesFrame, pointMatchesSelected, point.levels, activeSpatial]);

  useEffect(() => {
    if (!showRidge || !terrain) { setRidgeUnknown(false); return; }
    const rKey = `${terrain.center.lat},${terrain.center.lon}`;
    if (ridgeLoadedForRef.current === rKey) return;
    const ac = new AbortController();
    void loadSnowglobeRidge(terrain, tileSource, baseUrl, ac.signal).then(ridge => {
      if (ac.signal.aborted) return;
      if (ridge) { ridgeLoadedForRef.current = ridge.unknown ? '' : rKey; setRidgeUnknown(ridge.unknown); rendererRef.current?.setRidgeGrid(ridge.side, ridge.rgba); }
      else { ridgeLoadedForRef.current = ''; setRidgeUnknown(true); }
    });
    return () => ac.abort();
  }, [showRidge, terrain, tileSource, baseUrl, isOnline]);

  useEffect(() => {
    if (!showAirspace || AIRSPACE_TAG === '' || !terrain) { setAirspaceUnknown(false); return; }
    const flKey = activePressureLevels?.length ? `${selectedFrameId ?? ''}:${Math.round(activePressureLevels[0]?.heightM ?? 0)}` : 'std';
    const aKey = `${terrain.center.lat.toFixed(4)},${terrain.center.lon.toFixed(4)},${flKey}`;
    if (airspaceLoadedForRef.current === aKey) return;
    const ac = new AbortController();
    void loadSnowglobeAirspace3D(terrain, activePressureLevels, ac.signal).then(res => {
      if (!ac.signal.aborted) {
        airspaceLoadedForRef.current = res.unknown ? '' : aKey;
        setAirspaceCount(res.volumes.length); setAirspaceUnknown(res.unknown);
        rendererRef.current?.setAirspaceVolumes(res.volumes);
      }
    });
    return () => ac.abort();
  }, [showAirspace, terrain, activePressureLevels, selectedFrameId, isOnline]);

  const terrainKey = terrain ? `${terrain.center.lat.toFixed(4)},${terrain.center.lon.toFixed(4)}` : '';
  const pendingPreviewCloudsRef = useRef<{
    readonly frameId: string; readonly validMs: number; readonly terrain: SnowglobeTerrain;
    readonly pointFrame: PointFrame; readonly profileAtCenter: boolean;
  } | null>(null);
  const debounceElapsedForRef = useRef('');
  const terrainSwitching = Boolean(build && terrain && autoSwitchingDomain && !withinGeographicBounds(terrain.center.lat, terrain.center.lon, build.manifest.descriptors.bounds));

  // Effect A — Synchronous frame apply, `PointSeries` preview, or immediate stale-hour clear.
  useEffect(() => {
    if (!Number.isFinite(atLat) || !Number.isFinite(atLon)) return;
    const ms = validMs ?? Date.now(), sun = sunDirectionWorld(terrain?.center ?? { lat: atLat, lon: atLon }, ms);
    if (!buildId || !selectedFrameId || routeTpUnreached) {
      pendingPreviewCloudsRef.current = null;
      rendererRef.current?.setFrame(null, sun); setActiveSpatial(null);
      return;
    }
    if (!terrain) { rendererRef.current?.setSun(sun); return; }
    const cKey = `${buildId}:${terrainKey}:${selectedFrameId}`;
    if (debounceElapsedForRef.current !== cKey) debounceElapsedForRef.current = '';
    let hit = framesCacheRef.current.get(cKey);
    if (hit?.spatialReady) {
      pendingPreviewCloudsRef.current = null;
      if (!hit.profileResolved && colocatedWithCenter && selectedSeriesFrame?.profile?.levels?.length) {
        const rebuilt = buildSnowglobeFrameData(hit.frameId, hit.validMs, terrain, hit.pendingLiftBatch ?? null, selectedSeriesFrame, hit.spatialWind, true);
        hit = { ...rebuilt, spatialReady: true, profileResolved: true };
        framesCacheRef.current.set(cKey, hit);
      }
      rendererRef.current?.setFrame(hit, sun); setActiveSpatial(hit); setGlideSolveTick(n => n + 1);
      return;
    }
    if (selectedSeriesFrame && frameHasUsableData(selectedSeriesFrame)) {
      setActiveSpatial(prev => {
        if (prev && prev.frameId === selectedFrameId && (prev.spatialReady || (!isOnline && prev.levels.length > 0 && !selectedSeriesFrame.profile?.levels?.length))) {
          pendingPreviewCloudsRef.current = null;
          rendererRef.current?.setSun(sun);
          return prev;
        }
        const previewPf: PointFrame = colocatedWithCenter || !isOnline
          ? selectedSeriesFrame
          : { ...selectedSeriesFrame, layers: { ...selectedSeriesFrame.layers, 'sfc-temp-c': undefined as never, 'sfc-dewpoint-c': undefined as never } };
        const deferClouds = isOnline && firstFrameLoadedRef.current && !terrainSwitching && debounceElapsedForRef.current !== cKey;
        const preview = buildSnowglobeFrameData(selectedFrameId, ms, terrain, null, previewPf, null, colocatedWithCenter, !deferClouds);
        pendingPreviewCloudsRef.current = deferClouds
          ? { frameId: selectedFrameId, validMs: ms, terrain, pointFrame: previewPf, profileAtCenter: colocatedWithCenter }
          : null;
        rendererRef.current?.setFrame(preview, sun); setGlideSolveTick(n => n + 1);
        return preview;
      });
      return;
    }
    pendingPreviewCloudsRef.current = null;
    rendererRef.current?.setFrame(null, sun); setActiveSpatial(null); setGlideSolveTick(n => n + 1);
  }, [buildId, terrain, terrainKey, selectedFrameId, validMs, atLat, atLon, selectedSeriesFrame, colocatedWithCenter, routeTpUnreached, isOnline, terrainSwitching]);

  // Effect B — Debounced on-demand single-frame loader (`0 ms` initial / offline, `100 ms` Clock scrub).
  const selectedSeriesFrameRef = useRef(selectedSeriesFrame); selectedSeriesFrameRef.current = selectedSeriesFrame;
  const colocatedRef = useRef(colocatedWithCenter); colocatedRef.current = colocatedWithCenter;
  const loadingSeriesRef = useRef(effectiveLoadingSeries); loadingSeriesRef.current = effectiveLoadingSeries;

  const cachedForCurrent = terrain && selectedFrameId ? framesCacheRef.current.get(`${buildId}:${terrainKey}:${selectedFrameId}`) : undefined;
  const waitingForColocatedSeries = colocatedWithCenter && (effectiveLoadingSeries || Boolean(selectedSeriesFrame?.profile?.levels?.length));
  const needsCenterProfileFallback = Boolean(cachedForCurrent?.spatialReady && !cachedForCurrent.profileResolved && !waitingForColocatedSeries);

  useEffect(() => {
    const curBuild = buildRef.current;
    if (!curBuild || !terrain || !selectedFrameId || routeTpUnreached || terrainSwitching) { setLoadingForecast(false); return; }
    const cKey = `${buildId}:${terrainKey}:${selectedFrameId}`, hit = framesCacheRef.current.get(cKey);
    if (hit?.spatialReady && !needsCenterProfileFallback) { setLoadingForecast(false); return; }

    if (!isOnline) {
      const pf = selectedSeriesFrameRef.current;
      if (!curBuild.fromDevice || pf?.profile?.levels?.length) { setLoadingForecast(false); return; }
      const ac = new AbortController();
      setLoadingForecast(true);
      void loadSnowglobeFrame({
        api, build: curBuild, frameId: selectedFrameId, validMs: validMsRef.current ?? Date.now(),
        terrain, pointFrame: pf, profileAtCenter: colocatedRef.current, offlineProfileAt: selectedAtRef.current ?? terrain.center, signal: ac.signal
      }).then(frameData => {
        if (ac.signal.aborted) return;
        if (frameData) { rendererRef.current?.setFrame(frameData, sunDirectionWorld(terrain.center, frameData.validMs)); setActiveSpatial(frameData); setGlideSolveTick(n => n + 1); }
        setLoadingForecast(false);
      }, () => { if (!ac.signal.aborted) setLoadingForecast(false); });
      return () => { ac.abort(); setLoadingForecast(false); };
    }

    setLoadingForecast(true);
    const ac = new AbortController();
    if (hit?.spatialReady && !hit.profileResolved) {
      void upgradeSnowglobeFrameProfile({ api, build: curBuild, hit, terrain, signal: ac.signal }).then(upgraded => {
        if (ac.signal.aborted) return;
        if (upgraded) {
          lruSet(framesCacheRef.current, cKey, upgraded, MAX_CACHED_3D_FRAMES);
          rendererRef.current?.setFrame(upgraded, sunDirectionWorld(terrain.center, upgraded.validMs));
          setActiveSpatial(upgraded); setGlideSolveTick(n => n + 1);
        }
        setLoadingForecast(false);
      }, () => { if (!ac.signal.aborted) setLoadingForecast(false); });
      return () => { ac.abort(); setLoadingForecast(false); };
    }

    const run = () => {
      if (ac.signal.aborted) return;
      debounceElapsedForRef.current = cKey;
      const pending = pendingPreviewCloudsRef.current;
      if (pending && pending.frameId === selectedFrameId && pending.terrain === terrain) {
        pendingPreviewCloudsRef.current = null;
        const withClouds = buildSnowglobeFrameData(pending.frameId, pending.validMs, pending.terrain, null, pending.pointFrame, null, pending.profileAtCenter);
        rendererRef.current?.setCloudVolume(pending.frameId, withClouds.cloudVolume, withClouds.cloudMinAltM, withClouds.cloudMaxAltM, withClouds.hasClouds);
      }
      const pf = colocatedRef.current ? selectedSeriesFrameRef.current : undefined;
      void loadSnowglobeFrame({
        api, build: curBuild, frameId: selectedFrameId, validMs: validMsRef.current ?? Date.now(),
        terrain, pointFrame: pf, profileAtCenter: colocatedRef.current,
        skipProfileFetch: colocatedRef.current && !pf?.profile?.levels?.length && loadingSeriesRef.current,
        signal: ac.signal
      }).then(frameData => {
        if (ac.signal.aborted) return;
        if (frameData?.spatialReady) {
          firstFrameLoadedRef.current = true;
          lruSet(framesCacheRef.current, cKey, frameData, MAX_CACHED_3D_FRAMES);
        }
        const keepSeriesPreview = Boolean(
          frameData && !frameData.spatialReady && !frameData.hasForecastData &&
          selectedSeriesFrameRef.current && frameHasUsableData(selectedSeriesFrameRef.current)
        );
        if (frameData && !keepSeriesPreview) {
          rendererRef.current?.setFrame(frameData, sunDirectionWorld(terrain.center, frameData.validMs));
          setActiveSpatial(frameData); setGlideSolveTick(n => n + 1);
        }
        setLoadingForecast(false);
      }, () => { if (!ac.signal.aborted) setLoadingForecast(false); });
    };
    const timer = firstFrameLoadedRef.current ? window.setTimeout(run, 100) : (run(), 0);
    return () => { if (timer) window.clearTimeout(timer); ac.abort(); setLoadingForecast(false); };
  }, [api, buildId, terrain, terrainKey, selectedFrameId, routeTpUnreached, terrainSwitching, forecastRetryTick, isOnline, needsCenterProfileFallback]);

  const jumpLaunchTo = useCallback((geo: GeoPoint, siteName = '') => {
    setGlideTarget(null);
    const curGlide = snowglobeGlide.peek();
    if (curGlide?.moveLaunch) { curGlide.pick?.(null); curGlide.moveLaunch(siteName ? { ...geo, name: siteName } : geo); return; }
    if (curGlide) snowglobeGlide.value = null;
    if (routeOpen.peek()) { setRouteFocus({ at: geo, ...(siteName ? { name: siteName } : {}) }); return; }
    setRouteFocus(null); setPendingHop({ at: geo, ...(siteName ? { name: siteName } : {}), fromBuildId: buildRef.current?.manifest.buildId ?? '' }); didHopRef.current = true;
    if (commands.pickPoint) commands.pickPoint(geo, siteName || undefined);
    else commands.openSite({ lat: geo.lat, lon: geo.lon, name: siteName });
  }, [commands]);

  const stepTurnpoint = useCallback((targetOrDelta: number, absolute = false) => {
    if (!routePlan || routePlan.turnpoints.length < 2) return;
    const count = routePlan.turnpoints.length;
    const nextIdx = absolute ? Math.max(0, Math.min(count - 1, targetOrDelta)) : (routeIdx + targetOrDelta + count) % count;
    const tp = routePlan.turnpoints[nextIdx]!, geo = { lat: tp.lat, lon: tp.lon };
    setRouteIdx(nextIdx);
    if (liveRoute?.scrub) {
      setRouteFocus({ at: geo }); liveRoute.scrub(tp.atM);
      if (tp.frameId && forecast.selectedFrame !== tp.frameId) commands.selectFrameId(tp.frameId, 'replace');
      return;
    }
    if (routeOpen.peek()) { setRouteFocus({ at: geo }); if (tp.frameId) commands.selectFrameId(tp.frameId, 'replace'); return; }
    setRouteFocus(null); setPendingHop({ at: geo, ...(tp.label ? { name: tp.label } : {}), fromBuildId: buildRef.current?.manifest.buildId ?? '' }); didHopRef.current = true;
    commands.pickPoint?.(geo, tp.label);
    if (tp.frameId) commands.selectFrameId(tp.frameId, 'replace');
  }, [routePlan, routeIdx, liveRoute, forecast.selectedFrame, commands]);

  const syncCameraUrl = useCallback(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const ang = renderer.getCameraAngles();
    setSnowglobeLiveUrlConfig({
      ...(cameraMovedRef.current ? { azimuthDeg: ang.azimuthDeg, elevDeg: ang.elevDeg } : {}),
      glide: showGlide, glideRatio, glideFromTol, glideTo: glideTarget, ridge: showRidge, airspace: showAirspace
    });
  }, [showGlide, glideRatio, glideFromTol, glideTarget, showRidge, showAirspace]);

  const gestureCbRef = useRef<SnowglobeGestureCallbacks>({ onCameraSettled: () => {}, onTerrainTap: () => {} });
  gestureCbRef.current = {
    onCameraSettled: () => { cameraMovedRef.current = true; syncCameraUrl(); },
    onTerrainTap: (hit, shiftKey) => {
      if (!terrain) return;
      if (showGlide && !shiftKey && rendererRef.current?.solveGlideTarget(hit.eastM, hit.northM)) {
        const targetGeo = localToLatLon(terrain.center, terrain.metresPerLon, hit.eastM, hit.northM);
        setGlideTarget(targetGeo); snowglobeGlide.peek()?.pick?.(targetGeo);
        return;
      }
      const nearPoi = launchPoisRef.current.find(p => Math.hypot(p.eastM - hit.eastM, p.northM - hit.northM) < 300);
      jumpLaunchTo(nearPoi ? { lat: nearPoi.lat, lon: nearPoi.lon } : localToLatLon(terrain.center, terrain.metresPerLon, hit.eastM, hit.northM), nearPoi?.name ?? '');
    }
  };
  const gestures = useMemo(() => createSnowglobeGestures(() => canvasRef.current, () => rendererRef.current, () => gestureCbRef.current), []);

  const outsideHere = !autoSwitchingDomain && ((pointMatchesSelected && Boolean(point.outside)) || isSeriesOutsideDomain(effectivePointSeries));
  const seriesFailedHere = (pointMatchesSelected && point.failed) || (!validPointSeries && !hasLivePointCard && seriesFailedKey !== '' && seriesFailedKey === selectedAtKey);

  const cardValues = useMemo(() => {
    if (!build || forecast.expired || outsideHere || seriesFailedHere || routeTpUnreached) return null;
    if (hasLivePointCard) return point.card ?? null;
    return selectedSeriesFrame && frameHasUsableData(selectedSeriesFrame)
      ? pointCardValues(selectedSeriesFrame, build, { aloft: activeSite?.wind ? crestWind(selectedSeriesFrame, groundM) : undefined })
      : null;
  }, [build, forecast.expired, outsideHere, seriesFailedHere, routeTpUnreached, hasLivePointCard, point.card, selectedSeriesFrame, activeSite?.wind, groundM]);

  const selectedPointLevels = useMemo(() => extractLevels(selectedSeriesFrame).levels, [selectedSeriesFrame]);
  const localSpatial = useMemo(() => (routeTpUnreached ? null : sampleLocalSpatial(activeSpatial, pointOffset[0], pointOffset[1])), [activeSpatial, pointOffset, routeTpUnreached]);
  const authSeriesFrame = useMemo(() => selectedSeriesFrame ?? (pointMatchesSelected && validPointSeries ? pointHourFrame(point) : undefined), [selectedSeriesFrame, pointMatchesSelected, validPointSeries, point]);
  const authSeriesLclM = useMemo(() => {
    if (!authSeriesFrame || !frameHasUsableData(authSeriesFrame)) return undefined;
    const lclCell = authSeriesFrame.layers['surface-lcl-msl'];
    const rawLcl = lclCell?.status === 'valid' && lclCell.value !== null && Number.isFinite(lclCell.value) ? lclCell.value : null;
    const sup = (authSeriesFrame.layers['usable-lift-msl']?.support ?? 0) | (authSeriesFrame.layers['thermal-velocity']?.support ?? 0) | (lclCell?.support ?? 0);
    return cloudBaseM(rawLcl, sup);
  }, [authSeriesFrame]);

  const liftMsl = routeTpUnreached ? null : cardValues ? (cardValues.noLift ? null : cardValues.liftMslM) : (localSpatial?.liftM ?? null);
  const dryLiftMsl = routeTpUnreached ? null : (localSpatial?.dryLiftM ?? liftMsl);
  const lclMsl = routeTpUnreached ? null : cardValues
    ? (cardValues.cloudBase ? cardValues.liftMslM : (authSeriesLclM !== undefined ? authSeriesLclM : (localSpatial?.lclM ?? null)))
    : (authSeriesLclM !== undefined ? authSeriesLclM : (localSpatial?.lclM ?? null));
  const climbMps = routeTpUnreached ? null : (cardValues ? cardValues.climbMps : (localSpatial?.climb ?? null));
  const ceilingIsBase = Boolean(cardValues?.cloudBase || (lclMsl !== null && liftMsl !== null && Math.abs(lclMsl - liftMsl) < 25));

  const visibilityCell = forecast.expired || outsideHere || seriesFailedHere || routeTpUnreached ? undefined : authSeriesFrame?.layers.visibility;
  const hour = useMemo(() => assessedHourPresentation({
    values: cardValues,
    units: intent.units,
    sectors: activeSite?.wind,
    sectorsEstimated: activeSite?.windEstimated,
    visibility: visibilityCell
  }), [cardValues, intent.units, activeSite?.wind, activeSite?.windEstimated, visibilityCell]);
  const activeSiteName = activeSite && 'name' in activeSite && activeSite.name ? activeSite.name : '';
  const fallbackWindSpd = localSpatial?.wU != null && localSpatial.wV !== null ? Math.hypot(localSpatial.wU, localSpatial.wV) : null;
  const fallbackWindDir = fallbackWindSpd !== null && fallbackWindSpd > WIND_DIRECTION_MIN_MPS ? ((Math.atan2(-localSpatial!.wU!, -localSpatial!.wV!) * 180) / Math.PI + 360) % 360 : null;

  const cueText = useMemo(() => (hour.stars ? hazardCue(hour.stars, cardValues, intent.units, hour.rough, hour.visibility).text : null), [hour.stars, hour.rough, hour.visibility, cardValues, intent.units]);

  const placeTitle = glideState
    ? (glideState.from.name || `${glideState.from.lat.toFixed(3)}°, ${glideState.from.lon.toFixed(3)}°`)
    : activeTp && !routeTpHopped
      ? (activeSiteName || activeTp.label)
      : (routeFocus?.name || (pointMatchesSelected ? point.location : '') || pendingHop?.name || activeSiteName || (selectedAt ? `${selectedAt.lat.toFixed(3)}°, ${selectedAt.lon.toFixed(3)}°` : ''));
  const groundText = formatMslAlt(groundM, intent.units);
  const rawModelId = (pointMatchesSelected && validPointSeries ? point.seriesBuild?.manifest.model : undefined) ?? forecast.build?.manifest.model ?? null;
  const modelLabel = rawModelId ? (MODEL_OPTIONS.find(m => m.modelId === rawModelId)?.label ?? rawModelId) : null;
  const modelCredit = !forecast.expired ? modelCreditHtml(rawModelId) : undefined;
  const isOffline = !isOnline || Boolean(build?.fromDevice);
  const isLateRun = Boolean(runAge && build && lateRun(build.manifest.model, build.manifest.cycle));
  const hasCatalogSite = useMemo(() => launchPois.some(p => !p.own) || Boolean(activeSite && !('own' in activeSite && activeSite.own)), [launchPois, activeSite]);

  const windDir = routeTpUnreached ? null : (cardValues?.windFromDeg ?? fallbackWindDir);
  const windSpd = routeTpUnreached ? null : (cardValues?.windMps ?? fallbackWindSpd);
  const gustSpd = !routeTpUnreached && cardValues?.gustMps != null ? (windSpd != null ? Math.max(cardValues.gustMps, windSpd) : cardValues.gustMps) : null;
  const spdUnit = windSpeedUnitLabel(intent.units);
  const dispSpd = windSpd !== null && Number.isFinite(windSpd) ? displayedWindSpeed(windSpd, intent.units) : null;
  const dispGust = gustSpd !== null && Number.isFinite(gustSpd) ? displayedGustSpeed(gustSpd, intent.units) : null;
  const isTail = hour.tail || (!hour.lee && (cardValues?.windMps == null || cardValues?.windFromDeg == null) && windDir !== null && windSpd !== null && tailWind({ wind: activeSite?.wind, windEstimated: activeSite?.windEstimated }, { mps: windSpd, fromDeg: windDir }));
  const windOffSuffix = hour.lee ? ' · Lee' : isTail ? ' · Tailwind' : '';
  const windText = dispSpd !== null || dispGust !== null
    ? `${windDir !== null ? `${compassPoint(windDir)} ` : ''}${dispSpd ?? ''}${dispGust !== null ? `${dispSpd !== null ? ' ' : ''}G${dispGust}` : ''} ${spdUnit}${windOffSuffix}`
    : null;
  const windTitle = useMemo(() => { const gw = gustSpd !== null ? gustWindowLabel(cardValues?.gustWindowH) : null; return gw ? `Gusts ${gw}` : undefined; }, [gustSpd, cardValues?.gustWindowH]);
  const windSw = useMemo(() => (windSpd === null && gustSpd === null ? null : hour.off ? HAZARD_SWATCH : gustSwatch(gustSpd ?? windSpd ?? 0, cardValues?.launchGustKmh, GUST_CROSS_KMH)), [windSpd, gustSpd, hour.off, cardValues?.launchGustKmh]);

  const liftLabel = formatMslAlt(liftMsl, intent.units), lclLabel = formatMslAlt(lclMsl, intent.units);
  const climbSw = climbSwatch(climbMps), climbText = climbMps !== null && climbMps > CLIMB_LABEL_MIN_MPS ? formatClimbRate(climbMps, intent.units) : null;
  const canGlideFromTol = liftMsl !== null && groundM !== null && liftMsl > groundM + GLIDE_START_MIN_AGL_M;
  const glideStartMsl = useMemo(() => {
    if (glideFromTol && canGlideFromTol && liftMsl !== null) return liftMsl;
    if (glideState?.startM != null) return glideState.startM;
    return groundM !== null && Number.isFinite(groundM) ? groundM + (coldUrlQuery?.glide?.settings?.extraM ?? GLIDE_DEFAULT_SETTINGS.extraM) : null;
  }, [glideFromTol, canGlideFromTol, liftMsl, glideState?.startM, groundM, coldUrlQuery]);

  const activeGlideMode = glideState?.mode ?? coldUrlQuery?.glide?.mode ?? DEFAULT_GLIDE_MODE;
  const baseGlideSettings = useMemo(() => glideState?.settings ?? coldUrlQuery?.glide?.settings ?? { ...GLIDE_DEFAULT_SETTINGS, ratio: glideRatio }, [glideState?.settings, coldUrlQuery, glideRatio]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setRoute(routePlan?.turnpoints ?? [], routeIdx);
    const verdict = hourLaunchHazard(hour.stars), weatherHazard = verdict.mark !== 'clear';
    renderer.setPointFocus({
      eastM: pointOffset[0], northM: pointOffset[1],
      siteName: activeSiteName || (pointMatchesSelected ? point.location : '') || undefined,
      liftMslM: liftMsl, dryLiftMslM: dryLiftMsl, lclMslM: lclMsl, climbMps,
      rawWStarMps: localSpatial?.rawWStar ?? null,
      noLift: cardValues ? Boolean(cardValues.noLift) : (localSpatial ? localSpatial.liftM === null : false),
      weatherHazard, weatherCaution: !weatherHazard && verdict.caution,
      windSectors: activeSite?.wind, windEstimated: activeSite?.windEstimated,
      surfaceWindFromDeg: routeTpUnreached ? null : windDir, surfaceWindMps: routeTpUnreached ? null : windSpd,
      aloftWind: routeTpUnreached ? null : (cardValues?.aloft ?? null),
      launchGustKmh: routeTpUnreached ? null : (cardValues?.launchGustKmh ?? null),
      pointLevels: routeTpUnreached ? [] : selectedPointLevels,
      animate: !reducedMotion
    });
    renderer.setLayers({
      lift: showLift, clouds: showClouds, wind: showWind, ridge: showRidge,
      glide: showGlide && !forecast.expired && !routeTpUnreached,
      glideRatio, glideSettings: baseGlideSettings, glideMode: activeGlideMode, glideStartMsl,
      airspace: showAirspace, reducedMotion, imperial: altitudeFeet
    });
    syncCameraUrl();
    if (!showGlide || !selectedAt || forecast.expired || routeTpUnreached) {
      setBasinGlide(null); renderer.setGlideFlight(null);
      return;
    }
    const fromMeta = { lat: selectedAt.lat, lon: selectedAt.lon, ...(placeTitle ? { name: placeTitle } : {}) };
    const makeSnap = (overrides: Partial<SnowglobeGlideState>): SnowglobeGlideState => ({
      from: fromMeta, groundM, startM: glideStartMsl, ratio: glideRatio, settings: { ...baseGlideSettings, ratio: glideRatio },
      mode: activeGlideMode, to: null, arrivalM: null, distanceM: null, missing: null, path: [], frameId: selectedFrameId, ...overrides
    });
    if (!glideTarget) { const idle = makeSnap({}); setBasinGlide(idle); renderer.setGlideFlight(idle); return; }

    const targetLocal = terrain ? latLonToLocal(terrain.center, terrain.metresPerLon, glideTarget) : null;
    const solved = targetLocal ? renderer.solveGlideTarget(targetLocal[0], targetLocal[1]) : null;
    const evaluatedUnreachableInBasin = Boolean(
      targetLocal && Math.hypot(targetLocal[0], targetLocal[1]) <= SNOWGLOBE_RADIUS_M * 0.94 &&
      (activeGlideMode === 'Still air' || (activeSpatial?.spatialReady && !renderer.isGlideMissingWind()))
    );
    const canFallbackTo2D = Boolean(
      !glideFromTol && !forecast.expired && !evaluatedUnreachableInBasin && glideState && !glideState.pending &&
      (!glideState.frameId || glideState.frameId === selectedFrameId) && Math.abs(glideState.ratio - glideRatio) < GLIDE_RATIO_TOLERANCE &&
      glideState.to && Math.abs(glideState.to.lat - glideTarget.lat) < 1e-5 && Math.abs(glideState.to.lon - glideTarget.lon) < 1e-5 &&
      (glideState.path.length >= 2 || Boolean(glideState.missing))
    );
    let next: SnowglobeGlideState;
    if (solved) next = makeSnap({ startM: solved.startM, to: glideTarget, arrivalM: solved.arrivalM, distanceM: solved.distanceM, path: solved.path });
    else if (canFallbackTo2D && glideState) next = glideState;
    else {
      const distM = targetLocal ? Math.hypot(targetLocal[0] - pointOffset[0], targetLocal[1] - pointOffset[1]) : null;
      const windMissing = activeGlideMode !== 'Still air' && (!activeSpatial?.spatialReady || !activeSpatial.spatialWind?.windValid || activeSpatial.levels.length < 2 || renderer.isGlideMissingWind());
      next = makeSnap({ to: glideTarget, distanceM: distM, missing: loadingTerrain || loadingForecast ? null : (windMissing ? 'Wind gap' : 'Out of reach') });
    }
    setBasinGlide(next); renderer.setGlideFlight(next);
  }, [
    pointOffset, activeSiteName, pointMatchesSelected, point.location, liftMsl, dryLiftMsl, lclMsl, climbMps,
    cardValues, localSpatial, hour.stars, activeSite?.wind, activeSite?.windEstimated, routeTpUnreached, windDir, windSpd,
    selectedPointLevels, showLift, showClouds, showWind, showRidge, showGlide, glideRatio, glideStartMsl, glideFromTol,
    glideTarget, showAirspace, reducedMotion, glideState, baseGlideSettings, activeGlideMode, forecast.expired,
    selectedAt, selectedFrameId, placeTitle, groundM, terrain, loadingTerrain, loadingForecast, activeSpatial, altitudeFeet, glideSolveTick, routePlan, routeIdx, syncCameraUrl
  ]);

  const valid2DGlideFallback = glideState && !glideState.pending && (!glideState.frameId || glideState.frameId === selectedFrameId) ? glideState : null;
  const activeGlide = showGlide && !forecast.expired && !routeTpUnreached ? (basinGlide ?? valid2DGlideFallback) : null;
  const arrivalReady = Boolean(activeGlide?.to && (activeGlide.arrivalM !== null || activeGlide.missing));
  const arrivalLowThreshold = Math.max(GLIDE_CLEARANCE_M, activeGlide?.settings.minArrival ?? 0);

  useLayoutEffect(() => { if (lastAnchorsRef.current) syncAnchorDom(lastAnchorsRef.current); }, [liftLabel, lclLabel, ceilingIsBase, arrivalReady, intent.units, syncAnchorDom]);

  const toggleGlide = useCallback(() => setShowGlide(prev => { const next = !prev; if (next) rendererRef.current?.ensureGlideFraming(); return next; }), []);
  const cycleGlideRatio = useCallback(() => {
    urlRatioSeedRef.current = undefined;
    setGlideRatio(cur => {
      const next = GLIDE_RATIOS[(GLIDE_RATIOS.findIndex(r => r >= cur) + 1) % GLIDE_RATIOS.length]!;
      snowglobeGlide.peek()?.setRatio?.(next);
      return next;
    });
  }, []);
  const clearGlideTarget = useCallback(() => { setGlideTarget(null); snowglobeGlide.peek()?.pick?.(null); }, []);

  const handleShare3D = useCallback(() => {
    cameraMovedRef.current = true;
    syncCameraUrl();
    if (commands.shareView) { commands.shareView(); return; }
    const text = formatShareText(showGlide ? { kind: 'glide', fromName: placeTitle || undefined } : { kind: 'point', place: placeTitle }, validMs, forecast.timeZone);
    shareLink({ url: withSnowglobeUrl(window.location.href), text, hint: msg => commands.hint(msg) });
  }, [commands, syncCameraUrl, showGlide, placeTitle, validMs, forecast.timeZone]);

  const handleRetryForecast = useCallback(() => {
    framesCacheRef.current.clear(); firstFrameLoadedRef.current = false; completedSeriesKeyRef.current = '';
    pendingPreviewCloudsRef.current = null; debounceElapsedForRef.current = '';
    setSeriesFailedKey(''); setForecastRetryTick(n => n + 1);
    const retryName = (activeSiteName || (pointMatchesSelected ? point.location : '') || pendingHop?.name) || undefined;
    if (!buildRef.current && !forecast.expired && !forecast.resolving && !forecast.pendingModel) {
      if (selectedAt && !glideState && !routeOpen.peek()) commands.pickPoint?.(selectedAt, retryName);
      void commands.selectModel(intent.model, true);
      return;
    }
    if (point.open && pointMatchesSelected && point.failed && selectedAt) commands.pickPoint?.(selectedAt, retryName);
  }, [point.open, pointMatchesSelected, point.failed, point.location, selectedAt, commands, activeSiteName, pendingHop?.name, forecast.expired, forecast.resolving, forecast.pendingModel, glideState, intent.model]);

  const forecastMissing = !loadingTerrain && !terrainError && !loadingForecast && !effectiveLoadingSeries
    && !forecast.expired && !outsideHere && !routeTpUnreached && (seriesFailedHere || ((!activeSpatial || !activeSpatial.hasForecastData) && !cardValues));
  const assessmentPending = !forecast.expired && !outsideHere && !forecastMissing && !routeTpUnreached && !cardValues
    && (loadingForecast || effectiveLoadingSeries || Boolean(windText) || showGlide);
  const seriesBusyForHour = loadingSeries || autoSwitchingDomain || (pointSessionLoading && (!cardValues || !selectedSeriesFrame));

  return (
    <section ref={rootRef} id="snowglobe-view" class="sg-root" aria-label={placeTitle ? `3D view, ${placeTitle}` : '3D view'} style={footPx !== null ? { '--sg-foot': `${footPx}px` } : undefined}>
      <SnowglobeHeader
        headRef={headRef} backBtnRef={backBtnRef} onClose={onClose} onShare={handleShare3D}
        placeTitle={placeTitle} groundText={groundText} modelLabel={modelLabel} modelId={forecast.build?.manifest.model}
        isOffline={isOffline} runAge={runAge} isLateRun={isLateRun} busy={(loadingTerrain || loadingForecast || seriesBusyForHour) && !terrainError}
        expired={forecast.expired} outsideHere={outsideHere} forecastMissing={forecastMissing} onRetryForecast={handleRetryForecast}
        routePlan={routePlan} activeTp={activeTp} routeIdx={routeIdx} routeTpUnreached={routeTpUnreached}
        onStepTurnpoint={d => stepTurnpoint(d)} stars={hour.stars} rough={hour.rough} visibility={hour.visibility}
        cueText={cueText} assessmentPending={assessmentPending} sheared={Boolean(cardValues?.sheared)}
        windText={windText} windTitle={windTitle} windSw={windSw} showGlide={showGlide} glideRatio={glideRatio}
        activeGlide={activeGlide} onCycleGlideRatio={cycleGlideRatio} canGlideFromTol={canGlideFromTol}
        glideFromTol={glideFromTol} onToggleGlideFromTol={() => setGlideFromTol(v => !v)} onClearGlideTarget={clearGlideTarget}
        climbText={climbText} climbSw={climbSw} ceilingIsBase={ceilingIsBase} lclLabel={lclLabel} liftLabel={liftLabel}
        showRidgeWarn={showRidge && ridgeUnknown} showAirspaceWarn={showAirspace && airspaceUnknown} units={intent.units}
      />
      <canvas ref={canvasRef} tabIndex={0} class="sg-canvas" aria-label={placeTitle ? `3D terrain, ${placeTitle}` : '3D terrain'} aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + -" {...gestures} />
      <SnowglobePins
        dom={pinDom} liftLabel={liftLabel} lclLabel={lclLabel} climbText={climbText} climbBg={climbSw?.bg}
        ceilingIsBase={ceilingIsBase} activeGlide={activeGlide} arrivalReady={arrivalReady} arrivalLowThreshold={arrivalLowThreshold} units={intent.units}
        onSelectTurnpoint={idx => stepTurnpoint(idx, true)}
        onSelectPoi={pIdx => { const poi = launchPoisRef.current[pIdx]; if (poi) jumpLaunchTo({ lat: poi.lat, lon: poi.lon }, poi.name); }}
      />
      {terrainError ? <div class="sg-error glass" role="alert"><span>No terrain</span><button type="button" class="sg-chip sg-chip-btn" onClick={() => setTerrainRetryTick(n => n + 1)}>Retry</button></div> : null}
      <SnowglobeDock
        showLift={showLift} onToggleLift={() => setShowLift(v => !v)} showClouds={showClouds} onToggleClouds={() => setShowClouds(v => !v)}
        showWind={showWind} onToggleWind={() => setShowWind(v => !v)} showRidge={showRidge} onToggleRidge={() => setShowRidge(v => !v)}
        showGlide={showGlide} onToggleGlide={toggleGlide} showAirspace={showAirspace} onToggleAirspace={() => setShowAirspace(v => !v)}
      />
      <SnowglobeCredits creditRef={creditRef} modelCredit={modelCredit} credits={credits} hasCatalogSite={hasCatalogSite} showOpenAip={showAirspace && airspaceCount > 0} />
    </section>
  );
}
