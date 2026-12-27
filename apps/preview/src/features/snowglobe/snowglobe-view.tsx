import {
  ApiClient,
  baseUnitSystem,
  formatAltitude,
  formatClimbRate,
  lateRun,
  outsideCoverageLabel,
  pointCardValues,
  PointSeriesController,
  shortTimeZoneNameAt,
  zoneDateKey,
  type DisplayUnits,
  type GeoPoint,
  type PointFrame,
  type PointSeries
} from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { renderedFrames } from '@av/contracts/publication';
import {
  cloudBaseM,
  compassPoint,
  displayedGustSpeed,
  displayedWindSpeed,
  windSpeedUnitLabel
} from '@av/contracts/units';
import { useComputed } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PreviewCommands } from '../../app/preview-commands';
import { routeOpen } from '../../app/route-wiring';
import { apiBaseUrl, type Services } from '../../app/services';
import {
  setOnBeforeSnowglobeClose,
  setSnowglobeLiveUrlConfig,
  snowglobeGlide,
  snowglobeRoute,
  snowglobeUrlConfig,
  snowglobeZoom,
  withSnowglobeUrl,
  type SnowglobeGlideState
} from '../../app/snowglobe-state';
import { starFigure } from '../../layers/bands';
import { formatVisibility, REDUCED_VISIBILITY_M } from '../../layers/visibility';
import { COARSE_MEDIA, prefersReducedMotion } from '../../platform/layout';
import { lruSet } from '../../platform/lru';
import { online } from '../../platform/network';
import type { PreviewStore } from '../../stores/app-store';
import { distanceText, formatClearance } from '../../ui/distance';
import { Glyph } from '../../ui/glyphs';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { modelCreditHtml } from '../map/basemap';
import { formatShareText, shareLink } from '../navigation/share-link';
import { previewQuery } from '../navigation/url-state';
import { crestWind } from '../point/point-crest';
import { pointHourFrame } from '../point/point-weather';
import {
  assessedHourPresentation,
  cardHour,
  cardWeekday,
  EdgeBadge,
  gustWindowLabel,
  hazardCue,
  roseFit,
  ShearBadge,
  TierPill,
  Verdict
} from '../point/point-widgets';
import { climbSwatch, gustSwatch, HAZARD_SWATCH, windSwatch } from '../point/tier-colours';
import {
  cumulativeM,
  decodeRoute,
  DEFAULT_SPEED_KMH,
  flightMs,
  nearestFrame,
  type RouteFrame
} from '@av/client/route/model';
import { GUST_CROSS_KMH, tailWind } from '../sites/launch-fit';
import type { SiteCatalog } from '../sites/site-catalog';
import {
  bilerpGrid,
  buildSnowglobeFrameData,
  extractLevels,
  loadSnowglobeDayFrames,
  resolveDaylightFrames,
  sunDirectionWorld,
  WIND_GRID_SIDE,
  type ForecastApiSeam,
  type SnowglobeFrameData
} from './snowglobe-data';
import { SnowglobeRenderer, type SnowglobeAnchors, type SnowglobeRouteTurnpoint } from './snowglobe-gl';
import {
  clearSnowglobeTileCaches,
  FIELD_TEX_SIDE,
  latLonToLocal,
  loadSnowglobeAirspace3D,
  loadSnowglobeLaunchPois,
  loadSnowglobeRidge,
  loadSnowglobeSatellite,
  loadSnowglobeTerrain,
  localToLatLon,
  SNOWGLOBE_RADIUS_M,
  type SnowglobeLaunchPoi,
  type SnowglobeTerrain,
  type TileRequestSource
} from './snowglobe-tiles';
import './snowglobe.css';

type SnowglobeServices = Pick<Services, 'api' | 'mapSource'> & {
  readonly pointSeries?: PointSeriesController;
  readonly sites?: () => SiteCatalog | null;
};
const GLIDE_RATIOS = [6, 8, 10, 12] as const;
const MAX_CACHED_3D_FRAMES = 16;

const SAFE_ANCHOR_RE = /<a\s+[^>]*href="([^"<>\s]+)"[^>]*>([^<]{1,120})<\/a>/gi;
const ENTITY_RE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g;
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  copy: '©',
  ndash: '–',
  mdash: '—',
  nbsp: ' '
};

