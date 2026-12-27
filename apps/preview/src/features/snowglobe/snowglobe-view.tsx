import {
  ApiClient,
  baseUnitSystem,
  formatAltitude,
  formatClimbRate,
  outsideCoverageLabel,
  type DisplayUnits,
  type GeoPoint
} from '@av/client';
import {
  compassPoint,
  displayedGustSpeed,
  displayedWindSpeed,
  peakNetClimbMps,
  windSpeedUnitLabel
} from '@av/contracts/units';
import { useComputed } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PreviewCommands } from '../../app/preview-commands';
import { routeOpen } from '../../app/route-wiring';
import { apiBaseUrl, type Services } from '../../app/services';
import {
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
import type { PreviewStore } from '../../stores/app-store';
import { distanceText } from '../../ui/distance';
import { Glyph } from '../../ui/glyphs';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { pointHourFrame } from '../point/point-weather';
import {
  assessedHourPresentation,
  cardHour,
  cardWeekday,
  EdgeBadge,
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
} from '../route/route-model';
import { GUST_CROSS_KMH } from '../sites/launch-fit';
import type { SiteCatalog } from '../sites/site-catalog';
import {
  bilerpGrid,
  buildSnowglobeFrameData,
  loadSnowglobeDayFrames,
  resolveDaylightFrames,
  sunDirectionWorld,
  WIND_GRID_SIDE,
  type ForecastApiSeam,
  type SnowglobeFrameData
} from './snowglobe-data';
import { SnowglobeRenderer, type SnowglobeAnchors, type SnowglobeRouteTurnpoint } from './snowglobe-gl';
import {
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
  readonly sites?: () => SiteCatalog | null;
};
const GLIDE_RATIOS = [6, 8, 10, 12] as const;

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
  const glideState = useComputed(() => snowglobeGlide.value).value;
  const liveRoute = useComputed(() => snowglobeRoute.value).value;
  const initUrlCfg = useMemo(() => snowglobeUrlConfig.peek(), []);

  const api: ForecastApiSeam = useMemo(
    () => services?.api ?? new ApiClient({ baseUrl: apiBaseUrl }),
    [services?.api]
  );
  const tileSource: TileRequestSource | undefined = services?.mapSource;
  const baseUrl = services?.mapSource.baseUrl ?? apiBaseUrl;
  const siteCatalog = services?.sites?.() ?? null;

  const rootRef = useRef<HTMLElement>(null);
  const backBtnRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<SnowglobeRenderer | null>(null);
  const framesCacheRef = useRef<Map<string, SnowglobeFrameData>>(new Map());

  const [reducedMotion, setReducedMotion] = useState(() => prefersReducedMotion());
  const [showLift, setShowLift] = useState(() => intent.liftVisible);
  const [showClouds, setShowClouds] = useState(() => intent.cloudsVisible);
  const [showWind, setShowWind] = useState(() => intent.windVisible);
  const [showRidge, setShowRidge] = useState(() => initUrlCfg?.ridge ?? intent.ridge);
  const [showGlide, setShowGlide] = useState(() => snowglobeGlide.peek() !== null || Boolean(initUrlCfg?.glide));
  const [glideRatio, setGlideRatio] = useState(() => snowglobeGlide.peek()?.ratio ?? initUrlCfg?.glideRatio ?? 8);
  const [glideFromTol, setGlideFromTol] = useState(() => Boolean(initUrlCfg?.glideFromTol));
  const [glideTarget, setGlideTarget] = useState<GeoPoint | null>(() => snowglobeGlide.peek()?.to ?? initUrlCfg?.glideTo ?? null);
  const [showAirspace, setShowAirspace] = useState(() =>
    AIRSPACE_TAG !== '' && Boolean(initUrlCfg?.airspace ?? (intent.airspaceVisible || point.airspace || point.airspaceNearby))
  );
  const [routeIdx, setRouteIdx] = useState(0);
  const [routeFocusAt, setRouteFocusAt] = useState<GeoPoint | null>(null);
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
  const [activeSpatial, setActiveSpatial] = useState<SnowglobeFrameData | null>(null);
  const [credits, setCredits] = useState<readonly string[]>([]);
  const [launchPois, setLaunchPois] = useState<readonly SnowglobeLaunchPoi[]>([]);
  const [airspaceCount, setAirspaceCount] = useState(0);
  const [airspaceUnknown, setAirspaceUnknown] = useState(false);
  const [footPx, setFootPx] = useState<number | null>(null);

  const didHopRef = useRef(false);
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

  const handleClose = useCallback(() => {
    if (didHopRef.current && !snowglobeGlide.peek()) {
      commands.revealPoint();
    }
    onClose();
  }, [commands, onClose]);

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
      const nextText = `${altTxt} · ${compassPoint(fromDeg)} ${spd} ${unitLab}`;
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
        tpBtn.title = item.label;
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
      if (btn.title !== poi.name) {
        btn.title = poi.name;
        btn.setAttribute('aria-label', poi.name);
      }
      const span = btn.lastElementChild;
      if (span && span.textContent !== poi.shortName) span.textContent = poi.shortName;
    }
  }, []);

  // Multi-turnpoint XC route plan using single-owner `route-model.ts` (`decodeRoute`, `cumulativeM`, `flightMs`, `nearestFrame`)
  // and `RouteStrip`'s wind-triangle `legSpeedMps`/`speedSpans` when open.
  const routePlan = useMemo(() => {
    let points = liveRoute && liveRoute.points.length >= 2 ? liveRoute.points : null;
    let speedMps = liveRoute?.speedMps ?? (DEFAULT_SPEED_KMH / 3.6);
    let startMs = liveRoute?.startMs;
    if (!points && typeof window !== 'undefined' && window.location.search) {
      const params = new URLSearchParams(window.location.search);
      const rawRoute = params.get('route');
      points = rawRoute ? decodeRoute(rawRoute) : null;
      const rawSpd = Number(params.get('routeSpeed'));
      if (Number.isFinite(rawSpd) && rawSpd >= 5 && rawSpd <= 120) speedMps = rawSpd / 3.6;
      const rawAt = params.get('routeAt');
      if (rawAt && Number.isFinite(Date.parse(rawAt))) startMs = Date.parse(rawAt);
    }
    if (!points || points.length < 2) return null;
    const cum = liveRoute?.cumulative && liveRoute.cumulative.length === points.length
      ? liveRoute.cumulative
      : cumulativeM(points);
    const totalM = cum[cum.length - 1] ?? 0;
    if (totalM <= 50) return null;

    const rawFrames = forecast.build?.manifest.frames ?? [];
    const routeFrames: RouteFrame[] = rawFrames.map((fr, idx) => {
      const vMs = Date.parse(fr.validTime);
      const nextMs = idx + 1 < rawFrames.length ? Date.parse(rawFrames[idx + 1]!.validTime) : NaN;
      const stepMs = Number.isFinite(nextMs) && nextMs > vMs ? nextMs - vMs : undefined;
      return { id: fr.id, validMs: vMs, ...(stepMs ? { stepMs } : {}) };
    });
    const baseStartMs = startMs !== undefined && Number.isFinite(startMs)
      ? startMs
      : (point.validMs ?? (routeFrames[0]?.validMs ?? Date.now()));

    const turnpoints: Array<SnowglobeRouteTurnpoint & { readonly frameId: string | null; readonly atM: number }> = points.map((pt, i) => {
      const defaultLab = i === 0 ? 'Start' : i === points!.length - 1 ? 'Goal' : `TP${i}`;
      const label = pt.name?.trim() || defaultLab;
      const atM = cum[i] ?? 0;
      const dtMs = flightMs(cum, atM, Math.max(1, speedMps), liveRoute?.legSpeedMps, liveRoute?.speedSpans);
      const etaMs = Number.isFinite(dtMs) ? baseStartMs + dtMs : NaN;
      const frameId = Number.isFinite(etaMs) ? nearestFrame(routeFrames, etaMs) : null;
      return { lat: pt.lat, lon: pt.lon, label, frameId, atM };
    });
    return { turnpoints, totalM };
  }, [liveRoute, forecast.build, point.validMs]);

  const selectedAt: GeoPoint | null = useMemo(() => {
    if (glideState) return { lat: glideState.from.lat, lon: glideState.from.lon };
    if (routeFocusAt) return routeFocusAt;
    if (point.at) return point.at;
    if (routePlan?.turnpoints.length) {
      const tp = routePlan.turnpoints[Math.min(routeIdx, routePlan.turnpoints.length - 1)]!;
      return { lat: tp.lat, lon: tp.lon };
    }
    if (forecast.mapCenter) return { lat: forecast.mapCenter.lat, lon: forecast.mapCenter.lng };
    return null;
  }, [glideState, routeFocusAt, point.at, routePlan, routeIdx, forecast.mapCenter]);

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

  const build = forecast.build;
  const selectedFrameId = forecast.selectedFrame;
  const frameEntry = useMemo(
    () => build?.manifest.frames.find(f => f.id === selectedFrameId) ?? null,
    [build, selectedFrameId]
  );
  const validMs = frameEntry ? Date.parse(frameEntry.validTime) : (point.validMs ?? null);
  const altitudeFeet = baseUnitSystem(intent.units) === 'imperial';

  // Only associate `point.card` / `point.site` / `point.series` when `point.at` actually matches `selectedAt`!
  const pointMatchesSelected = Boolean(
    point.at &&
    selectedAt &&
    Math.hypot(point.at.lat - selectedAt.lat, point.at.lon - selectedAt.lon) < 0.004
  );
  const validPointSeries = useMemo(() => {
    if (!pointMatchesSelected || !point.series) return null;
    if (point.seriesBuild && build && point.seriesBuild.manifest.buildId !== build.manifest.buildId) return null;
    return point.series;
  }, [pointMatchesSelected, point.series, point.seriesBuild, build]);

  // Mark `#app[data-snowglobe]` before paint so 2D map chrome steps aside cleanly while `#clock-foot` stays active.
  useLayoutEffect(() => {
    const appEl = rootRef.current?.closest<HTMLElement>('.app') ?? document.getElementById('app');
    if (!appEl) return;
    appEl.dataset.snowglobe = '';
    return () => { delete appEl.dataset.snowglobe; };
  }, []);

  // Measure `#clock-foot` height dynamically so `#snowglobe-view` sits flush above the Clock with zero overlap.
  useEffect(() => {
    const clockFoot = document.getElementById('clock-foot');
    if (!clockFoot || typeof ResizeObserver === 'undefined') return;
    const sync = () => {
      const h = Math.round(clockFoot.getBoundingClientRect().height);
      if (h > 40) setFootPx(h);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(clockFoot);
    return () => ro.disconnect();
  }, []);

  // Fallback Escape handler when `shortcuts.ts` is not attached (e.g. standalone `<App>` component tests):
  // closes an open popover inside `#snowglobe-view` first, then exits 3D.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const openPop = rootRef.current?.querySelector<HTMLDetailsElement>('details.pop[open]');
      if (openPop) {
        e.preventDefault();
        openPop.open = false;
        return;
      }
      e.preventDefault();
      handleClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [handleClose]);

  const daylight = useMemo(() => {
    if (!build || !Number.isFinite(atLat) || !Number.isFinite(atLon)) return [];
    return resolveDaylightFrames(build, { lat: atLat, lon: atLon }, validMs, forecast.timeZone);
  }, [build, atLat, atLon, validMs, forecast.timeZone]);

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
    if (prevGlideRatioRef.current !== glideState.ratio) {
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
    const validIso = validMs !== null ? new Date(validMs).toISOString() : null;
    setLoadingTerrain(true);
    setTerrainError(false);
    setTerrain(null);
    setActiveSpatial(null);
    setLaunchPois([]);
    setCredits([]);
    setAirspaceCount(0);
    setAirspaceUnknown(false);
    ridgeLoadedForRef.current = '';
    airspaceLoadedForRef.current = '';
    framesCacheRef.current.clear();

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

        void loadSnowglobeLaunchPois(loadedTerrain, ac.signal, siteCatalog).then(pois => {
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
  }, [atLat, atLon, intent.satelliteVisible, intent.satelliteSeason, tileSource, baseUrl, siteCatalog, terrainRetryTick]);

  // Lazy-load 50 m ridge response tiles when Ridge is toggled on.
  useEffect(() => {
    if (!showRidge || !terrain) return;
    const key = `${terrain.center.lat},${terrain.center.lon}`;
    if (ridgeLoadedForRef.current === key) return;
    const ac = new AbortController();
    void loadSnowglobeRidge(terrain, tileSource, baseUrl, ac.signal).then(ridge => {
      if (!ac.signal.aborted && ridge) {
        ridgeLoadedForRef.current = key;
        rendererRef.current?.setRidgeGrid(ridge.side, ridge.rgba);
      }
    });
    return () => ac.abort();
  }, [showRidge, terrain, tileSource, baseUrl]);

  // Lazy-load 3D OpenAIP airspace volumes when Airspace is active in the 30 km basin.
  useEffect(() => {
    if (!showAirspace || AIRSPACE_TAG === '' || !terrain) {
      setAirspaceCount(0);
      setAirspaceUnknown(false);
      return;
    }
    const key = `${terrain.center.lat.toFixed(4)},${terrain.center.lon.toFixed(4)},${point.levels?.length ?? 0}`;
    if (airspaceLoadedForRef.current === key) return;
    const ac = new AbortController();
    void loadSnowglobeAirspace3D(terrain, point.levels, ac.signal).then(res => {
      if (!ac.signal.aborted) {
        airspaceLoadedForRef.current = key;
        setAirspaceCount(res.volumes.length);
        setAirspaceUnknown(res.unknown);
        rendererRef.current?.setAirspaceVolumes(res.volumes);
      }
    });
    return () => ac.abort();
  }, [showAirspace, terrain, point.levels]);

  // Sync 3D Multi-Turnpoint XC Route cylinders & course ribbon into the renderer.
  useEffect(() => {
    rendererRef.current?.setRoute(routePlan?.turnpoints ?? [], routeIdx);
  }, [routePlan, routeIdx, terrain]);

  const daylightKey = useMemo(() => daylight.map(d => d.id).join(','), [daylight]);
  const selectedRef = useRef(selectedFrameId);
  selectedRef.current = selectedFrameId;

  // Load & warm the active day's spatial 3D frames via `ApiClient` (`samples` & `profile`).
  useEffect(() => {
    if (!build || !terrain || !daylight.length) return;
    const ac = new AbortController();
    const priority = selectedRef.current ?? daylight[0]!.id;
    const priorityCached = framesCacheRef.current.get(priority)?.spatialReady;
    const alreadyCached = daylight.filter(d => framesCacheRef.current.get(d.id)?.spatialReady).length;
    if (priorityCached && alreadyCached === daylight.length) return;

    const cachedPriority = framesCacheRef.current.get(priority);
    if (!cachedPriority?.spatialReady) {
      const seriesFrame = validPointSeries?.frames.find(f => f.id === priority);
      const ms = validMs ?? Date.now();
      if (seriesFrame) {
        const fallbackFrame = buildSnowglobeFrameData(priority, ms, terrain, null, seriesFrame, null);
        framesCacheRef.current.set(priority, fallbackFrame);
        rendererRef.current?.setFrame(fallbackFrame, sunDirectionWorld(terrain.center, ms));
        setActiveSpatial(fallbackFrame);
        setGlideSolveTick(n => n + 1);
      }
    }

    setLoadingForecast(true);
    void loadSnowglobeDayFrames({
      api,
      build,
      terrain,
      daylight,
      priorityFrameId: priority,
      pointSeries: validPointSeries,
      signal: ac.signal,
      onFrame: frameData => {
        framesCacheRef.current.set(frameData.frameId, frameData);
        if (frameData.frameId === selectedRef.current) {
          const sun = sunDirectionWorld(terrain.center, frameData.validMs);
          rendererRef.current?.setFrame(frameData, sun);
          setActiveSpatial(frameData);
          setLoadingForecast(false);
          setGlideSolveTick(n => n + 1);
        }
      }
    }).finally(() => {
      if (!ac.signal.aborted) setLoadingForecast(false);
    });

    return () => ac.abort();
  }, [api, build, terrain, daylight, daylightKey, validPointSeries, validMs]);

  // Clock scrub response: push cached spatial frame, synthesize from matching `validPointSeries`, or clear stale 3D data while loading.
  useEffect(() => {
    if (!selectedFrameId || !Number.isFinite(atLat) || !Number.isFinite(atLon)) return;
    const ms = validMs ?? Date.now();
    const sun = sunDirectionWorld({ lat: atLat, lon: atLon }, ms);
    const hit = framesCacheRef.current.get(selectedFrameId);
    if (hit) {
      rendererRef.current?.setFrame(hit, sun);
      setActiveSpatial(hit);
      setGlideSolveTick(n => n + 1);
      return;
    }
    if (terrain) {
      const seriesFrame = validPointSeries?.frames.find(f => f.id === selectedFrameId);
      if (seriesFrame) {
        const quick = buildSnowglobeFrameData(selectedFrameId, ms, terrain, null, seriesFrame, null);
        rendererRef.current?.setFrame(quick, sun);
        setActiveSpatial(quick);
        setGlideSolveTick(n => n + 1);
        return;
      }
      // Clear stale 3D clouds/lift/wind from a previous hour and fetch this selected frame immediately.
      rendererRef.current?.setFrame(null, sun);
      setActiveSpatial(null);
      if (build) {
        const ac = new AbortController();
        setLoadingForecast(true);
        void loadSnowglobeDayFrames({
          api,
          build,
          terrain,
          daylight: [{ id: selectedFrameId, validMs: ms }],
          priorityFrameId: selectedFrameId,
          pointSeries: validPointSeries,
          signal: ac.signal,
          onFrame: frameData => {
            framesCacheRef.current.set(frameData.frameId, frameData);
            if (frameData.frameId === selectedRef.current) {
              rendererRef.current?.setFrame(frameData, sunDirectionWorld(terrain.center, frameData.validMs));
              setActiveSpatial(frameData);
              setLoadingForecast(false);
              setGlideSolveTick(n => n + 1);
            }
          }
        }).finally(() => {
          if (!ac.signal.aborted) setLoadingForecast(false);
        });
        return () => ac.abort();
      }
    }
    rendererRef.current?.setSun(sun);
  }, [selectedFrameId, validMs, atLat, atLon, terrain, build, api, validPointSeries]);

  // Daylight progression player: steps Windmark's native Clock across today's daylight frames.
  useEffect(() => {
    if (!playingDay || daylight.length < 2) return;
    const curId = selectedRef.current;
    if (!daylight.some(d => d.id === curId)) {
      commands.selectFrameId(daylight[0]!.id, 'replace');
    }
    const timer = window.setInterval(() => {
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
  const clickStartRef = useRef<{ x: number; y: number; t: number; moved: boolean; multi: boolean } | null>(null);

  const onPointerDown = useCallback((e: PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      clickStartRef.current = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false, multi: false };
    } else if (clickStartRef.current) {
      clickStartRef.current.multi = true;
    }
    if (pointers.current.size === 2) {
      setAutoOrbit(false);
      const [a, b] = [...pointers.current.values()];
      pinchDist.current = Math.hypot(b!.x - a!.x, b!.y - a!.y);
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
      if (pinchDist.current && pinchDist.current > 8 && dist > 8) {
        rendererRef.current?.zoomBy(pinchDist.current / dist);
      }
      pinchDist.current = dist;
    }
  }, []);

  const jumpLaunchTo = useCallback((geo: GeoPoint, siteName = '') => {
    setGlideTarget(null);
    const curGlide = snowglobeGlide.peek();
    if (curGlide?.moveLaunch) {
      curGlide.moveLaunch(geo);
      return;
    }
    if (curGlide) {
      snowglobeGlide.value = null;
    }
    if (routeOpen.peek()) {
      setRouteFocusAt(geo);
      return;
    }
    setRouteFocusAt(null);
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
      setRouteFocusAt(geo);
      liveRoute.scrub(tp.atM);
      return;
    }
    if (routeOpen.peek()) {
      setRouteFocusAt(geo);
      return;
    }
    setRouteFocusAt(null);
    didHopRef.current = true;
    commands.pickPoint?.(geo, tp.label);
    if (tp.frameId) {
      commands.selectFrameId(tp.frameId, 'replace');
    }
  }, [routePlan, routeIdx, liveRoute, commands]);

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
    if (e.altKey || e.ctrlKey || e.metaKey) return;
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
    if (pointers.current.size < 2) pinchDist.current = null;
    const press = clickStartRef.current;
    if (pointers.current.size === 0) {
      clickStartRef.current = null;
      if (press?.moved) syncCameraUrl();
    }
    if (
      press &&
      !press.moved &&
      !press.multi &&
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
          const curGlide = snowglobeGlide.peek();
          if (curGlide?.pick) curGlide.pick(targetGeo);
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

  const cardValues = pointMatchesSelected && !point.busy ? (point.card ?? null) : null;
  const activeSite = pointMatchesSelected ? point.site : null;

  const localSpatial = useMemo(() => {
    if (!activeSpatial) return null;
    const [eM, nM] = pointOffset;
    const u01 = Math.max(0, Math.min(1, eM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const v01 = Math.max(0, Math.min(1, nM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const mask = bilerpGrid(activeSpatial.liftMask64, FIELD_TEX_SIDE, u01, v01);
    const liftM = mask >= 0.45 ? bilerpGrid(activeSpatial.liftMsl64, FIELD_TEX_SIDE, u01, v01) : null;
    const rawWStar = mask >= 0.45 ? bilerpGrid(activeSpatial.climb64, FIELD_TEX_SIDE, u01, v01) : null;
    const climb = rawWStar !== null ? peakNetClimbMps(rawWStar) : null;
    const lclVal = bilerpGrid(activeSpatial.lclMsl64, FIELD_TEX_SIDE, u01, v01);
    const lclM = Number.isFinite(lclVal) && lclVal > 0 ? lclVal : null;
    const sp = activeSpatial.spatialWind?.windValid ? activeSpatial.spatialWind : null;
    const wU = sp ? bilerpGrid(sp.u10, WIND_GRID_SIDE, u01, v01) : null;
    const wV = sp ? bilerpGrid(sp.v10, WIND_GRID_SIDE, u01, v01) : null;
    return {
      liftM,
      rawWStar,
      climb,
      lclM,
      wU: wU !== null && Number.isFinite(wU) ? wU : null,
      wV: wV !== null && Number.isFinite(wV) ? wV : null
    };
  }, [activeSpatial, pointOffset]);

  useEffect(() => {
    const fallbackSpd = localSpatial?.wU !== null && localSpatial?.wU !== undefined && localSpatial.wV !== null
      ? Math.hypot(localSpatial.wU, localSpatial.wV)
      : null;
    const fallbackDir = fallbackSpd !== null && fallbackSpd > 0.2
      ? ((Math.atan2(-localSpatial!.wU!, -localSpatial!.wV!) * 180) / Math.PI + 360) % 360
      : null;
    rendererRef.current?.setPointFocus({
      eastM: pointOffset[0],
      northM: pointOffset[1],
      liftMslM: cardValues?.liftMslM ?? null,
      lclMslM: cardValues?.cloudBase ? cardValues.liftMslM : (localSpatial?.lclM ?? null),
      climbMps: cardValues?.climbMps ?? null,
      rawWStarMps: localSpatial?.rawWStar ?? null,
      cloudCapped: cardValues ? Boolean(cardValues.cloudBase) : undefined,
      noLift: Boolean(cardValues?.noLift),
      windSectors: activeSite?.wind,
      windEstimated: activeSite?.windEstimated,
      surfaceWindFromDeg: cardValues?.windFromDeg ?? fallbackDir,
      surfaceWindMps: cardValues?.windMps ?? fallbackSpd,
      aloftWind: cardValues?.aloft ?? null,
      launchGustKmh: cardValues?.launchGustKmh ?? null,
      animate: !reducedMotion
    });
  }, [pointOffset, cardValues, localSpatial, activeSite?.wind, activeSite?.windEstimated, reducedMotion]);

  const hour = useMemo(
    () => assessedHourPresentation({
      values: cardValues,
      units: intent.units,
      sectors: activeSite?.wind,
      sectorsEstimated: activeSite?.windEstimated
    }),
    [cardValues, intent.units, activeSite?.wind, activeSite?.windEstimated]
  );

  const visibility = useMemo(() => {
    if (!pointMatchesSelected || point.failed || point.outside || forecast.expired || !validPointSeries) return null;
    const pFrame = pointHourFrame(point);
    const vis = pFrame?.layers.visibility;
    return vis?.status === 'valid' && !vis.interpolated && vis.value !== null && vis.value >= 0 && vis.value < REDUCED_VISIBILITY_M
      ? `Surface visibility ${formatVisibility(vis.value, intent.units).text}`
      : null;
  }, [pointMatchesSelected, point, forecast.expired, validPointSeries, intent.units]);

  const cueText = useMemo(() => {
    if (!hour.stars) return null;
    const cue = hazardCue(hour.stars, cardValues, intent.units, hour.rough);
    return [cue.text, visibility].filter(Boolean).join(' · ');
  }, [hour.stars, hour.rough, cardValues, intent.units, visibility]);

  const localDemM = terrain ? terrain.elevAt(pointOffset[0], pointOffset[1]) : null;
  const groundM = glideState
    ? (glideState.groundM ?? localDemM ?? null)
    : (activeSite?.altitude ?? (pointMatchesSelected && !point.busy ? point.elevationM : null) ?? localDemM ?? null);
  const activeTp = routePlan && routePlan.turnpoints.length >= 2
    ? routePlan.turnpoints[Math.min(routeIdx, routePlan.turnpoints.length - 1)] ?? null
    : null;
  const placeTitle = glideState
    ? (glideState.from.name || `${glideState.from.lat.toFixed(3)}°, ${glideState.from.lon.toFixed(3)}°`)
    : routeFocusAt && activeTp
      ? `${activeTp.label} · ${routeFocusAt.lat.toFixed(3)}°, ${routeFocusAt.lon.toFixed(3)}°`
      : ((pointMatchesSelected ? point.location : '') || (selectedAt ? `${selectedAt.lat.toFixed(3)}°, ${selectedAt.lon.toFixed(3)}°` : 'Launch'));
  const groundText = groundM !== null && Number.isFinite(groundM)
    ? `${formatAltitude(groundM, intent.units)} MSL`
    : null;
  const modelLabel = (
    (pointMatchesSelected ? point.seriesBuild?.manifest.model : undefined) ?? build?.manifest.model
  )?.toUpperCase() ?? null;

  const fallbackWindSpd = localSpatial?.wU !== null && localSpatial?.wU !== undefined && localSpatial.wV !== null
    ? Math.hypot(localSpatial.wU, localSpatial.wV)
    : null;
  const fallbackWindDir = fallbackWindSpd !== null && fallbackWindSpd > 0.2
    ? ((Math.atan2(-localSpatial!.wU!, -localSpatial!.wV!) * 180) / Math.PI + 360) % 360
    : null;

  const windDir = cardValues?.windFromDeg ?? fallbackWindDir;
  const windSpd = cardValues?.windMps ?? fallbackWindSpd;
  const gustSpd = cardValues?.gustMps != null && windSpd != null
    ? Math.max(cardValues.gustMps, windSpd)
    : (cardValues?.gustMps ?? null);
  const spdUnit = windSpeedUnitLabel(intent.units);
  const dispSpd = windSpd !== null && Number.isFinite(windSpd) ? displayedWindSpeed(windSpd, intent.units) : null;
  const dispGust = gustSpd !== null && windSpd !== null && gustSpd > windSpd + 0.3
    ? displayedGustSpeed(gustSpd, intent.units)
    : null;
  const windText = dispSpd !== null
    ? `${windDir !== null ? `${compassPoint(windDir)} ` : ''}${dispSpd}${dispGust !== null ? ` G${dispGust}` : ''} ${spdUnit}`
    : null;
  const windSw = useMemo(() => {
    if (windSpd === null) return null;
    if (cardValues && roseFit(cardValues, { wind: activeSite?.wind, windEstimated: activeSite?.windEstimated }).off) {
      return HAZARD_SWATCH;
    }
    return gustSwatch(gustSpd ?? windSpd, cardValues?.launchGustKmh, GUST_CROSS_KMH);
  }, [windSpd, gustSpd, cardValues, activeSite?.wind, activeSite?.windEstimated]);

  const liftMsl = cardValues ? cardValues.liftMslM : (localSpatial?.liftM ?? activeSpatial?.centerLiftMslM ?? null);
  const lclMsl = cardValues?.cloudBase
    ? cardValues.liftMslM
    : (localSpatial?.lclM ?? activeSpatial?.centerLclMslM ?? null);
  const liftLabel = cardValues?.noLift ? null : formatMslAlt(liftMsl, intent.units);
  const lclLabel = formatMslAlt(lclMsl, intent.units);
  const climbMps = cardValues ? cardValues.climbMps : (localSpatial?.climb ?? activeSpatial?.centerClimbMps ?? null);
  const climbSw = climbSwatch(climbMps);
  const climbText = climbMps !== null && climbMps > 0.05 ? formatClimbRate(climbMps, intent.units) : null;

  const canGlideFromTol = liftMsl !== null && groundM !== null && liftMsl > groundM + 80 && !cardValues?.noLift;
  const glideStartMsl = useMemo(() => {
    if (glideFromTol && canGlideFromTol && liftMsl !== null) return liftMsl;
    if (glideState?.startM !== null && glideState?.startM !== undefined) return glideState.startM;
    if (groundM !== null && Number.isFinite(groundM)) return groundM + 10;
    return null;
  }, [glideFromTol, canGlideFromTol, liftMsl, glideState?.startM, groundM]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setLayers({
      lift: showLift,
      clouds: showClouds,
      wind: showWind,
      ridge: showRidge,
      glide: showGlide,
      glideRatio,
      glideSettings: glideState?.settings,
      glideMode: glideState?.mode ?? 'Forecast',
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
    if (!showGlide || !selectedAt) {
      setBasinGlide(null);
      renderer.setGlideFlight(null);
      return;
    }
    const baseCfg = glideState?.settings ?? { extraM: 10, ratio: glideRatio, speedKmh: 36, extraSinkMs: 0, minArrival: 0 };
    const activeMode = glideState?.mode ?? 'Forecast';
    const fromMeta = { lat: selectedAt.lat, lon: selectedAt.lon, ...(placeTitle ? { name: placeTitle } : {}) };
    if (!glideTarget) {
      const idle: SnowglobeGlideState = {
        from: fromMeta,
        groundM,
        startM: glideStartMsl,
        ratio: glideRatio,
        settings: { ...baseCfg, ratio: glideRatio },
        mode: activeMode,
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
        settings: { ...baseCfg, ratio: glideRatio },
        mode: activeMode,
        to: glideTarget,
        arrivalM: solved.arrivalM,
        distanceM: solved.distanceM,
        missing: null,
        path: solved.path
      };
    } else if (
      !glideFromTol &&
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
      const windMissing = activeMode !== 'Still air' && (!activeSpatial || (!activeSpatial.levels.length && !activeSpatial.spatialWind?.windValid));
      next = {
        from: fromMeta,
        groundM,
        startM: glideStartMsl,
        ratio: glideRatio,
        settings: { ...baseCfg, ratio: glideRatio },
        mode: activeMode,
        to: glideTarget,
        arrivalM: null,
        distanceM: distM,
        missing: loadingTerrain || loadingForecast ? null : (windMissing ? 'No wind' : 'Out of reach'),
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

  const activeGlide = showGlide ? (basinGlide ?? glideState) : null;
  const arrivalReady = Boolean(activeGlide?.to && (activeGlide.arrivalM !== null || activeGlide.missing));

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
      return GLIDE_RATIOS[(idx + 1) % GLIDE_RATIOS.length]!;
    });
  }, []);

  const handleShare3D = useCallback(() => {
    syncCameraUrl();
    if (commands.shareView) {
      commands.shareView();
      return;
    }
    const href = withSnowglobeUrl(window.location.href);
    void navigator.clipboard?.writeText(href).then(
      () => commands.hint('Copied 3D link'),
      () => commands.hint("Couldn't copy")
    );
  }, [commands, syncCameraUrl]);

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

    const scale = Math.max(1, Math.min(2.2, w / 900));
    const pad = Math.round(16 * scale);
    const timeStr = validMs !== null
      ? `${cardWeekday(validMs, forecast.timeZone)} ${cardHour(validMs, forecast.timeZone)}`
      : null;
    const starsStr = hour.stars
      ? (hour.stars.status === 'hazard'
        ? hour.stars.text
        : hour.stars.stars != null && hour.stars.stars >= 0.5
          ? `${starFigure(hour.stars.stars)}★`
          : hour.stars.text)
      : null;
    const titleLine = [placeTitle, groundText].filter(Boolean).join(' · ');
    const metaLine = [
      timeStr,
      modelLabel,
      starsStr,
      windText,
      showGlide ? `Glide ${glideRatio}:1` : climbText,
      showGlide && activeGlide?.arrivalM != null
        ? `+${formatAltitude(Math.max(0, activeGlide.arrivalM), intent.units)} AGL`
        : (liftLabel ? `TOL ${liftLabel}` : null),
      lclLabel ? `Base ${lclLabel}` : null
    ].filter(Boolean).join(' · ');

    ctx2d.font = `700 ${Math.round(17 * scale)}px system-ui, -apple-system, sans-serif`;
    const w1 = ctx2d.measureText(titleLine).width;
    ctx2d.font = `600 ${Math.round(12.5 * scale)}px system-ui, -apple-system, sans-serif`;
    const w2 = ctx2d.measureText(metaLine).width;
    const boxW = Math.min(w - pad * 2, Math.round(Math.max(w1, w2) + 28 * scale));
    const boxH = Math.round(58 * scale);

    ctx2d.fillStyle = 'rgba(13, 20, 34, 0.84)';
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
      'Windmark 3D',
      'Mapterhorn',
      ...credits.map(plainCreditText).filter(Boolean),
      ...(launchPois.length > 0 ? ['ParaglidingEarth · OpenStreetMap'] : []),
      ...(showAirspace && airspaceCount > 0 ? ['openAIP (CC BY-NC 4.0)'] : [])
    ];
    const stamp = creditParts.join(' · ');
    ctx2d.font = `600 ${Math.round(10.5 * scale)}px system-ui, -apple-system, sans-serif`;
    const maxStampW = w - pad * 2;
    const sw = Math.min(maxStampW, Math.round(ctx2d.measureText(stamp).width + 16 * scale));
    const sh = Math.round(22 * scale);
    ctx2d.fillStyle = 'rgba(13, 20, 34, 0.76)';
    ctx2d.beginPath();
    ctx2d.roundRect(w - sw - pad, h - sh - pad, sw, sh, Math.round(6 * scale));
    ctx2d.fill();
    ctx2d.fillStyle = '#e2e8f0';
    ctx2d.fillText(stamp, w - sw - pad + Math.round(8 * scale), h - pad - Math.round(7 * scale), sw - Math.round(16 * scale));

    const slug = placeTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'launch';
    const fileName = `windmark-3d-${slug}.png`;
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
      commands.hint('Saved 3D snapshot');
    }, 'image/png');
  }, [
    validMs,
    forecast.timeZone,
    modelLabel,
    hour.stars,
    placeTitle,
    groundText,
    windText,
    showGlide,
    glideRatio,
    climbText,
    activeGlide?.arrivalM,
    intent.units,
    liftLabel,
    lclLabel,
    credits,
    launchPois.length,
    showAirspace,
    airspaceCount,
    commands
  ]);

  useLayoutEffect(() => {
    if (lastAnchorsRef.current) syncAnchorDom(lastAnchorsRef.current);
  }, [liftLabel, lclLabel, arrivalReady, intent.units, syncAnchorDom]);

  return (
    <section
      ref={rootRef}
      id="snowglobe-view"
      class="sg-root"
      aria-label={`3D view, ${placeTitle}`}
      style={footPx !== null ? { '--sg-foot': `${footPx}px` } : undefined}
    >
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label={`3D terrain, ${placeTitle}`}
        class="sg-canvas"
        onKeyDown={onCanvasKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={onPointerLeave}
        onWheel={onWheel}
      />

      {(['N', 'E', 'S', 'W'] as const).map((label, idx) => (
        <span
          key={label}
          ref={el => { compassRefs.current[idx] = el; }}
          hidden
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
          class="sg-rung"
        >
          <i class="sg-rung-dot" aria-hidden="true" />
          <span />
        </div>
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
        data-ready={liftLabel ? '1' : undefined}
        class="sg-pin sg-pin-lift"
        style={{ '--sg-climb': climbSw?.bg }}
      >
        <span>TOL</span>
        <strong>{liftLabel ?? ''}{climbText ? ` · ${climbText}` : ''}</strong>
      </div>

      <div
        ref={lclPinRef}
        hidden
        data-ready={lclLabel ? '1' : undefined}
        class="sg-pin sg-pin-lcl"
      >
        <span>Base</span>
        <strong>{lclLabel ?? ''}</strong>
      </div>

      <div
        ref={arrivalPinRef}
        hidden
        data-ready={arrivalReady ? '1' : undefined}
        class="sg-pin sg-pin-arrival"
        data-low={activeGlide?.arrivalM !== null && activeGlide?.arrivalM !== undefined && activeGlide.arrivalM < 50 ? '' : undefined}
      >
        <Glyph id="warn" width={11} height={11} class="sg-arr-warn" />
        <span>{activeGlide?.arrivalM !== null ? 'Arrival' : 'Glide'}</span>
        <strong>
          {activeGlide?.arrivalM !== null && activeGlide?.arrivalM !== undefined
            ? `+${formatAltitude(Math.max(0, activeGlide.arrivalM), intent.units)} AGL`
            : (activeGlide?.missing ?? '')}
        </strong>
      </div>

      <header class="sg-head glass">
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
            <strong class="sg-place">{placeTitle}</strong>
            {groundText ? <span class="sg-elev">{groundText}</span> : null}
            {modelLabel ? <span class="sg-elev">{modelLabel}</span> : null}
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
                <span class="sg-chip sg-chip-route">
                  {`${activeTp.label} ${Math.min(routeIdx + 1, routePlan.turnpoints.length)}/${routePlan.turnpoints.length} · ${distanceText(routePlan.totalM, intent.units)}`}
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
            {forecast.expired ? <span class="sg-chip sg-chip-warn">Expired</span> : null}
            {pointMatchesSelected && point.failed ? <span class="sg-chip sg-chip-warn">Forecast unavailable</span> : null}
            {pointMatchesSelected && point.outside ? (
              <span class="sg-chip sg-chip-warn">{outsideCoverageLabel(build?.manifest.model)}</span>
            ) : null}
            {hour.stars ? (
              <Verdict
                stars={hour.stars}
                visibility={visibility}
                rough={hour.rough}
                inlineEdge
                cue={cueText}
              />
            ) : null}
            {cardValues?.sheared ? <ShearBadge /> : null}
            {hour.stars?.boundaryIncomplete ? <EdgeBadge compact /> : null}
            {windText ? <TierPill text={windText} swatch={windSw} /> : null}
            {showGlide ? (
              <>
                <button
                  type="button"
                  class="sg-chip sg-chip-btn"
                  aria-label="Cycle glide ratio"
                  title="Cycle glide ratio"
                  onClick={cycleGlideRatio}
                >
                  {`Glide ${glideRatio}:1`}
                </button>
                {canGlideFromTol ? (
                  <button
                    type="button"
                    class="sg-chip sg-chip-btn"
                    aria-pressed={glideFromTol}
                    aria-label="Start from top of lift"
                    title="Start from top of lift"
                    onClick={() => setGlideFromTol(v => !v)}
                  >
                    {glideFromTol ? 'From TOL' : 'From launch'}
                  </button>
                ) : null}
                {activeGlide?.to ? (
                  <>
                    {activeGlide.distanceM !== null ? <span class="sg-chip">{distanceText(activeGlide.distanceM, intent.units)}</span> : null}
                    {activeGlide.arrivalM !== null ? (
                      <span class="sg-chip sg-chip-glide">{`+${formatAltitude(Math.max(0, activeGlide.arrivalM), intent.units)} AGL`}</span>
                    ) : (
                      <span class="sg-chip sg-chip-warn">{activeGlide.missing || 'Out of reach'}</span>
                    )}
                    <button
                      type="button"
                      class="sg-chip sg-chip-btn sg-chip-clear"
                      aria-label="Clear arrival"
                      title="Clear arrival"
                      onClick={() => setGlideTarget(null)}
                    >
                      <Glyph id="close" width={9} height={9} />
                    </button>
                  </>
                ) : null}
              </>
            ) : (
              <>
                {climbText ? <TierPill text={climbText} swatch={climbSw} /> : null}
                {liftLabel ? <span class="sg-chip sg-chip-lift">TOL {liftLabel}</span> : null}
              </>
            )}
            {activeSpatial && !activeSpatial.spatialReady && activeSpatial.hasForecastData ? (
              <span class="sg-chip" title="Single-point fallback">Point only</span>
            ) : null}
            {showAirspace && airspaceUnknown ? (
              <span class="sg-chip sg-chip-warn" title="Airspace didn't load">Airspace ?</span>
            ) : null}
          </div>
        </div>
      </header>

      <div class="sg-top-tools" role="group" aria-label="3D tools">
        <button
          type="button"
          class="sg-tool glass"
          aria-pressed={autoOrbit && !reducedMotion}
          aria-label="Orbit 360"
          title="Orbit 360"
          disabled={reducedMotion}
          onClick={() => setAutoOrbit(v => !v)}
        >
          <Glyph id="orbit" width={20} height={20} />
        </button>
        <button
          type="button"
          class="sg-tool glass"
          aria-label="Share 3D view"
          title="Share 3D view"
          onClick={handleShare3D}
        >
          <Glyph id="share" width={18} height={18} />
        </button>
        <button
          type="button"
          class="sg-tool glass"
          aria-label="Save 3D snapshot"
          title="Save 3D snapshot"
          onClick={handleSnapshot3D}
        >
          <Glyph id="download" width={18} height={18} />
        </button>
      </div>

      {(loadingTerrain || loadingForecast) && !terrainError ? (
        <div class="sg-status glass" role="status">
          <Glyph id="busy" width={13} height={13} />
          <span>{loadingTerrain ? 'Terrain' : 'Forecast'}</span>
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
          aria-label={playingDay ? 'Pause day' : 'Play daylight hours'}
          title={playingDay ? 'Pause day' : 'Play daylight hours'}
          disabled={daylight.length < 2}
          onClick={() => setPlayingDay(p => !p)}
        >
          <Glyph id={playingDay ? 'pause-bars' : 'play'} width={10} height={12} />
          <span>Day</span>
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
          aria-label="Glide ring"
          title="Glide ring"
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
        <a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener noreferrer">Mapterhorn</a>
        {credits.map((c, idx) => (
          <span key={idx}> · {renderCreditNodes(c)}</span>
        ))}
        {launchPois.length > 0 ? (
          <span>
            {' · '}
            <a href="https://www.paraglidingearth.com" target="_blank" rel="noopener noreferrer">ParaglidingEarth</a>
            {' · '}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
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