function decodeHtmlEntities(input: string): string {
  return input.replace(ENTITY_RE, (full, dec?: string, hex?: string, named?: string) => {
    if (dec) {
      const cp = Number.parseInt(dec, 10);
      return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (hex) {
      const cp = Number.parseInt(hex, 16);
      return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (named) return NAMED_ENTITIES[named.toLowerCase()] ?? full;
    return full;
  });
}

function safeHttpsHref(raw: string): string | null {
  try {
    const u = new URL(decodeHtmlEntities(raw));
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

function renderCreditNodes(creditHtml: string): ComponentChildren[] {
  const nodes: ComponentChildren[] = [];
  let last = 0, key = 0;
  for (const match of creditHtml.matchAll(SAFE_ANCHOR_RE)) {
    const idx = match.index ?? 0;
    if (idx > last) nodes.push(decodeHtmlEntities(creditHtml.slice(last, idx)));
    const label = decodeHtmlEntities(match[2]!);
    const href = safeHttpsHref(match[1]!);
    if (href) {
      nodes.push(
        <a key={key++} href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
      );
    } else {
      nodes.push(label);
    }
    last = idx + match[0].length;
  }
  if (last < creditHtml.length) nodes.push(decodeHtmlEntities(creditHtml.slice(last)));
  return nodes;
}

function plainCreditText(creditHtml: string): string {
  return decodeHtmlEntities(creditHtml.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

/** 3D terrain views read altitudes in MSL so launch, climb column, Top of Lift, and Cloud base share one vertical datum. */
function formatMslAlt(mslM: number | null | undefined, units: DisplayUnits): string | null {
  if (mslM === null || mslM === undefined || !Number.isFinite(mslM)) return null;
  return `${formatAltitude(mslM, units)} MSL`;
}

function isSeriesOutsideDomain(series: PointSeries | null | undefined): boolean {
  if (!series) return false;
  const st = (series as { readonly siteTerrain?: { readonly status?: string } }).siteTerrain;
  if (st?.status === 'outside-domain') return true;
  return Boolean(series.frames.length) && series.frames.every(frame => {
    const layers = Object.values(frame.layers);
    return layers.length > 0 && layers.every(layer => layer.status === 'outside-domain');
  });
}

function frameHasUsableData(frame: PointFrame | undefined): boolean {
  if (!frame) return false;
  return Object.values(frame.layers).some(layer => layer.status === 'valid' || layer.status === 'no-usable-lift');
}

export function SnowglobeView({
  store,
  commands,
  services,
  onClose
}: {
  readonly store: PreviewStore;
  readonly commands: PreviewCommands;
  readonly services?: SnowglobeServices;
  readonly onClose: () => void;
}) {
  const point = useComputed(() => store.view.point.value).value;
  const forecast = useComputed(() => store.view.forecast.value).value;
  const intent = useComputed(() => store.view.intent.value).value;
  const runAge = useComputed(() => store.view.notices.value.runAge).value;
  const isOnline = useComputed(() => online.value).value;
  const glideState = useComputed(() => snowglobeGlide.value).value;
  const liveRoute = useComputed(() => snowglobeRoute.value).value;
  const liveUrlCfg = useComputed(() => snowglobeUrlConfig.value).value;
  const initUrlCfg = useMemo(() => snowglobeUrlConfig.peek(), []);

  const api: ForecastApiSeam = useMemo(
    () => services?.api ?? new ApiClient({ baseUrl: apiBaseUrl }),
    [services?.api]
  );
  const tileSource: TileRequestSource | undefined = services?.mapSource;
  const baseUrl = services?.mapSource.baseUrl ?? apiBaseUrl;
  const siteCatalog = services?.sites?.() ?? null;

  const rootRef = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLElement>(null);
  const backBtnRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<SnowglobeRenderer | null>(null);
  const framesCacheRef = useRef<Map<string, SnowglobeFrameData>>(new Map());
  const inFlightFramesRef = useRef<Set<string>>(new Set());

  const [reducedMotion, setReducedMotion] = useState(() => prefersReducedMotion());
  const [showLift, setShowLift] = useState(() => intent.liftVisible);
  const [showClouds, setShowClouds] = useState(() => intent.cloudsVisible);
  const [showWind, setShowWind] = useState(() => intent.windVisible);
  const [showRidge, setShowRidge] = useState(() => initUrlCfg?.ridge ?? intent.ridge);
  const [showGlide, setShowGlide] = useState(() => snowglobeGlide.peek() !== null || Boolean(initUrlCfg?.glide));
  const [glideRatio, setGlideRatio] = useState(() => initUrlCfg?.glideRatio ?? snowglobeGlide.peek()?.ratio ?? 8);
  const [glideFromTol, setGlideFromTol] = useState(() => Boolean(initUrlCfg?.glideFromTol));
  const [glideTarget, setGlideTarget] = useState<GeoPoint | null>(() => initUrlCfg?.glideTo ?? snowglobeGlide.peek()?.to ?? null);
  const [showAirspace, setShowAirspace] = useState(() =>
    AIRSPACE_TAG !== '' && Boolean(initUrlCfg?.airspace ?? (intent.airspaceVisible || point.airspace || point.airspaceNearby))
  );
  const [routeIdx, setRouteIdx] = useState(0);
  const [routeFocus, setRouteFocus] = useState<{ readonly at: GeoPoint; readonly name?: string } | null>(null);
  const [basinGlide, setBasinGlide] = useState<SnowglobeGlideState | null>(() => snowglobeGlide.peek());
  const [glideSolveTick, setGlideSolveTick] = useState(0);
  const [autoOrbit, setAutoOrbit] = useState(
    () => initUrlCfg?.azimuthDeg === undefined && initUrlCfg?.elevDeg === undefined && !prefersReducedMotion()
  );
  const [playingDay, setPlayingDay] = useState(false);
  const [terrain, setTerrain] = useState<SnowglobeTerrain | null>(null);
  const [loadingTerrain, setLoadingTerrain] = useState(true);
  const [terrainError, setTerrainError] = useState(false);
  const [terrainRetryTick, setTerrainRetryTick] = useState(0);
  const [loadingForecast, setLoadingForecast] = useState(false);
  const [forecastRetryTick, setForecastRetryTick] = useState(0);
  const [activeSpatial, setActiveSpatial] = useState<SnowglobeFrameData | null>(null);
  const [fetchedSeries, setFetchedSeries] = useState<{ readonly key: string; readonly series: PointSeries } | null>(null);
  const [seriesFailedKey, setSeriesFailedKey] = useState('');
  const [loadingSeries, setLoadingSeries] = useState(false);
  const [credits, setCredits] = useState<readonly string[]>([]);
  const [launchPois, setLaunchPois] = useState<readonly SnowglobeLaunchPoi[]>([]);
  const [airspaceCount, setAirspaceCount] = useState(0);
  const [airspaceUnknown, setAirspaceUnknown] = useState(false);
  const [ridgeUnknown, setRidgeUnknown] = useState(false);
  const [footPx, setFootPx] = useState<number | null>(null);

  const didHopRef = useRef(false);
  const urlRatioSeedRef = useRef<number | undefined>(initUrlCfg?.glideRatio);
  const prevGlideRatioRef = useRef<number | null>(snowglobeGlide.peek()?.ratio ?? null);
  const launchPoisRef = useRef<readonly SnowglobeLaunchPoi[]>([]);
  launchPoisRef.current = launchPois;
  const compassRefs = useRef<Array<HTMLSpanElement | null>>([null, null, null, null]);
  const rungRefs = useRef<Array<HTMLDivElement | null>>([null, null, null]);
  const poiRefs = useRef<Array<HTMLButtonElement | null>>([null, null, null, null, null, null, null, null]);
  const poiPickIdxRef = useRef<number[]>([-1, -1, -1, -1, -1, -1, -1, -1]);
  const tpRefs = useRef<Array<HTMLButtonElement | null>>([null, null, null, null, null, null]);
  const tpPickIdxRef = useRef<number[]>([-1, -1, -1, -1, -1, -1]);
  const airspaceRefs = useRef<Array<HTMLDivElement | null>>([null, null, null]);
  const valleyLzRef = useRef<HTMLDivElement | null>(null);
  const liftPinRef = useRef<HTMLDivElement | null>(null);
  const lclPinRef = useRef<HTMLDivElement | null>(null);
  const arrivalPinRef = useRef<HTMLDivElement | null>(null);
  const lastAnchorsRef = useRef<SnowglobeAnchors | null>(null);
  const unitsRef = useRef(intent.units);
  unitsRef.current = intent.units;

  useEffect(() => {
    const framesCache = framesCacheRef.current;
    setOnBeforeSnowglobeClose(() => {
      if (didHopRef.current && !snowglobeGlide.peek()) {
        commands.revealPoint();
      }
    });
    return () => {
      setOnBeforeSnowglobeClose(null);
      framesCache.clear();
      clearSnowglobeTileCaches();
    };
  }, [commands]);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!liveUrlCfg) return;
    if (liveUrlCfg.azimuthDeg !== undefined || liveUrlCfg.elevDeg !== undefined) {
      setAutoOrbit(false);
      rendererRef.current?.setCameraAngles(liveUrlCfg.azimuthDeg, liveUrlCfg.elevDeg);
    }
    if (liveUrlCfg.glide !== undefined) setShowGlide(liveUrlCfg.glide);
    if (liveUrlCfg.glideRatio !== undefined) setGlideRatio(liveUrlCfg.glideRatio);
    if (liveUrlCfg.glideFromTol !== undefined) setGlideFromTol(liveUrlCfg.glideFromTol);
    if (liveUrlCfg.glideTo !== undefined) setGlideTarget(liveUrlCfg.glideTo ?? null);
    if (liveUrlCfg.ridge !== undefined) setShowRidge(liveUrlCfg.ridge);
    if (liveUrlCfg.airspace !== undefined && AIRSPACE_TAG !== '') setShowAirspace(liveUrlCfg.airspace);
  }, [liveUrlCfg]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => {
      const next = mql.matches;
      setReducedMotion(next);
      if (next) {
        setAutoOrbit(false);
        setPlayingDay(false);
      }
    };
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    backBtnRef.current?.focus({ preventScroll: true });
    snowglobeZoom.value = factor => rendererRef.current?.zoomBy(factor);
    return () => {
      snowglobeZoom.value = null;
    };
  }, []);

  // Direct rAF DOM fast-path: updates GPU translate3d coordinates & visibility with zero Preact VDOM re-renders.
  const syncAnchorDom = useCallback((a: SnowglobeAnchors) => {
    lastAnchorsRef.current = a;
    const placeEl = (el: HTMLElement | null, pt: { readonly x: number; readonly y: number; readonly visible: boolean } | null, show = true) => {
      if (!el) return;
      if (!pt || !pt.visible || !show) {
        el.hidden = true;
        return;
      }
      el.hidden = false;
      el.style.setProperty('--sg-x', `${pt.x.toFixed(2)}px`);
      el.style.setProperty('--sg-y', `${pt.y.toFixed(2)}px`);
    };

    for (let i = 0; i < 4; i++) {
      placeEl(compassRefs.current[i] ?? null, a.compass[i] ?? null);
    }

    const curUnits = unitsRef.current;
    const unitLab = windSpeedUnitLabel(curUnits);
    for (let i = 0; i < 3; i++) {
      const el = rungRefs.current[i] ?? null;
      const r = a.windRungs[i];
      if (!el) continue;
      if (!r) {
        el.hidden = true;
        continue;
      }
      el.hidden = false;
      el.dataset.tier = r.tier;
      const sw = windSwatch(r.speedMps);
      if (sw) el.style.setProperty('--swatch-bg', sw.bg);
      el.style.setProperty('--sg-x', `${r.x.toFixed(2)}px`);
      el.style.setProperty('--sg-y', `${r.y.toFixed(2)}px`);
      const fromDeg = ((Math.atan2(-r.u, -r.v) * 180) / Math.PI + 360) % 360;
      const spd = displayedWindSpeed(r.speedMps, curUnits);
      const altTxt = formatAltitude(r.altitudeM, curUnits);
      const span = el.lastElementChild;
      const nextText = `${altTxt} MSL · ${compassPoint(fromDeg)} ${spd} ${unitLab}`;
      if (span && span.textContent !== nextText) span.textContent = nextText;
    }

    placeEl(liftPinRef.current, a.lift, Boolean(liftPinRef.current?.dataset.ready));
    placeEl(lclPinRef.current, a.lcl, Boolean(lclPinRef.current?.dataset.ready));
    placeEl(arrivalPinRef.current, a.glideArrival, Boolean(arrivalPinRef.current?.dataset.ready));

    const lzEl = valleyLzRef.current;
    if (lzEl) {
      const lz = a.valleyLz;
      if (!lz) {
        lzEl.hidden = true;
      } else {
        lzEl.hidden = false;
        lzEl.dataset.tier = lz.tier;
        lzEl.toggleAttribute('data-strong', lz.strong);
        const sw = windSwatch(lz.speedMps);
        if (sw) lzEl.style.setProperty('--swatch-bg', sw.bg);
        lzEl.style.setProperty('--sg-x', `${lz.x.toFixed(2)}px`);
        lzEl.style.setProperty('--sg-y', `${lz.y.toFixed(2)}px`);
        const fromDeg = ((Math.atan2(-lz.u, -lz.v) * 180) / Math.PI + 360) % 360;
        const spd = displayedWindSpeed(lz.speedMps, curUnits);
        const text = `LZ · ${compassPoint(fromDeg)} ${spd} ${unitLab}`;
        const span = lzEl.lastElementChild;
        if (span && span.textContent !== text) span.textContent = text;
      }
    }

    for (let i = 0; i < 3; i++) {
      const asEl = airspaceRefs.current[i] ?? null;
      const item = a.airspaces[i];
      if (!asEl) continue;
      if (!item) {
        asEl.hidden = true;
        continue;
      }
      asEl.hidden = false;
      asEl.dataset.kind = item.kind;
      asEl.toggleAttribute('data-clip', item.clips);
      asEl.style.setProperty('--sg-x', `${item.x.toFixed(2)}px`);
      asEl.style.setProperty('--sg-y', `${item.y.toFixed(2)}px`);
      const span = asEl.lastElementChild;
      if (span && span.textContent !== item.label) span.textContent = item.label;
    }

    for (let i = 0; i < 6; i++) {
      const tpBtn = tpRefs.current[i] ?? null;
      const item = a.turnpoints[i];
      if (!tpBtn) continue;
      if (!item) {
        tpBtn.hidden = true;
        tpPickIdxRef.current[i] = -1;
        continue;
      }
      tpBtn.hidden = false;
      tpPickIdxRef.current[i] = item.idx;
      tpBtn.setAttribute('aria-pressed', item.active ? 'true' : 'false');
      tpBtn.style.setProperty('--sg-x', `${item.x.toFixed(2)}px`);
      tpBtn.style.setProperty('--sg-y', `${item.y.toFixed(2)}px`);
      if (tpBtn.textContent !== item.label) {
        tpBtn.textContent = item.label;
        tpBtn.setAttribute('aria-label', item.label);
      }
    }

    const curPois = launchPoisRef.current;
    for (let i = 0; i < 8; i++) {
      const btn = poiRefs.current[i] ?? null;
      const item = a.pois[i];
      const poi = item ? curPois[item.idx] : undefined;
      if (!btn) continue;
      if (!item || !poi) {
        btn.hidden = true;
        poiPickIdxRef.current[i] = -1;
        continue;
      }
      btn.hidden = false;
      poiPickIdxRef.current[i] = item.idx;
      btn.style.setProperty('--sg-x', `${item.x.toFixed(2)}px`);
      btn.style.setProperty('--sg-y', `${item.y.toFixed(2)}px`);
      const nextTip = poi.name !== poi.shortName ? poi.name.slice(0, 40) : '';
      if (btn.getAttribute('aria-label') !== poi.name) {
        btn.title = nextTip;
        btn.setAttribute('aria-label', poi.name);
      }
      const span = btn.lastElementChild;
      if (span && span.textContent !== poi.shortName) span.textContent = poi.shortName;
    }
  }, []);

  // Expired runs withhold all weather in 3D, matching 2D Field, Wind, Ridge, and Glide.
  const build = forecast.expired ? null : forecast.build;
  const buildId = build?.manifest.buildId ?? '';
  const selectedFrameId = forecast.selectedFrame;
  const frameEntry = useMemo(
    () => build?.manifest.frames.find(f => f.id === selectedFrameId) ?? null,
    [build, selectedFrameId]
  );
  const validMs = frameEntry ? Date.parse(frameEntry.validTime) : (point.validMs ?? null);
  const altitudeFeet = baseUnitSystem(intent.units) === 'imperial';

  const coldUrlQuery = useMemo(
    () => (typeof window !== 'undefined' && window.location.search ? previewQuery(window.location.search, false) : null),
    []
  );

  // Multi-turnpoint XC route plan using single-owner `@av/client/route/model` & `previewQuery` (`url-state.ts`).
  const routePlan = useMemo(() => {
    let points = liveRoute && liveRoute.points.length >= 2 ? liveRoute.points : null;
    let speedMps = liveRoute?.speedMps ?? (DEFAULT_SPEED_KMH / 3.6);
    let startMs = liveRoute?.startMs;
    if (!points && coldUrlQuery?.route) {
      points = decodeRoute(coldUrlQuery.route);
      if (coldUrlQuery.routeSpeed !== null) speedMps = coldUrlQuery.routeSpeed / 3.6;
    }
    if ((startMs === undefined || !Number.isFinite(startMs)) && coldUrlQuery?.routeAt && Number.isFinite(Date.parse(coldUrlQuery.routeAt))) {
      startMs = Date.parse(coldUrlQuery.routeAt);
    }
    if (!points || points.length < 2) return null;
    const cum = liveRoute?.cumulative && liveRoute.cumulative.length === points.length
      ? liveRoute.cumulative
      : cumulativeM(points);
    const totalM = cum[cum.length - 1] ?? 0;
    if (totalM <= 50) return null;

    const rawFrames = build ? renderedFrames(build.manifest) : [];
    const routeFrames: RouteFrame[] = rawFrames.map((fr, idx) => {
      const vMs = Date.parse(fr.validTime);
      const nextMs = idx + 1 < rawFrames.length ? Date.parse(rawFrames[idx + 1]!.validTime) : NaN;
      const stepMs = Number.isFinite(nextMs) && nextMs > vMs ? nextMs - vMs : undefined;
      return { id: fr.id, validMs: vMs, ...(stepMs ? { stepMs } : {}) };
    });
    const baseStartMs = startMs !== undefined && Number.isFinite(startMs)
      ? startMs
      : (validMs ?? (routeFrames[0]?.validMs ?? Date.now()));
    const blockedAtM = liveRoute?.blockedAtM ?? null;

    const turnpoints: Array<SnowglobeRouteTurnpoint & { readonly frameId: string | null; readonly atM: number; readonly blocked: boolean }> = points.map((pt, i) => {
      const defaultLab = i === 0 ? 'Start' : i === points!.length - 1 ? 'Goal' : `TP${i}`;
      const label = pt.name?.trim() || defaultLab;
      const atM = cum[i] ?? 0;
      const dtMs = flightMs(cum, atM, Math.max(1, speedMps), liveRoute?.legSpeedMps, liveRoute?.speedSpans);
      const blocked = (blockedAtM !== null && atM > 0 && atM >= blockedAtM - 1e-3) || !Number.isFinite(dtMs);
      const etaMs = !blocked && Number.isFinite(dtMs) ? baseStartMs + dtMs : NaN;
      const frameId = Number.isFinite(etaMs) ? nearestFrame(routeFrames, etaMs) : null;
      return { lat: pt.lat, lon: pt.lon, label, frameId, atM, blocked };
    });
    return { turnpoints, totalM };
  }, [liveRoute, coldUrlQuery, build, validMs]);

  const selectedAt: GeoPoint | null = useMemo(() => {
    if (glideState) return { lat: glideState.from.lat, lon: glideState.from.lon };
    if (coldUrlQuery?.glide) return { lat: coldUrlQuery.glide.from.lat, lon: coldUrlQuery.glide.from.lon };
    if (routeFocus) return routeFocus.at;
    if (point.at) return point.at;
    if (routePlan?.turnpoints.length) {
      const tp = routePlan.turnpoints[Math.min(routeIdx, routePlan.turnpoints.length - 1)]!;
      return { lat: tp.lat, lon: tp.lon };
    }
    if (forecast.mapCenter) return { lat: forecast.mapCenter.lat, lon: forecast.mapCenter.lng };
    return null;
  }, [glideState, coldUrlQuery, routeFocus, point.at, routePlan, routeIdx, forecast.mapCenter]);

  const [basinOrigin, setBasinOrigin] = useState<GeoPoint | null>(() =>
    selectedAt && Number.isFinite(selectedAt.lat) && Number.isFinite(selectedAt.lon)
      ? { lat: selectedAt.lat, lon: selectedAt.lon }
      : null
  );
  useEffect(() => {
    if (!selectedAt || !Number.isFinite(selectedAt.lat) || !Number.isFinite(selectedAt.lon)) return;
    setBasinOrigin(prev => {
      if (!prev) return { lat: selectedAt.lat, lon: selectedAt.lon };
      const mPerLon = Math.max(1e-3, Math.cos(prev.lat * (Math.PI / 180))) * 111_320;
      const [eastM, northM] = latLonToLocal(prev, mPerLon, selectedAt);
      if (Math.hypot(eastM, northM) <= 11_500) return prev;
      return { lat: selectedAt.lat, lon: selectedAt.lon };
    });
  }, [selectedAt]);

  const atLat = basinOrigin?.lat ?? selectedAt?.lat ?? NaN;
  const atLon = basinOrigin?.lon ?? selectedAt?.lon ?? NaN;

  const pointOffset = useMemo((): [number, number] => {
    const base = terrain?.center ?? basinOrigin;
    if (!base || !selectedAt || !Number.isFinite(selectedAt.lat) || !Number.isFinite(selectedAt.lon)) return [0, 0];
    const mPerLon = terrain?.metresPerLon ?? Math.max(1e-3, Math.cos(base.lat * (Math.PI / 180))) * 111_320;
    return latLonToLocal(base, mPerLon, selectedAt);
  }, [terrain, basinOrigin, selectedAt]);

  const pointMatchesSelected = Boolean(
    point.at &&
    selectedAt &&
    Math.hypot(point.at.lat - selectedAt.lat, point.at.lon - selectedAt.lon) < 0.004
  );
  const validPointSeries = useMemo(() => {
    if (!pointMatchesSelected || !point.series || !build || point.failed || point.outside) return null;
    if (point.seriesBuild && point.seriesBuild.manifest.buildId !== build.manifest.buildId) return null;
    return point.series;
  }, [pointMatchesSelected, point.series, point.seriesBuild, point.failed, point.outside, build]);

  const hasLivePointCard = Boolean(
    pointMatchesSelected &&
    !point.failed &&
    !point.outside &&
    !point.busy &&
    point.card &&
    validMs !== null &&
    point.validMs === validMs &&
    build &&
    (!point.seriesBuild || point.seriesBuild.manifest.buildId === build.manifest.buildId)
  );

  // Clear stale 3D frames immediately whenever the active forecast build changes or expires.
  const forecastLoadCountRef = useRef(0);
  const seriesLoadCountRef = useRef(0);
  useEffect(() => {
    framesCacheRef.current.clear();
    inFlightFramesRef.current.clear();
    if (!build) {
      forecastLoadCountRef.current = 0;
      const ms = validMs ?? Date.now();
      const sun = Number.isFinite(atLat) && Number.isFinite(atLon)
        ? sunDirectionWorld({ lat: atLat, lon: atLon }, ms)
        : ([0.35, 0.72, -0.58, 42] as [number, number, number, number]);
      rendererRef.current?.setFrame(null, sun);
      setActiveSpatial(null);
      setLoadingForecast(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildId]);

  const activeTp = routePlan && routePlan.turnpoints.length >= 2
    ? routePlan.turnpoints[Math.min(routeIdx, routePlan.turnpoints.length - 1)] ?? null
    : null;
  const routeTpHopped = Boolean(
    routeFocus && activeTp && Math.hypot(routeFocus.at.lat - activeTp.lat, routeFocus.at.lon - activeTp.lon) >= 1e-4
  );
  const routeTpUnreached = Boolean(routePlan && activeTp && !routeTpHopped && !activeTp.frameId);

  // Load `PointSeries` safety assessment for `selectedAt` when `PointCard` is closed (Glide 3D, Route 3D, or cold `&3d=1` links).
  const selectedAtKey = selectedAt ? `${buildId}:${selectedAt.lat.toFixed(4)},${selectedAt.lon.toFixed(4)}` : '';
  useEffect(() => {
    if (!build || !selectedAt || routeTpUnreached || validPointSeries || hasLivePointCard || (pointMatchesSelected && (point.failed || point.outside))) {
      setLoadingSeries(false);
      return;
    }
    if (fetchedSeries?.key === selectedAtKey) {
      setLoadingSeries(false);
      return;
    }
    const held = services?.pointSeries?.held(build, selectedAt);
    const loader = held ?? api.pointSeries?.(build, selectedAt, { visibility: true });
    if (!loader) {
      setLoadingSeries(false);
      return;
    }
    const ac = new AbortController();
    seriesLoadCountRef.current += 1;
    setLoadingSeries(true);
    setSeriesFailedKey('');
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      seriesLoadCountRef.current = Math.max(0, seriesLoadCountRef.current - 1);
      if (seriesLoadCountRef.current === 0) setLoadingSeries(false);
    };
    const apply = (series: PointSeries) => {
      if (!ac.signal.aborted) {
        setSeriesFailedKey('');
        setFetchedSeries({ key: selectedAtKey, series });
      }
    };
    void loader.load('day', ac.signal, { onProgress: apply })
      .then(apply, () => {
        if (!ac.signal.aborted) setSeriesFailedKey(selectedAtKey);
      })
      .finally(finish);
    return () => {
      ac.abort();
      finish();
      if (!held) loader.dispose();
    };
  }, [build, selectedAt, selectedAtKey, routeTpUnreached, validPointSeries, hasLivePointCard, pointMatchesSelected, point.failed, point.outside, fetchedSeries?.key, services?.pointSeries, api, forecastRetryTick]);

  const effectivePointSeries = validPointSeries ?? (fetchedSeries?.key === selectedAtKey ? fetchedSeries.series : null);

  // Mark `#app[data-snowglobe]` before paint so 2D map chrome steps aside cleanly while `#clock-foot` stays active.
  useLayoutEffect(() => {
    const appEl = rootRef.current?.closest<HTMLElement>('.app') ?? document.getElementById('app');
    if (!appEl) return;
    appEl.dataset.snowglobe = '';
    return () => { delete appEl.dataset.snowglobe; };
  }, []);

  // Measure `#clock-foot` and `.sg-head` heights dynamically so `#snowglobe-view` and 3D pins never overlap chrome.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const clockFoot = document.getElementById('clock-foot');
    const headEl = headRef.current;
    const ro = new ResizeObserver(() => {
      if (clockFoot) {
        const h = Math.round(clockFoot.getBoundingClientRect().height);
        if (h > 40) setFootPx(h);
      }
      if (headEl) {
        const hb = Math.round(headEl.getBoundingClientRect().bottom);
        if (hb > 40) rendererRef.current?.setHeadClearancePx(hb);
      }
    });
    if (clockFoot) {
      const h = Math.round(clockFoot.getBoundingClientRect().height);
      if (h > 40) setFootPx(h);
      ro.observe(clockFoot);
    }
    if (headEl) {
      const hb = Math.round(headEl.getBoundingClientRect().bottom);
      if (hb > 40) rendererRef.current?.setHeadClearancePx(hb);
      ro.observe(headEl);
    }
    return () => ro.disconnect();
  }, []);

  const dayKey = useMemo(
    () => (validMs !== null && Number.isFinite(validMs) ? zoneDateKey(validMs, forecast.timeZone) : ''),
    [validMs, forecast.timeZone]
  );
  const dayAnchorMsRef = useRef<number | null>(validMs);
  if (validMs !== null && Number.isFinite(validMs)) dayAnchorMsRef.current = validMs;

  const daylight = useMemo(() => {
    if (!build || !Number.isFinite(atLat) || !Number.isFinite(atLon)) return [];
    return resolveDaylightFrames(build, { lat: atLat, lon: atLon }, dayAnchorMsRef.current, forecast.timeZone);
    // Keyed on `dayKey` so scrubbing hours within the same local day never recreates `daylight` or aborts warming.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [build, atLat, atLon, dayKey, forecast.timeZone]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const isMobile = typeof window.matchMedia === 'function' && window.matchMedia(COARSE_MEDIA).matches;
    let renderer: SnowglobeRenderer;
    try {
      renderer = new SnowglobeRenderer(canvas, isMobile, syncAnchorDom);
    } catch {
      commands.hint('3D unavailable', 'warn');
      onClose();
      return;
    }
    rendererRef.current = renderer;
    if (initUrlCfg?.azimuthDeg !== undefined || initUrlCfg?.elevDeg !== undefined) {
      renderer.setCameraAngles(initUrlCfg.azimuthDeg, initUrlCfg.elevDeg);
    }
    if (headRef.current) {
      const hb = Math.round(headRef.current.getBoundingClientRect().bottom);
      if (hb > 40) renderer.setHeadClearancePx(hb);
    }
    renderer.start();
    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [syncAnchorDom, initUrlCfg, commands, onClose]);

  useEffect(() => {
    if (!glideState) {
      prevGlideRatioRef.current = null;
      return;
    }
    setShowGlide(true);
    if (urlRatioSeedRef.current !== undefined) {
      const seeded = urlRatioSeedRef.current;
      urlRatioSeedRef.current = undefined;
      prevGlideRatioRef.current = glideState.ratio;
      setGlideRatio(seeded);
      if (Math.abs(glideState.ratio - seeded) > 0.05) glideState.setRatio?.(seeded);
    } else if (prevGlideRatioRef.current !== glideState.ratio) {
      prevGlideRatioRef.current = glideState.ratio;
      setGlideRatio(glideState.ratio);
    }
    if (glideState.to) setGlideTarget(glideState.to);
  }, [glideState]);

  useEffect(() => {
    rendererRef.current?.setAutoOrbit(autoOrbit && !reducedMotion);
  }, [autoOrbit, reducedMotion]);

  // Load DEM, progressive satellite drape, and catalogued + saved launch POIs whenever the 30 km basin origin shifts.
  const ridgeLoadedForRef = useRef('');
  const airspaceLoadedForRef = useRef('');
  useEffect(() => {
    if (!Number.isFinite(atLat) || !Number.isFinite(atLon)) return;
    const ac = new AbortController();
    const isMobile = typeof window.matchMedia === 'function' && window.matchMedia(COARSE_MEDIA).matches;
    const validIso = validMs !== null && Number.isFinite(validMs) ? new Date(validMs).toISOString() : null;
    setLoadingTerrain(true);
    setTerrainError(false);
    setTerrain(null);
    setActiveSpatial(null);
    setLaunchPois([]);
    setCredits([]);
    setAirspaceCount(0);
    setAirspaceUnknown(false);
    setRidgeUnknown(false);
    ridgeLoadedForRef.current = '';
    airspaceLoadedForRef.current = '';
    framesCacheRef.current.clear();
    inFlightFramesRef.current.clear();
    forecastLoadCountRef.current = 0;
    setLoadingForecast(false);

    void loadSnowglobeTerrain({ lat: atLat, lon: atLon }, ac.signal)
      .then(loadedTerrain => {
        if (ac.signal.aborted) return;
        if (!loadedTerrain) {
          rendererRef.current?.clearTerrain();
          setLoadingTerrain(false);
          setTerrainError(true);
          return;
        }
        setTerrain(loadedTerrain);
        rendererRef.current?.setTerrain(loadedTerrain);
        setLoadingTerrain(false);
        setGlideSolveTick(n => n + 1);

        if (intent.satelliteVisible) {
          void loadSnowglobeSatellite(
            loadedTerrain,
            intent.satelliteSeason,
            validIso,
            isMobile,
            ac.signal,
            (satCanvas, satCredits) => {
              if (ac.signal.aborted) return;
              rendererRef.current?.setSatelliteCanvas(satCanvas);
              setCredits(satCredits);
            }
          );
        }

        void loadSnowglobeLaunchPois(loadedTerrain, ac.signal, siteCatalog, intent.sitesVisible).then(pois => {
          if (ac.signal.aborted) return;
          setLaunchPois(pois);
          rendererRef.current?.setLaunchPois(pois);
        });
      })
      .catch(() => {
        if (!ac.signal.aborted) {
          rendererRef.current?.clearTerrain();
          setLoadingTerrain(false);
          setTerrainError(true);
        }
      });

    return () => ac.abort();
    // `validMs` is read once per basin load for initial `auto` quarter; scrubbing hours must not reload DEM/satellite.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atLat, atLon, intent.satelliteVisible, intent.satelliteSeason, intent.sitesVisible, tileSource, baseUrl, siteCatalog, terrainRetryTick]);

  // Lazy-load 50 m ridge response tiles when Ridge is toggled on.
  useEffect(() => {
    if (!showRidge || !terrain) {
      setRidgeUnknown(false);
      return;
    }
    const key = `${terrain.center.lat},${terrain.center.lon}`;
    if (ridgeLoadedForRef.current === key) return;
    const ac = new AbortController();
    void loadSnowglobeRidge(terrain, tileSource, baseUrl, ac.signal).then(ridge => {
      if (ac.signal.aborted) return;
      if (ridge) {
        ridgeLoadedForRef.current = ridge.unknown ? '' : key;
        setRidgeUnknown(ridge.unknown);
        rendererRef.current?.setRidgeGrid(ridge.side, ridge.rgba);
      } else {
        ridgeLoadedForRef.current = '';
        setRidgeUnknown(true);
      }
    });
    return () => ac.abort();
  }, [showRidge, terrain, tileSource, baseUrl, isOnline]);

  // Pressure-height levels for Flight Level (`FL`) airspace resolution at the active Clock hour.
  const activePressureLevels = useMemo(() => {
    const sFrame = effectivePointSeries?.frames.find(f => f.id === selectedFrameId);
    if (sFrame?.profile?.status === 'valid' && sFrame.profile.levels.length > 0) {
      return sFrame.profile.levels;
    }
    if (pointMatchesSelected && point.levels?.length) return point.levels;
    if (activeSpatial?.levels.length) {
      return activeSpatial.levels.map(l => ({ pressureHpa: l.pressureHpa, heightM: l.heightM }));
    }
    return undefined;
  }, [effectivePointSeries, selectedFrameId, pointMatchesSelected, point.levels, activeSpatial]);

  // Lazy-load 3D OpenAIP airspace volumes when Airspace is active in the 30 km basin.
  useEffect(() => {
    if (!showAirspace || AIRSPACE_TAG === '' || !terrain) {
      setAirspaceUnknown(false);
      return;
    }
    const flKey = activePressureLevels?.length
      ? `${selectedFrameId ?? ''}:${Math.round(activePressureLevels[0]?.heightM ?? 0)}`
      : 'std';
    const key = `${terrain.center.lat.toFixed(4)},${terrain.center.lon.toFixed(4)},${flKey}`;
    if (airspaceLoadedForRef.current === key) return;
    const ac = new AbortController();
    void loadSnowglobeAirspace3D(terrain, activePressureLevels, ac.signal).then(res => {
      if (!ac.signal.aborted) {
        airspaceLoadedForRef.current = res.unknown ? '' : key;
        setAirspaceCount(res.volumes.length);
        setAirspaceUnknown(res.unknown);
        rendererRef.current?.setAirspaceVolumes(res.volumes);
      }
    });
    return () => ac.abort();
  }, [showAirspace, terrain, activePressureLevels, selectedFrameId, isOnline]);

  // Sync 3D Multi-Turnpoint XC Route cylinders & course ribbon into the renderer.
  useEffect(() => {
    rendererRef.current?.setRoute(routePlan?.turnpoints ?? [], routeIdx);
  }, [routePlan, routeIdx, terrain]);

  const daylightKey = useMemo(() => daylight.map(d => d.id).join(','), [daylight]);
  const selectedRef = useRef(selectedFrameId);
  selectedRef.current = selectedFrameId;
  const validMsRef = useRef(validMs);
  validMsRef.current = validMs;

  // Load & warm the active day's spatial 3D frames via `ApiClient` (`samples` & `profile`), keyed by `${buildId}:${frameId}`.
  useEffect(() => {
    if (!build || !terrain || !daylight.length || routeTpUnreached) {
      if (forecastLoadCountRef.current === 0) setLoadingForecast(false);
      return;
    }
    const bId = build.manifest.buildId;
    const cacheKey = (fid: string) => `${bId}:${fid}`;
    const priority = selectedRef.current ?? daylight[0]!.id;
    const priorityCached = framesCacheRef.current.get(cacheKey(priority))?.spatialReady;
    const alreadyCached = daylight.filter(d => framesCacheRef.current.get(cacheKey(d.id))?.spatialReady).length;
    if (priorityCached && alreadyCached === daylight.length) {
      if (forecastLoadCountRef.current === 0) setLoadingForecast(false);
      return;
    }

    const ac = new AbortController();
    const inFlight = inFlightFramesRef.current;
    const cachedPriority = framesCacheRef.current.get(cacheKey(priority));
    if (!cachedPriority?.spatialReady) {
      const seriesFrame = effectivePointSeries?.frames.find(f => f.id === priority);
      const ms = validMsRef.current ?? Date.now();
      if (seriesFrame && frameHasUsableData(seriesFrame)) {
        const fallbackFrame = buildSnowglobeFrameData(priority, ms, terrain, null, seriesFrame, null);
        rendererRef.current?.setFrame(fallbackFrame, sunDirectionWorld(terrain.center, ms));
        setActiveSpatial(fallbackFrame);
        setGlideSolveTick(n => n + 1);
      }
    }

    const first = daylight.find(d => d.id === priority) ?? daylight[0]!;
    const firstKey = cacheKey(first.id);
    inFlight.add(firstKey);
    forecastLoadCountRef.current += 1;
    setLoadingForecast(true);
    let fgSettled = false;
    const finishFg = () => {
      if (fgSettled) return;
      fgSettled = true;
      forecastLoadCountRef.current = Math.max(0, forecastLoadCountRef.current - 1);
      if (forecastLoadCountRef.current === 0) setLoadingForecast(false);
    };
    void loadSnowglobeDayFrames({
      api,
      build,
      terrain,
      daylight,
      priorityFrameId: priority,
      pointSeries: effectivePointSeries,
      isCached: fid => Boolean(framesCacheRef.current.get(cacheKey(fid))?.spatialReady),
      signal: ac.signal,
      onFrame: frameData => {
        lruSet(framesCacheRef.current, cacheKey(frameData.frameId), frameData, MAX_CACHED_3D_FRAMES);
        if (frameData.frameId === first.id) {
          inFlight.delete(firstKey);
          finishFg();
        }
        if (frameData.frameId === selectedRef.current) {
          const sun = sunDirectionWorld(terrain.center, frameData.validMs);
          rendererRef.current?.setFrame(frameData, sun);
          setActiveSpatial(frameData);
          setLoadingForecast(false);
          setGlideSolveTick(n => n + 1);
        }
      }
    }).finally(() => {
      inFlight.delete(firstKey);
      finishFg();
    });

    return () => {
      ac.abort();
      inFlight.delete(firstKey);
      finishFg();
    };
    // `daylightKey` captures `daylight` frame identity cleanly across hours of the same local day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, build, terrain, daylightKey, effectivePointSeries, forecastRetryTick, routeTpUnreached]);

  // Clock scrub response: push build-pinned cached frame, synthesize from `effectivePointSeries`, or fetch uncached night/off-day hour once.
  useEffect(() => {
    if (!selectedFrameId || !Number.isFinite(atLat) || !Number.isFinite(atLon)) return;
    const ms = validMs ?? Date.now();
    const sun = sunDirectionWorld({ lat: atLat, lon: atLon }, ms);
    if (!build || routeTpUnreached) {
      rendererRef.current?.setFrame(null, sun);
      setActiveSpatial(null);
      setLoadingForecast(false);
      return;
    }
    const cKey = `${build.manifest.buildId}:${selectedFrameId}`;
    const hit = framesCacheRef.current.get(cKey);
    if (hit?.spatialReady) {
      rendererRef.current?.setFrame(hit, sun);
      setActiveSpatial(hit);
      setLoadingForecast(false);
      setGlideSolveTick(n => n + 1);
      return;
    }
    if (terrain) {
      const inFlight = inFlightFramesRef.current;
      const seriesFrame = effectivePointSeries?.frames.find(f => f.id === selectedFrameId);
      if (seriesFrame && frameHasUsableData(seriesFrame)) {
        const quick = buildSnowglobeFrameData(selectedFrameId, ms, terrain, null, seriesFrame, null);
        rendererRef.current?.setFrame(quick, sun);
        setActiveSpatial(quick);
        setGlideSolveTick(n => n + 1);
        if (inFlight.has(cKey)) {
          setLoadingForecast(true);
          return;
        }
      } else {
        rendererRef.current?.setFrame(null, sun);
        setActiveSpatial(null);
        if (inFlight.has(cKey)) {
          setLoadingForecast(true);
          return;
        }
      }
      const ac = new AbortController();
      inFlight.add(cKey);
      forecastLoadCountRef.current += 1;
      setLoadingForecast(true);
      let scrubSettled = false;
      const finishScrub = () => {
        if (scrubSettled) return;
        scrubSettled = true;
        forecastLoadCountRef.current = Math.max(0, forecastLoadCountRef.current - 1);
        if (forecastLoadCountRef.current === 0) setLoadingForecast(false);
      };
      void loadSnowglobeDayFrames({
        api,
        build,
        terrain,
        daylight: [{ id: selectedFrameId, validMs: ms }],
        priorityFrameId: selectedFrameId,
        pointSeries: effectivePointSeries,
        signal: ac.signal,
        onFrame: frameData => {
          lruSet(framesCacheRef.current, `${build.manifest.buildId}:${frameData.frameId}`, frameData, MAX_CACHED_3D_FRAMES);
          if (frameData.frameId === selectedRef.current) {
            rendererRef.current?.setFrame(frameData, sunDirectionWorld(terrain.center, frameData.validMs));
            setActiveSpatial(frameData);
            setGlideSolveTick(n => n + 1);
          }
          finishScrub();
        }
      }).finally(() => {
        inFlight.delete(cKey);
        finishScrub();
      });
      return () => {
        ac.abort();
        inFlight.delete(cKey);
        finishScrub();
      };
    }
    rendererRef.current?.setSun(sun);
  }, [selectedFrameId, validMs, atLat, atLon, terrain, build, api, effectivePointSeries, forecastRetryTick, routeTpUnreached]);

  // Daylight progression player: steps the Clock across today's rendered daylight frames, pausing when tab is hidden.
  useEffect(() => {
    if (!playingDay || daylight.length < 2) return;
    const curId = selectedRef.current;
    if (!daylight.some(d => d.id === curId)) {
      commands.selectFrameId(daylight[0]!.id, 'replace');
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const nowId = selectedRef.current;
      const idx = daylight.findIndex(d => d.id === nowId);
      const next = daylight[(idx + 1) % daylight.length]!;
      commands.selectFrameId(next.id, 'replace');
    }, 1150);
    return () => window.clearInterval(timer);
  }, [playingDay, daylight, commands]);

  useEffect(() => {
    if (!playingDay) return;
    const clockEl = document.getElementById('clock-foot');
    if (!clockEl) return;
    const stop = () => setPlayingDay(false);
    clockEl.addEventListener('pointerdown', stop, { passive: true });
    clockEl.addEventListener('wheel', stop, { passive: true });
    return () => {
      clockEl.removeEventListener('pointerdown', stop);
      clockEl.removeEventListener('wheel', stop);
    };
  }, [playingDay]);

  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchDist = useRef<number | null>(null);
  const pinchMidY = useRef<number | null>(null);
  const clickStartRef = useRef<{ x: number; y: number; t: number; moved: boolean; multi: boolean; dismissedPop: boolean } | null>(null);

  const onPointerDown = useCallback((e: PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dismissedPop = Boolean(typeof document !== 'undefined' && document.querySelector('details.pop[open]'));
    canvas.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      clickStartRef.current = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, multi: false, dismissedPop };
    } else if (clickStartRef.current) {
      clickStartRef.current.multi = true;
    }
    if (pointers.current.size === 2) {
      setAutoOrbit(false);
      const [a, b] = [...pointers.current.values()];
      pinchDist.current = Math.hypot(b!.x - a!.x, b!.y - a!.y);
      pinchMidY.current = (a!.y + b!.y) * 0.5;
    }
  }, []);

  const onPointerMove = useCallback((e: PointerEvent) => {
    const canvas = canvasRef.current;
    const prev = pointers.current.get(e.pointerId);
    if (!prev) {
      if (e.pointerType === 'mouse' && canvas && pointers.current.size === 0) {
        const rect = canvas.getBoundingClientRect();
        const over = rendererRef.current?.updateHover(e.clientX - rect.left, e.clientY - rect.top) ?? false;
        canvas.toggleAttribute('data-hover', over);
      }
      return;
    }
    if (canvas) canvas.removeAttribute('data-hover');
    rendererRef.current?.clearHover();
    const cur = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, cur);

    if (clickStartRef.current && Math.hypot(cur.x - clickStartRef.current.x, cur.y - clickStartRef.current.y) > 6) {
      clickStartRef.current.moved = true;
      setAutoOrbit(false);
    }

    if (pointers.current.size === 1 && clickStartRef.current?.moved) {
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      if (Math.abs(dx) + Math.abs(dy) > 0.5) {
        rendererRef.current?.orbitBy(-dx * 0.0062, dy * 0.005);
      }
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(b!.x - a!.x, b!.y - a!.y);
      const midY = (a!.y + b!.y) * 0.5;
      if (pinchDist.current && pinchDist.current > 8 && dist > 8) {
        rendererRef.current?.zoomBy(pinchDist.current / dist);
      }
      if (pinchMidY.current !== null && Math.abs(midY - pinchMidY.current) > 0.5) {
        rendererRef.current?.orbitBy(0, (midY - pinchMidY.current) * 0.005);
      }
      pinchDist.current = dist;
      pinchMidY.current = midY;
    }
  }, []);

  const jumpLaunchTo = useCallback((geo: GeoPoint, siteName = '') => {
    setGlideTarget(null);
    const curGlide = snowglobeGlide.peek();
    if (curGlide?.moveLaunch) {
      curGlide.pick?.(null);
      curGlide.moveLaunch(geo);
      return;
    }
    if (curGlide) {
      snowglobeGlide.value = null;
    }
    if (routeOpen.peek()) {
      setRouteFocus({ at: geo, ...(siteName ? { name: siteName } : {}) });
      return;
    }
    setRouteFocus(null);
    didHopRef.current = true;
    if (commands.pickPoint) {
      commands.pickPoint(geo, siteName || undefined);
    } else {
      commands.openSite({ lat: geo.lat, lon: geo.lon, name: siteName });
    }
  }, [commands]);

  const stepTurnpoint = useCallback((targetOrDelta: number, absolute = false) => {
    if (!routePlan || routePlan.turnpoints.length < 2) return;
    const count = routePlan.turnpoints.length;
    const nextIdx = absolute
      ? Math.max(0, Math.min(count - 1, targetOrDelta))
      : (routeIdx + targetOrDelta + count) % count;
    const tp = routePlan.turnpoints[nextIdx]!;
    setRouteIdx(nextIdx);
    const geo = { lat: tp.lat, lon: tp.lon };
    if (liveRoute?.scrub) {
      setRouteFocus({ at: geo });
      liveRoute.scrub(tp.atM);
      if (tp.frameId && forecast.selectedFrame !== tp.frameId) {
        commands.selectFrameId(tp.frameId, 'replace');
      }
      return;
    }
    if (routeOpen.peek()) {
      setRouteFocus({ at: geo });
      if (tp.frameId) commands.selectFrameId(tp.frameId, 'replace');
      return;
    }
    setRouteFocus(null);
    didHopRef.current = true;
    commands.pickPoint?.(geo, tp.label);
    if (tp.frameId) {
      commands.selectFrameId(tp.frameId, 'replace');
    }
  }, [routePlan, routeIdx, liveRoute, forecast.selectedFrame, commands]);

  const syncCameraUrl = useCallback(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const ang = renderer.getCameraAngles();
    setSnowglobeLiveUrlConfig({
      azimuthDeg: ang.azimuthDeg,
      elevDeg: ang.elevDeg,
      glide: showGlide,
      glideRatio,
      glideFromTol,
      glideTo: glideTarget,
      ridge: showRidge,
      airspace: showAirspace
    });
  }, [showGlide, glideRatio, glideFromTol, glideTarget, showRidge, showAirspace]);

  const onCanvasKeyDown = useCallback((e: KeyboardEvent) => {
    const altGr = e.ctrlKey && e.altKey && e.key.length === 1 && !/^[a-z]$/i.test(e.key);
    if (e.metaKey || ((e.altKey || e.ctrlKey) && !altGr)) return;
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setAutoOrbit(false);
      renderer.orbitBy(-0.14, 0);
      syncCameraUrl();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setAutoOrbit(false);
      renderer.orbitBy(0.14, 0);
      syncCameraUrl();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setAutoOrbit(false);
      renderer.orbitBy(0, 0.08);
      syncCameraUrl();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setAutoOrbit(false);
      renderer.orbitBy(0, -0.08);
      syncCameraUrl();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      renderer.zoomBy(0.84);
    } else if (e.key === '-') {
      e.preventDefault();
      renderer.zoomBy(1.19);
    }
  }, [syncCameraUrl]);

  const onPointerUp = useCallback((e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) {
      pinchDist.current = null;
      pinchMidY.current = null;
    }
    const press = clickStartRef.current;
    if (pointers.current.size === 0) {
      clickStartRef.current = null;
      if (press?.moved || press?.multi) syncCameraUrl();
    }
    if (
      press &&
      !press.moved &&
      !press.multi &&
      !press.dismissedPop &&
      e.type === 'pointerup' &&
      performance.now() - press.t < 500
    ) {
      const canvas = canvasRef.current;
      if (!canvas || !terrain) return;
      const rect = canvas.getBoundingClientRect();
      const hit = rendererRef.current?.pickTerrain(e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) return;

      if (showGlide && !e.shiftKey) {
        const solved = rendererRef.current?.solveGlideTarget(hit.eastM, hit.northM) ?? null;
        if (solved) {
          const targetGeo = localToLatLon(terrain.center, terrain.metresPerLon, hit.eastM, hit.northM);
          setGlideTarget(targetGeo);
          snowglobeGlide.peek()?.pick?.(targetGeo);
          return;
        }
      }

      const nearPoi = launchPoisRef.current.find(p => Math.hypot(p.eastM - hit.eastM, p.northM - hit.northM) < 300);
      const geo = nearPoi
        ? { lat: nearPoi.lat, lon: nearPoi.lon }
        : localToLatLon(terrain.center, terrain.metresPerLon, hit.eastM, hit.northM);
      jumpLaunchTo(geo, nearPoi?.name ?? '');
    }
  }, [terrain, showGlide, syncCameraUrl, jumpLaunchTo]);

  const onPointerLeave = useCallback(() => {
    canvasRef.current?.removeAttribute('data-hover');
    rendererRef.current?.clearHover();
  }, []);

  const onWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    const factor = Math.exp(Math.max(-0.25, Math.min(0.25, e.deltaY * 0.0012)));
    rendererRef.current?.zoomBy(factor);
  }, []);

  const activeSite = useMemo(() => {
    if (pointMatchesSelected && point.site) return point.site;
    if (!selectedAt) return null;
    const fromCatalog = siteCatalog?.launchAt(selectedAt);
    if (fromCatalog) return fromCatalog;
    return launchPois.find(p => Math.hypot(p.lat - selectedAt.lat, p.lon - selectedAt.lon) < 0.002) ?? null;
  }, [pointMatchesSelected, point.site, selectedAt, siteCatalog, launchPois]);

  const localDemM = terrain ? terrain.elevAt(pointOffset[0], pointOffset[1]) : null;
  const groundM = glideState
    ? (glideState.groundM ?? localDemM ?? null)
    : ((activeSite && 'altitude' in activeSite ? activeSite.altitude : undefined)
      ?? (pointMatchesSelected && !point.busy ? point.elevationM : null)
      ?? localDemM
      ?? null);

  const selectedSeriesFrame = useMemo(
    () => (selectedFrameId ? effectivePointSeries?.frames.find(f => f.id === selectedFrameId) : undefined),
    [effectivePointSeries, selectedFrameId]
  );

  const outsideHere = (pointMatchesSelected && Boolean(point.outside)) || isSeriesOutsideDomain(effectivePointSeries);
  const seriesFailedHere = (pointMatchesSelected && point.failed)
    || (!validPointSeries && !hasLivePointCard && seriesFailedKey !== '' && seriesFailedKey === selectedAtKey);

  // Single-owner `PointCardValues`: matches `build` and `validMs` across Point, Glide, Route, and shared links.
  const cardValues = useMemo(() => {
    if (!build || forecast.expired || outsideHere || seriesFailedHere || routeTpUnreached) return null;
    if (hasLivePointCard) return point.card ?? null;
    if (selectedSeriesFrame && frameHasUsableData(selectedSeriesFrame)) {
      return pointCardValues(selectedSeriesFrame, build, {
        aloft: activeSite?.wind ? crestWind(selectedSeriesFrame, groundM) : undefined
      });
    }
    return null;
  }, [build, forecast.expired, outsideHere, seriesFailedHere, routeTpUnreached, hasLivePointCard, point.card, selectedSeriesFrame, activeSite?.wind, groundM]);

  const selectedPointLevels = useMemo(
    () => extractLevels(selectedSeriesFrame).levels,
    [selectedSeriesFrame]
  );

  const localSpatial = useMemo(() => {
    if (!activeSpatial || routeTpUnreached) return null;
    const [eM, nM] = pointOffset;
    const u01 = Math.max(0, Math.min(1, eM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const v01 = Math.max(0, Math.min(1, nM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const mask = bilerpGrid(activeSpatial.liftMask64, FIELD_TEX_SIDE, u01, v01);
    const liftM = mask >= 0.45 ? bilerpGrid(activeSpatial.liftMsl64, FIELD_TEX_SIDE, u01, v01) : null;
    const dryLiftM = mask >= 0.45 ? bilerpGrid(activeSpatial.dryLiftMsl64, FIELD_TEX_SIDE, u01, v01) : null;
    const rawWStar = mask >= 0.45 ? bilerpGrid(activeSpatial.climb64, FIELD_TEX_SIDE, u01, v01) : null;
    const cappedClm = mask >= 0.45 ? bilerpGrid(activeSpatial.cappedClimb64, FIELD_TEX_SIDE, u01, v01) : 0;
    const climb = mask >= 0.45 && cappedClm > 0.02 ? cappedClm : null;
    const lclVal = bilerpGrid(activeSpatial.lclMsl64, FIELD_TEX_SIDE, u01, v01);
    const lclM = Number.isFinite(lclVal) && lclVal > 40 ? lclVal : null;
    const sp = activeSpatial.spatialWind?.windValid ? activeSpatial.spatialWind : null;
    const wU = sp ? bilerpGrid(sp.u10, WIND_GRID_SIDE, u01, v01) : null;
    const wV = sp ? bilerpGrid(sp.v10, WIND_GRID_SIDE, u01, v01) : null;
    return {
      liftM,
      dryLiftM,
      rawWStar,
      climb,
      lclM,
      wU: wU !== null && Number.isFinite(wU) ? wU : null,
      wV: wV !== null && Number.isFinite(wV) ? wV : null
    };
  }, [activeSpatial, pointOffset, routeTpUnreached]);

  const authSeriesFrame = useMemo(
    () => selectedSeriesFrame ?? (pointMatchesSelected && validPointSeries ? pointHourFrame(point) : undefined),
    [selectedSeriesFrame, pointMatchesSelected, validPointSeries, point]
  );
  const authSeriesLclM = useMemo(() => {
    if (!authSeriesFrame || !frameHasUsableData(authSeriesFrame)) return undefined;
    const lclCell = authSeriesFrame.layers['surface-lcl-msl'];
    const rawLcl = lclCell?.status === 'valid' && lclCell.value !== null && Number.isFinite(lclCell.value) ? lclCell.value : null;
    const sup = (authSeriesFrame.layers['usable-lift-msl']?.support ?? 0)
      | (authSeriesFrame.layers['thermal-velocity']?.support ?? 0)
      | (lclCell?.support ?? 0);
    return cloudBaseM(rawLcl, sup);
  }, [authSeriesFrame]);

  // Authoritative ceiling & climb for `selectedAt`: never fall through `localSpatial`'s `null` to a distant `centerLiftMslM`.
  const liftMsl = routeTpUnreached ? null : cardValues
    ? (cardValues.noLift ? null : cardValues.liftMslM)
    : (localSpatial ? localSpatial.liftM : null);
  const dryLiftMsl = routeTpUnreached ? null : (localSpatial?.dryLiftM ?? liftMsl);
  const lclMsl = routeTpUnreached ? null : cardValues
    ? (cardValues.cloudBase ? cardValues.liftMslM : (authSeriesLclM !== undefined ? authSeriesLclM : (localSpatial ? localSpatial.lclM : null)))
    : (authSeriesLclM !== undefined ? authSeriesLclM : (localSpatial ? localSpatial.lclM : null));
  const climbMps = routeTpUnreached ? null : (cardValues ? cardValues.climbMps : (localSpatial ? localSpatial.climb : null));
  const ceilingIsBase = Boolean(
    cardValues?.cloudBase ||
    (lclMsl !== null && liftMsl !== null && Math.abs(lclMsl - liftMsl) < 25)
  );

  const hour = useMemo(
    () => assessedHourPresentation({
      values: cardValues,
      units: intent.units,
      sectors: activeSite?.wind,
      sectorsEstimated: activeSite?.windEstimated
    }),
    [cardValues, intent.units, activeSite?.wind, activeSite?.windEstimated]
  );

  const activeSiteName = activeSite && 'name' in activeSite && activeSite.name ? activeSite.name : '';

  useEffect(() => {
    const fallbackSpd = localSpatial?.wU !== null && localSpatial?.wU !== undefined && localSpatial.wV !== null
      ? Math.hypot(localSpatial.wU, localSpatial.wV)
      : null;
    const fallbackDir = fallbackSpd !== null && fallbackSpd > 0.2
      ? ((Math.atan2(-localSpatial!.wU!, -localSpatial!.wV!) * 180) / Math.PI + 360) % 360
      : null;
    const weatherHazard = !hour.stars
      || hour.stars.status !== 'valid'
      || hour.stars.hazards.length > 0
      || hour.stars.windChecks === 'unknown'
      || hour.stars.hazardInputs === 'missing'
      || hour.stars.missing.length > 0
      || hour.stars.factor === 'hazard-data-missing';
    const weatherCaution = !weatherHazard && Boolean(hour.stars?.cautions?.length);
    rendererRef.current?.setPointFocus({
      eastM: pointOffset[0],
      northM: pointOffset[1],
      siteName: activeSiteName || (pointMatchesSelected ? point.location : '') || undefined,
      liftMslM: liftMsl,
      dryLiftMslM: dryLiftMsl,
      lclMslM: lclMsl,
      climbMps,
      rawWStarMps: localSpatial?.rawWStar ?? null,
      noLift: cardValues ? Boolean(cardValues.noLift) : (localSpatial ? localSpatial.liftM === null : false),
      weatherHazard,
      weatherCaution,
      windSectors: activeSite?.wind,
      windEstimated: activeSite?.windEstimated,
      surfaceWindFromDeg: routeTpUnreached ? null : (cardValues?.windFromDeg ?? fallbackDir),
      surfaceWindMps: routeTpUnreached ? null : (cardValues?.windMps ?? fallbackSpd),
      aloftWind: routeTpUnreached ? null : (cardValues?.aloft ?? null),
      launchGustKmh: routeTpUnreached ? null : (cardValues?.launchGustKmh ?? null),
      pointLevels: routeTpUnreached ? [] : selectedPointLevels,
      animate: !reducedMotion
    });
  }, [pointOffset, activeSiteName, pointMatchesSelected, point.location, liftMsl, dryLiftMsl, lclMsl, climbMps, cardValues, localSpatial, hour.stars, activeSite?.wind, activeSite?.windEstimated, routeTpUnreached, selectedPointLevels, reducedMotion]);

  const visibility = useMemo(() => {
    if (forecast.expired || outsideHere || seriesFailedHere || routeTpUnreached) return null;
    const vis = authSeriesFrame?.layers.visibility;
    return vis?.status === 'valid' && !vis.interpolated && vis.value !== null && vis.value >= 0 && vis.value < REDUCED_VISIBILITY_M
      ? `Surface visibility ${formatVisibility(vis.value, intent.units).text}`
      : null;
  }, [forecast.expired, outsideHere, seriesFailedHere, routeTpUnreached, authSeriesFrame, intent.units]);

  const cueText = useMemo(() => {
    if (!hour.stars) return null;
    const cue = hazardCue(hour.stars, cardValues, intent.units, hour.rough);
    return [cue.text, visibility].filter(Boolean).join(' · ');
  }, [hour.stars, hour.rough, cardValues, intent.units, visibility]);

  const placeTitle = glideState
    ? (glideState.from.name || `${glideState.from.lat.toFixed(3)}°, ${glideState.from.lon.toFixed(3)}°`)
    : activeTp && !routeTpHopped
      ? (activeSiteName || activeTp.label)
      : routeFocus && routeTpHopped
        ? (routeFocus.name || activeSiteName || `${routeFocus.at.lat.toFixed(3)}°, ${routeFocus.at.lon.toFixed(3)}°`)
        : ((pointMatchesSelected ? point.location : '')
          || activeSiteName
          || (selectedAt ? `${selectedAt.lat.toFixed(3)}°, ${selectedAt.lon.toFixed(3)}°` : ''));
  const groundText = groundM !== null && Number.isFinite(groundM)
    ? `${formatAltitude(groundM, intent.units)} MSL`
    : null;
  const rawModelId = (pointMatchesSelected && validPointSeries ? point.seriesBuild?.manifest.model : undefined)
    ?? forecast.build?.manifest.model
    ?? null;
  const modelLabel = rawModelId ? (MODEL_OPTIONS.find(m => m.modelId === rawModelId)?.label ?? rawModelId) : null;
  const modelCredit = !forecast.expired ? modelCreditHtml(rawModelId) : undefined;
  const isOffline = !isOnline || Boolean(build?.fromDevice);
  const isLateRun = Boolean(runAge && build && lateRun(build.manifest.model, build.manifest.cycle));
  const hasCatalogSite = useMemo(
    () => launchPois.some(p => !p.own) || Boolean(activeSite && !('own' in activeSite && activeSite.own)),
    [launchPois, activeSite]
  );

  const fallbackWindSpd = localSpatial?.wU !== null && localSpatial?.wU !== undefined && localSpatial.wV !== null
    ? Math.hypot(localSpatial.wU, localSpatial.wV)
    : null;
  const fallbackWindDir = fallbackWindSpd !== null && fallbackWindSpd > 0.2
    ? ((Math.atan2(-localSpatial!.wU!, -localSpatial!.wV!) * 180) / Math.PI + 360) % 360
    : null;

  const windDir = routeTpUnreached ? null : (cardValues?.windFromDeg ?? fallbackWindDir);
  const windSpd = routeTpUnreached ? null : (cardValues?.windMps ?? fallbackWindSpd);
  const gustSpd = !routeTpUnreached && cardValues?.gustMps != null
    ? (windSpd != null ? Math.max(cardValues.gustMps, windSpd) : cardValues.gustMps)
    : null;
  const spdUnit = windSpeedUnitLabel(intent.units);
  const dispSpd = windSpd !== null && Number.isFinite(windSpd) ? displayedWindSpeed(windSpd, intent.units) : null;
  const dispGust = gustSpd !== null && Number.isFinite(gustSpd)
    ? displayedGustSpeed(gustSpd, intent.units)
    : null;
  const fitInfo = useMemo(
    () => (cardValues ? roseFit(cardValues, { wind: activeSite?.wind, windEstimated: activeSite?.windEstimated }) : null),
    [cardValues, activeSite?.wind, activeSite?.windEstimated]
  );
  const isTail = useMemo(
    () => Boolean(
      !fitInfo?.lee &&
      windDir !== null &&
      windSpd !== null &&
      tailWind({ wind: activeSite?.wind, windEstimated: activeSite?.windEstimated }, { mps: windSpd, fromDeg: windDir })
    ),
    [fitInfo?.lee, windDir, windSpd, activeSite?.wind, activeSite?.windEstimated]
  );
  const showGustInPill = dispGust !== null;
  const windOffSuffix = fitInfo?.lee ? ' · Lee' : isTail ? ' · Tailwind' : '';
  const windText = dispSpd !== null || dispGust !== null
    ? `${windDir !== null ? `${compassPoint(windDir)} ` : ''}${dispSpd !== null ? dispSpd : ''}${showGustInPill ? `${dispSpd !== null ? ' ' : ''}G${dispGust}` : ''} ${spdUnit}${windOffSuffix}`
    : null;
  const windTitle = useMemo(() => {
    const gw = gustSpd !== null ? gustWindowLabel(cardValues?.gustWindowH) : null;
    return gw ? `Gusts ${gw}` : undefined;
  }, [gustSpd, cardValues?.gustWindowH]);
  const windSw = useMemo(() => {
    if (windSpd === null && gustSpd === null) return null;
    if (fitInfo?.off) return HAZARD_SWATCH;
    return gustSwatch(gustSpd ?? windSpd ?? 0, cardValues?.launchGustKmh, GUST_CROSS_KMH);
  }, [windSpd, gustSpd, fitInfo?.off, cardValues?.launchGustKmh]);

  const liftLabel = formatMslAlt(liftMsl, intent.units);
  const lclLabel = formatMslAlt(lclMsl, intent.units);
  const climbSw = climbSwatch(climbMps);
  const climbText = climbMps !== null && climbMps > 0.05 ? formatClimbRate(climbMps, intent.units) : null;

  const canGlideFromTol = liftMsl !== null && groundM !== null && liftMsl > groundM + 80;
  const glideStartMsl = useMemo(() => {
    if (glideFromTol && canGlideFromTol && liftMsl !== null) return liftMsl;
    if (glideState?.startM !== null && glideState?.startM !== undefined) return glideState.startM;
    if (groundM !== null && Number.isFinite(groundM)) return groundM + (coldUrlQuery?.glide?.settings?.extraM ?? 10);
    return null;
  }, [glideFromTol, canGlideFromTol, liftMsl, glideState?.startM, groundM, coldUrlQuery]);

  const activeGlideMode = glideState?.mode ?? coldUrlQuery?.glide?.mode ?? 'Forecast';
  const baseGlideSettings = useMemo(
    () => glideState?.settings ?? coldUrlQuery?.glide?.settings ?? { extraM: 10, ratio: glideRatio, speedKmh: 36, extraSinkMs: 0, minArrival: 0 },
    [glideState?.settings, coldUrlQuery, glideRatio]
  );

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setLayers({
      lift: showLift,
      clouds: showClouds,
      wind: showWind,
      ridge: showRidge,
      glide: showGlide && !forecast.expired && !routeTpUnreached,
      glideRatio,
      glideSettings: baseGlideSettings,
      glideMode: activeGlideMode,
      glideStartMsl,
      airspace: showAirspace,
      reducedMotion,
      imperial: altitudeFeet
    });
    const ang = renderer.getCameraAngles();
    setSnowglobeLiveUrlConfig({
      ...(!autoOrbit ? { azimuthDeg: ang.azimuthDeg, elevDeg: ang.elevDeg } : {}),
      glide: showGlide,
      glideRatio,
      glideFromTol,
      glideTo: glideTarget,
      ridge: showRidge,
      airspace: showAirspace
    });
    if (!showGlide || !selectedAt || forecast.expired || routeTpUnreached) {
      setBasinGlide(null);
      renderer.setGlideFlight(null);
      return;
    }
    const fromMeta = { lat: selectedAt.lat, lon: selectedAt.lon, ...(placeTitle ? { name: placeTitle } : {}) };
    if (!glideTarget) {
      const idle: SnowglobeGlideState = {
        from: fromMeta,
        groundM,
        startM: glideStartMsl,
        ratio: glideRatio,
        settings: { ...baseGlideSettings, ratio: glideRatio },
        mode: activeGlideMode,
        to: null,
        arrivalM: null,
        distanceM: null,
        missing: null,
        path: []
      };
      setBasinGlide(idle);
      renderer.setGlideFlight(idle);
      return;
    }
    const solved = terrain
      ? (() => {
        const [te, tn] = latLonToLocal(terrain.center, terrain.metresPerLon, glideTarget);
        return renderer.solveGlideTarget(te, tn);
      })()
      : null;
    let next: SnowglobeGlideState;
    if (solved) {
      next = {
        from: fromMeta,
        groundM,
        startM: solved.startM,
        ratio: glideRatio,
        settings: { ...baseGlideSettings, ratio: glideRatio },
        mode: activeGlideMode,
        to: glideTarget,
        arrivalM: solved.arrivalM,
        distanceM: solved.distanceM,
        missing: null,
        path: solved.path
      };
    } else if (
      !glideFromTol &&
      !forecast.expired &&
      glideState &&
      Math.abs(glideState.ratio - glideRatio) < 0.05 &&
      glideState.to &&
      Math.abs(glideState.to.lat - glideTarget.lat) < 1e-5 &&
      Math.abs(glideState.to.lon - glideTarget.lon) < 1e-5 &&
      (glideState.path.length >= 2 || Boolean(glideState.missing))
    ) {
      next = glideState;
    } else {
      const distM = terrain
        ? (() => {
          const [te, tn] = latLonToLocal(terrain.center, terrain.metresPerLon, glideTarget);
          return Math.hypot(te - pointOffset[0], tn - pointOffset[1]);
        })()
        : null;
      const windMissing = activeGlideMode !== 'Still air' && (
        !activeSpatial ||
        !activeSpatial.spatialReady ||
        !activeSpatial.spatialWind?.windValid ||
        activeSpatial.levels.length < 2 ||
        renderer.isGlideMissingWind()
      );
      next = {
        from: fromMeta,
        groundM,
        startM: glideStartMsl,
        ratio: glideRatio,
        settings: { ...baseGlideSettings, ratio: glideRatio },
        mode: activeGlideMode,
        to: glideTarget,
        arrivalM: null,
        distanceM: distM,
        missing: loadingTerrain || loadingForecast ? null : (windMissing ? 'Wind gap' : 'Out of reach'),
        path: []
      };
    }
    setBasinGlide(next);
    renderer.setGlideFlight(next);
  }, [
    showLift,
    showClouds,
    showWind,
    showRidge,
    showGlide,
    glideRatio,
    glideStartMsl,
    glideFromTol,
    glideTarget,
    showAirspace,
    autoOrbit,
    reducedMotion,
    glideState,
    baseGlideSettings,
    activeGlideMode,
    forecast.expired,
    routeTpUnreached,
    selectedAt,
    placeTitle,
    groundM,
    terrain,
    pointOffset,
    loadingTerrain,
    loadingForecast,
    activeSpatial,
    altitudeFeet,
    glideSolveTick
  ]);

  const activeGlide = showGlide && !forecast.expired && !routeTpUnreached ? (basinGlide ?? glideState) : null;
  const arrivalReady = Boolean(activeGlide?.to && (activeGlide.arrivalM !== null || activeGlide.missing));
  const arrivalLowThreshold = Math.max(50, activeGlide?.settings.minArrival ?? 0);

  const toggleGlide = useCallback(() => {
    setShowGlide(prev => {
      const next = !prev;
      if (next) rendererRef.current?.ensureGlideFraming();
      return next;
    });
  }, []);

  const cycleGlideRatio = useCallback(() => {
    setGlideRatio(cur => {
      const idx = GLIDE_RATIOS.findIndex(r => r >= cur);
      const next = GLIDE_RATIOS[(idx + 1) % GLIDE_RATIOS.length]!;
      snowglobeGlide.peek()?.setRatio?.(next);
      return next;
    });
  }, []);

  const clearGlideTarget = useCallback(() => {
    setGlideTarget(null);
    snowglobeGlide.peek()?.pick?.(null);
  }, []);

  const handleShare3D = useCallback(() => {
    syncCameraUrl();
    if (commands.shareView) {
      commands.shareView();
      return;
    }
    const href = withSnowglobeUrl(window.location.href);
    const text = formatShareText(
      showGlide
        ? { kind: 'glide', fromName: placeTitle || undefined }
        : { kind: 'point', place: placeTitle },
      validMs,
      forecast.timeZone
    );
    shareLink({ url: href, text, hint: msg => commands.hint(msg) });
  }, [commands, syncCameraUrl, showGlide, placeTitle, validMs, forecast.timeZone]);

  const handleSnapshot3D = useCallback(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    const glCanvas = renderer.renderForCapture();
    const w = glCanvas.width, h = glCanvas.height;
    if (w < 16 || h < 16) return;
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx2d = out.getContext('2d');
    if (!ctx2d) return;
    ctx2d.drawImage(glCanvas, 0, 0);

    const cssW = glCanvas.clientWidth || w;
    const cssH = glCanvas.clientHeight || h;
    const pxScaleX = w / Math.max(1, cssW);
    const pxScaleY = h / Math.max(1, cssH);
    const scale = Math.max(1, Math.min(2.2, w / 900));

    // Composite visible projected 3D HUD tags onto the exported image so shared pictures are self-contained.
    const anchors = lastAnchorsRef.current;
    const drawPill = (cxCss: number, cyCss: number, text: string, borderCss: string, alignAbove = false) => {
      if (!text) return;
      const px = cxCss * pxScaleX;
      const py = (alignAbove ? cyCss - 11 : cyCss) * pxScaleY;
      ctx2d.font = `700 ${Math.round(11 * scale)}px system-ui, -apple-system, sans-serif`;
      const tw = ctx2d.measureText(text).width;
      const pw = Math.round(tw + 14 * scale);
      const ph = Math.round(20 * scale);
      ctx2d.fillStyle = 'rgba(13, 20, 34, 0.86)';
      ctx2d.beginPath();
      ctx2d.roundRect(px - pw * 0.5, py - ph * 0.5, pw, ph, Math.round(10 * scale));
      ctx2d.fill();
      ctx2d.strokeStyle = borderCss;
      ctx2d.lineWidth = Math.max(1, 1.25 * scale);
      ctx2d.stroke();
      ctx2d.fillStyle = '#f8fafc';
      ctx2d.fillText(text, px - tw * 0.5, py + Math.round(4 * scale));
    };

    if (anchors) {
      const unitLab = windSpeedUnitLabel(intent.units);
      for (const c of anchors.compass) {
        if (c.visible) drawPill(c.x, c.y, c.label, c.label === 'N' ? '#ef4444' : 'rgba(255,255,255,0.28)');
      }
      for (const r of anchors.windRungs) {
        const fromDeg = ((Math.atan2(-r.u, -r.v) * 180) / Math.PI + 360) % 360;
        const spd = displayedWindSpeed(r.speedMps, intent.units);
        drawPill(r.x, r.y, `${formatAltitude(r.altitudeM, intent.units)} MSL · ${compassPoint(fromDeg)} ${spd} ${unitLab}`, 'rgba(148,163,184,0.45)');
      }
      if (anchors.lift?.visible && liftLabel && !ceilingIsBase) {
        drawPill(anchors.lift.x, anchors.lift.y, `TOL ${liftLabel}${climbText ? ` · ${climbText}` : ''}`, '#f59e0b');
      }
      if (anchors.lcl?.visible && lclLabel) {
        drawPill(anchors.lcl.x, anchors.lcl.y, `Base ${lclLabel}${ceilingIsBase && climbText ? ` · ${climbText}` : ''}`, '#38bdf8');
      }
      if (anchors.glideArrival?.visible && arrivalReady && activeGlide) {
        const arrTxt = activeGlide.arrivalM !== null
          ? `Arrival ${formatClearance(Math.max(0, activeGlide.arrivalM), intent.units)} AGL`
          : (activeGlide.missing ?? '');
        drawPill(anchors.glideArrival.x, anchors.glideArrival.y, arrTxt, '#38bdf8');
      }
      if (anchors.valleyLz) {
        const lz = anchors.valleyLz;
        const fromDeg = ((Math.atan2(-lz.u, -lz.v) * 180) / Math.PI + 360) % 360;
        drawPill(lz.x, lz.y, `LZ · ${compassPoint(fromDeg)} ${displayedWindSpeed(lz.speedMps, intent.units)} ${unitLab}`, lz.strong ? '#ef4444' : 'rgba(255,255,255,0.35)', true);
      }
      for (const as of anchors.airspaces) {
        drawPill(as.x, as.y, as.label, as.clips || as.kind === 'nogo' ? '#ef4444' : as.kind === 'danger' ? '#f59e0b' : '#38bdf8');
      }
    }

    const pad = Math.round(16 * scale);
    const tzAbbr = validMs !== null ? shortTimeZoneNameAt(validMs, forecast.timeZone) : '';
    const timeStr = validMs !== null
      ? `${cardWeekday(validMs, forecast.timeZone)} ${cardHour(validMs, forecast.timeZone)}${tzAbbr ? ` ${tzAbbr}` : ''}`
      : null;
    const starsStr = forecast.expired
      ? 'Expired'
      : hour.stars
        ? (hour.stars.status === 'hazard'
          ? hour.stars.text
          : hour.stars.stars != null && hour.stars.stars >= 0.5
            ? `${starFigure(hour.stars.stars)}★`
            : hour.stars.text)
        : null;
    const titleLine = [placeTitle, groundText].filter(Boolean).join(' · ');
    const modelAndRun = [modelLabel, !forecast.expired ? runAge : null, isOffline ? 'Offline' : null].filter(Boolean).join(' · ');
    const metaLine = [
      timeStr,
      modelAndRun || null,
      routeTpUnreached ? (activeTp?.blocked ? 'Not reached' : 'Outside coverage') : starsStr,
      !forecast.expired && !routeTpUnreached ? windText : null,
      !forecast.expired && !routeTpUnreached && showGlide
        ? `${glideRatio}:1${activeGlide?.mode === 'Still air' ? ' · Still air' : ''}`
        : (!forecast.expired && !routeTpUnreached ? climbText : null),
      !forecast.expired && !routeTpUnreached && showGlide && activeGlide?.arrivalM != null
        ? `${formatClearance(Math.max(0, activeGlide.arrivalM), intent.units)} AGL`
        : (!forecast.expired && !routeTpUnreached && !ceilingIsBase && liftLabel ? `TOL ${liftLabel}` : null),
      !forecast.expired && !routeTpUnreached && lclLabel ? `Base ${lclLabel}` : null
    ].filter(Boolean).join(' · ');

    ctx2d.font = `700 ${Math.round(17 * scale)}px system-ui, -apple-system, sans-serif`;
    const w1 = ctx2d.measureText(titleLine).width;
    ctx2d.font = `600 ${Math.round(12.5 * scale)}px system-ui, -apple-system, sans-serif`;
    const w2 = ctx2d.measureText(metaLine).width;
    const boxW = Math.min(w - pad * 2, Math.round(Math.max(w1, w2) + 28 * scale));
    const boxH = Math.round(58 * scale);

    ctx2d.fillStyle = 'rgba(13, 20, 34, 0.86)';
    ctx2d.beginPath();
    ctx2d.roundRect(pad, pad, boxW, boxH, Math.round(14 * scale));
    ctx2d.fill();
    ctx2d.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx2d.lineWidth = Math.max(1, scale);
    ctx2d.stroke();

    ctx2d.fillStyle = '#f8fafc';
    ctx2d.font = `700 ${Math.round(16.5 * scale)}px system-ui, -apple-system, sans-serif`;
    ctx2d.fillText(titleLine, pad + Math.round(14 * scale), pad + Math.round(24 * scale), boxW - Math.round(24 * scale));

    ctx2d.fillStyle = '#cbd5e1';
    ctx2d.font = `600 ${Math.round(12.5 * scale)}px system-ui, -apple-system, sans-serif`;
    ctx2d.fillText(metaLine, pad + Math.round(14 * scale), pad + Math.round(44 * scale), boxW - Math.round(24 * scale));

    const creditParts = [
      '© Mapterhorn',
      ...(modelCredit ? [plainCreditText(modelCredit)] : []),
      ...credits.map(plainCreditText).filter(Boolean),
      ...(hasCatalogSite ? ['ParaglidingEarth (CC BY-SA 3.0) · © OpenStreetMap contributors'] : []),
      ...(showAirspace && airspaceCount > 0 ? ['openAIP (CC BY-NC 4.0)'] : [])
    ];
    const stamp = creditParts.join(' · ');
    ctx2d.font = `600 ${Math.round(10.5 * scale)}px system-ui, -apple-system, sans-serif`;
    const maxStampW = w - pad * 2;
    const sw = Math.min(maxStampW, Math.round(ctx2d.measureText(stamp).width + 16 * scale));
    const sh = Math.round(22 * scale);
    ctx2d.fillStyle = 'rgba(13, 20, 34, 0.78)';
    ctx2d.beginPath();
    ctx2d.roundRect(w - sw - pad, h - sh - pad, sw, sh, Math.round(6 * scale));
    ctx2d.fill();
    ctx2d.fillStyle = '#e2e8f0';
    ctx2d.fillText(stamp, w - sw - pad + Math.round(8 * scale), h - pad - Math.round(7 * scale), sw - Math.round(16 * scale));

    const slug = placeTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || '3d';
    const fileName = `av-layers-3d-${slug}.png`;
    out.toBlob(blob => {
      if (!blob) return;
      const file = typeof File === 'function' ? new File([blob], fileName, { type: 'image/png' }) : null;
      const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
      if (file && typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
        void nav.share({ files: [file], title: titleLine }).catch(() => {});
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
      commands.hint('Image saved');
    }, 'image/png');
  }, [
    validMs,
    forecast.timeZone,
    forecast.expired,
    modelLabel,
    modelCredit,
    runAge,
    isOffline,
    routeTpUnreached,
    activeTp?.blocked,
    hour.stars,
    placeTitle,
    groundText,
    windText,
    showGlide,
    glideRatio,
    climbText,
    activeGlide,
    arrivalReady,
    ceilingIsBase,
    intent.units,
    liftLabel,
    lclLabel,
    credits,
    hasCatalogSite,
    showAirspace,
    airspaceCount,
    commands
  ]);

  useLayoutEffect(() => {
    if (lastAnchorsRef.current) syncAnchorDom(lastAnchorsRef.current);
  }, [liftLabel, lclLabel, ceilingIsBase, arrivalReady, intent.units, syncAnchorDom]);

  const forecastMissing = !loadingTerrain && !terrainError && !loadingForecast && !loadingSeries
    && !forecast.expired && !outsideHere && !routeTpUnreached
    && (seriesFailedHere || ((!activeSpatial || !activeSpatial.hasForecastData) && !cardValues));
  const assessmentPending = !forecast.expired && !outsideHere && !forecastMissing && !routeTpUnreached && !cardValues
    && (loadingForecast || loadingSeries || Boolean(windText) || showGlide);

  return (
    <section
      ref={rootRef}
      id="snowglobe-view"
      class="sg-root"
      aria-label={placeTitle ? `3D view, ${placeTitle}` : '3D view'}
      style={footPx !== null ? { '--sg-foot': `${footPx}px` } : undefined}
    >
      <header ref={headRef} class="sg-head glass">
        <button
          ref={backBtnRef}
          type="button"
          class="sg-back"
          aria-label="Back to map"
          title="Back to map"
          onClick={handleClose}
        >
          <Glyph id="back" width={19} height={19} />
        </button>
        <div class="sg-title">
          <div class="sg-place-row">
            {placeTitle ? <strong class="sg-place">{placeTitle}</strong> : null}
            {groundText ? <span class="sg-elev">{groundText}</span> : null}
            {modelLabel ? <span class="sg-elev">{modelLabel}</span> : null}
            {isOffline ? (
              <span class="sg-elev sg-offline" role="img" aria-label="Offline" title="Offline">
                <Glyph id="no-signal" width={11} height={11} />
              </span>
            ) : null}
            {runAge && !forecast.expired ? (
              <span class="sg-elev sg-run-age" data-late={isLateRun ? '' : undefined}>{runAge}</span>
            ) : null}
          </div>
          <div class="sg-metrics" role="group" aria-label="Launch metrics">
            {routePlan && routePlan.turnpoints.length >= 2 && activeTp ? (
              <>
                <button
                  type="button"
                  class="sg-chip sg-chip-btn"
                  aria-label="Previous turnpoint"
                  title="Previous turnpoint"
                  onClick={() => stepTurnpoint(-1)}
                >
                  <Glyph id="back" width={12} height={12} />
                </button>
                <span class={`sg-chip ${activeTp.frameId ? 'sg-chip-route' : 'sg-chip-warn'}`}>
                  {`${activeTp.label} ${Math.min(routeIdx + 1, routePlan.turnpoints.length)}/${routePlan.turnpoints.length} · ${activeTp.frameId ? distanceText(routePlan.totalM, intent.units) : '—'}`}
                </span>
                <button
                  type="button"
                  class="sg-chip sg-chip-btn"
                  aria-label="Next turnpoint"
                  title="Next turnpoint"
                  onClick={() => stepTurnpoint(1)}
                >
                  <Glyph id="back" width={12} height={12} class="sg-next-glyph" />
                </button>
              </>
            ) : null}
            {routeTpUnreached ? (
              <span class="sg-chip sg-chip-warn">{activeTp?.blocked ? 'Not reached' : 'Outside coverage'}</span>
            ) : null}
            {forecast.expired ? <span class="sg-chip sg-chip-warn">Expired</span> : null}
            {outsideHere ? (
              <span class="sg-chip sg-chip-warn">{outsideCoverageLabel(forecast.build?.manifest.model)}</span>
            ) : null}
            {forecastMissing ? (
              <>
                <span class="sg-chip sg-chip-warn">No forecast</span>
                <button
                  type="button"
                  class="sg-chip sg-chip-btn"
                  aria-label="Retry"
                  title="Retry"
                  onClick={() => setForecastRetryTick(n => n + 1)}
                >
                  <Glyph id="retry" width={11} height={11} />
                </button>
              </>
            ) : null}
            {!routeTpUnreached && hour.stars ? (
              <Verdict
                stars={hour.stars}
                visibility={visibility}
                rough={hour.rough}
                cue={cueText}
              />
            ) : assessmentPending ? (
              <span class="sg-chip" role="img" aria-label="Unchecked" title="Unchecked">?</span>
            ) : null}
            {!routeTpUnreached && cardValues?.sheared ? <ShearBadge /> : null}
            {!routeTpUnreached && hour.stars?.boundaryIncomplete ? <EdgeBadge compact /> : null}
            {!forecast.expired && !routeTpUnreached && windText ? (
              <span title={windTitle}>
                <TierPill text={windText} swatch={windSw} />
              </span>
            ) : null}
            {!forecast.expired && !routeTpUnreached && showGlide ? (
              <>
                <button
                  type="button"
                  class="sg-chip sg-chip-btn"
                  aria-label={`Glide ratio ${glideRatio}:1${activeGlide?.mode === 'Still air' ? ', Still air' : ''}`}
                  title="Glide ratio"
                  onClick={cycleGlideRatio}
                >
                  {`${glideRatio}:1${activeGlide?.mode === 'Still air' ? ' · Still air' : ''}`}
                </button>
                {canGlideFromTol ? (
                  <button
                    type="button"
                    class="sg-chip sg-chip-btn"
                    aria-pressed={glideFromTol}
                    aria-label="TOL, top of lift"
                    title="Top of lift"
                    onClick={() => setGlideFromTol(v => !v)}
                  >
                    TOL
                  </button>
                ) : null}
                {activeGlide?.to ? (
                  <>
                    {activeGlide.distanceM !== null ? <span class="sg-chip">{distanceText(activeGlide.distanceM, intent.units)}</span> : null}
                    {activeGlide.arrivalM !== null ? (
                      <span class="sg-chip sg-chip-glide">{`${formatClearance(Math.max(0, activeGlide.arrivalM), intent.units)} AGL`}</span>
                    ) : (
                      <span class="sg-chip sg-chip-warn">{activeGlide.missing || 'Out of reach'}</span>
                    )}
                    <button
                      type="button"
                      class="sg-chip sg-chip-btn sg-chip-clear"
                      aria-label="Clear arrival"
                      title="Clear arrival"
                      onClick={clearGlideTarget}
                    >
                      <Glyph id="close" width={9} height={9} />
                    </button>
                  </>
                ) : null}
              </>
            ) : !forecast.expired && !routeTpUnreached ? (
              <>
                {climbText ? <TierPill text={climbText} swatch={climbSw} /> : null}
                {ceilingIsBase && lclLabel ? (
                  <span class="sg-chip sg-chip-lift">Base {lclLabel}</span>
                ) : liftLabel ? (
                  <span class="sg-chip sg-chip-lift">TOL {liftLabel}</span>
                ) : null}
              </>
            ) : null}
            {showRidge && ridgeUnknown ? (
              <span class="sg-chip sg-chip-warn" role="img" aria-label="Ridge didn't load" title="Ridge didn't load">
                <Glyph id="ridge" width={14} height={11} />?
              </span>
            ) : null}
            {showAirspace && airspaceUnknown ? (
              <span class="sg-chip sg-chip-warn" role="img" aria-label="Airspace didn't load" title="Airspace didn't load">
                <Glyph id="airspace" width={12} height={12} />?
              </span>
            ) : null}
          </div>
        </div>
      </header>

      <div class="sg-top-tools" role="group" aria-label="3D tools">
        <button
          type="button"
          class="sg-tool glass"
          aria-pressed={autoOrbit && !reducedMotion}
          aria-label="Orbit"
          title="Orbit"
          disabled={reducedMotion}
          onClick={() => setAutoOrbit(v => !v)}
        >
          <Glyph id="orbit" width={20} height={20} />
        </button>
        <button
          type="button"
          class="sg-tool glass"
          aria-label="Share"
          title="Share"
          onClick={handleShare3D}
        >
          <Glyph id="share" width={18} height={18} />
        </button>
        <button
          type="button"
          class="sg-tool glass"
          aria-label="Save image"
          title="Save image"
          onClick={handleSnapshot3D}
        >
          <Glyph id="download" width={18} height={18} />
        </button>
      </div>

      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label={placeTitle ? `3D terrain, ${placeTitle}` : '3D terrain'}
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + -"
        class="sg-canvas"
        onKeyDown={onCanvasKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave}
        onWheel={onWheel}
      />

      <div class="sg-hud-pins">
        {(['N', 'E', 'S', 'W'] as const).map((label, idx) => (
          <span
            key={label}
            ref={el => { compassRefs.current[idx] = el; }}
            hidden
            aria-hidden="true"
            class="sg-compass"
            data-north={label === 'N' ? '' : undefined}
          >
            {label}
          </span>
        ))}

        {([0, 1, 2] as const).map(idx => (
          <div
            key={idx}
            ref={el => { rungRefs.current[idx] = el; }}
            hidden
            aria-hidden="true"
            class="sg-rung"
          >
            <i class="sg-rung-dot" aria-hidden="true" />
            <span />
          </div>
        ))}

        {([0, 1, 2, 3, 4, 5] as const).map(slot => (
          <button
            key={`tp${slot}`}
            ref={el => { tpRefs.current[slot] = el; }}
            type="button"
            hidden
            class="sg-tp"
            onClick={() => {
              const idx = tpPickIdxRef.current[slot] ?? -1;
              if (idx >= 0) stepTurnpoint(idx, true);
            }}
          />
        ))}

        {([0, 1, 2, 3, 4, 5, 6, 7] as const).map(slot => (
          <button
            key={slot}
            ref={el => { poiRefs.current[slot] = el; }}
            type="button"
            hidden
            class="sg-poi"
            onClick={() => {
              const pIdx = poiPickIdxRef.current[slot] ?? -1;
              const poi = pIdx >= 0 ? launchPoisRef.current[pIdx] : undefined;
              if (!poi) return;
              jumpLaunchTo({ lat: poi.lat, lon: poi.lon }, poi.name);
            }}
          >
            <Glyph id="launch" width={11} height={11} />
            <span />
          </button>
        ))}

        {([0, 1, 2] as const).map(slot => (
          <div
            key={`as${slot}`}
            ref={el => { airspaceRefs.current[slot] = el; }}
            hidden
            class="sg-airspace"
          >
            <Glyph id="no-go" width={11} height={11} class="sg-as-nogo" />
            <Glyph id="warn" width={11} height={11} class="sg-as-warn" />
            <span />
          </div>
        ))}

        <div
          ref={valleyLzRef}
          hidden
          class="sg-lz"
        >
          <i class="sg-rung-dot" aria-hidden="true" />
          <Glyph id="warn" width={11} height={11} class="sg-lz-warn" />
          <span />
        </div>

        <div
          ref={liftPinRef}
          hidden
          aria-hidden="true"
          data-ready={liftLabel && !ceilingIsBase ? '1' : undefined}
          class="sg-pin sg-pin-lift"
          style={{ '--sg-climb': climbSw?.bg }}
        >
          <span>TOL</span>
          <strong>{liftLabel ?? ''}{climbText ? ` · ${climbText}` : ''}</strong>
        </div>

        <div
          ref={lclPinRef}
          hidden
          aria-hidden="true"
          data-ready={lclLabel ? '1' : undefined}
          class="sg-pin sg-pin-lcl"
        >
          <span>Base</span>
          <strong>{lclLabel ?? ''}{ceilingIsBase && climbText ? ` · ${climbText}` : ''}</strong>
        </div>

        <div
          ref={arrivalPinRef}
          hidden
          aria-hidden="true"
          data-ready={arrivalReady ? '1' : undefined}
          class="sg-pin sg-pin-arrival"
          data-low={activeGlide?.arrivalM !== null && activeGlide?.arrivalM !== undefined && activeGlide.arrivalM < arrivalLowThreshold ? '' : undefined}
        >
          <Glyph id="warn" width={11} height={11} class="sg-arr-warn" />
          {activeGlide?.arrivalM !== null && activeGlide?.arrivalM !== undefined ? <span>Arrival</span> : null}
          <strong>
            {activeGlide?.arrivalM !== null && activeGlide?.arrivalM !== undefined
              ? `${formatClearance(Math.max(0, activeGlide.arrivalM), intent.units)} AGL`
              : (activeGlide?.missing ?? '')}
          </strong>
        </div>
      </div>

      {(loadingTerrain || loadingForecast) && !terrainError ? (
        <div class="sg-status glass" role="status" aria-label="Loading">
          <Glyph id="busy" width={14} height={14} />
        </div>
      ) : null}

      {terrainError ? (
        <div class="sg-error glass" role="alert">
          <span>No terrain</span>
          <button
            type="button"
            class="sg-chip sg-chip-btn"
            onClick={() => setTerrainRetryTick(n => n + 1)}
          >
            Retry
          </button>
        </div>
      ) : null}

      <div class="sg-dock glass" role="group" aria-label="3D layers">
        <button
          type="button"
          class="sg-dock-btn sg-play-btn"
          aria-pressed={playingDay}
          aria-label="Play daylight"
          title="Play daylight"
          disabled={daylight.length < 2 || forecast.expired}
          onClick={() => setPlayingDay(p => !p)}
        >
          <Glyph id={playingDay ? 'pause-bars' : 'play'} width={10} height={12} />
        </button>
        <i class="sg-dock-rule" aria-hidden="true" />
        <button
          type="button"
          class="sg-dock-btn"
          aria-pressed={showLift}
          aria-label="Top of lift"
          title="Top of lift"
          onClick={() => setShowLift(v => !v)}
        >
          <Glyph id="lift" width={17} height={17} />
          <span>Lift</span>
        </button>
        <button
          type="button"
          class="sg-dock-btn"
          aria-pressed={showClouds}
          aria-label="Clouds"
          title="Clouds"
          onClick={() => setShowClouds(v => !v)}
        >
          <Glyph id="clouds" width={17} height={17} />
          <span>Clouds</span>
        </button>
        <button
          type="button"
          class="sg-dock-btn"
          aria-pressed={showWind}
          aria-label="Wind"
          title="Wind"
          onClick={() => setShowWind(v => !v)}
        >
          <Glyph id="wind" width={17} height={17} />
          <span>Wind</span>
        </button>
        <button
          type="button"
          class="sg-dock-btn"
          aria-pressed={showRidge}
          aria-label="Ridge lift"
          title="Ridge lift"
          onClick={() => setShowRidge(v => !v)}
        >
          <Glyph id="ridge" width={19} height={15} />
          <span>Ridge</span>
        </button>
        <button
          type="button"
          class="sg-dock-btn"
          aria-pressed={showGlide}
          aria-label="Glide"
          title="Glide"
          onClick={toggleGlide}
        >
          <Glyph id="launch" stroke="currentColor" width={17} height={17} />
          <span>Glide</span>
        </button>
        {AIRSPACE_TAG !== '' ? (
          <button
            type="button"
            class="sg-dock-btn"
            aria-pressed={showAirspace}
            aria-label="Airspace"
            title="Airspace"
            onClick={() => setShowAirspace(v => !v)}
          >
            <Glyph id="airspace" width={17} height={17} />
            <span>Airspace</span>
          </button>
        ) : null}
      </div>

      <p class="sg-credit">
        <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener noreferrer">© Mapterhorn</a>
        {modelCredit ? <span> · {renderCreditNodes(modelCredit)}</span> : null}
        {credits.map((c, idx) => (
          <span key={idx}> · {renderCreditNodes(c)}</span>
        ))}
        {hasCatalogSite ? (
          <span>
            {' · '}
            <a href="https://www.paragliding.earth/" target="_blank" rel="noopener noreferrer">ParaglidingEarth</a>
            {' (CC BY-SA 3.0) · '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
          </span>
        ) : null}
        {showAirspace && airspaceCount > 0 ? (
          <span>
            {' · '}
            <a href="https://www.openaip.net" target="_blank" rel="noopener noreferrer">openAIP (CC BY-NC 4.0)</a>
          </span>
        ) : null}
      </p>
    </section>
  );
}
