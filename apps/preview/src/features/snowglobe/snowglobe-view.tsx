import {
  ApiClient,
  baseUnitSystem,
  formatAltitude,
  formatClimbRate,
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
  snowglobeUrlConfig,
  withSnowglobeUrl,
  type SnowglobeGlideState
} from '../../app/snowglobe-state';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { COARSE_MEDIA, prefersReducedMotion } from '../../platform/layout';
import type { PreviewStore } from '../../stores/app-store';
import { distanceText } from '../../ui/distance';
import { Glyph } from '../../ui/glyphs';
import { starFigure } from '../../layers/bands';
import { climbSwatch, windSwatch } from '../point/tier-colours';
import { assessedHourPresentation, cardHour, cardWeekday, TierPill, Verdict } from '../point/point-widgets';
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

type SnowglobeServices = Pick<Services, 'api' | 'mapSource'>;
const GLIDE_RATIOS = [6, 8, 10, 12] as const;

const SAFE_ANCHOR_RE = /<a\s+href="(https:\/\/[^"<>\s]+)"[^>]*>([^<]{1,120})<\/a>/gi;
const UNESCAPE_RE = /&(?:amp|lt|gt|quot|#39);/g;
const ENTITIES: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

function renderCreditNodes(creditHtml: string): ComponentChildren[] {
  const unesc = (s: string) => s.replace(UNESCAPE_RE, m => ENTITIES[m] ?? m);
  const nodes: ComponentChildren[] = [];
  let last = 0, key = 0;
  for (const match of creditHtml.matchAll(SAFE_ANCHOR_RE)) {
    const idx = match.index ?? 0;
    if (idx > last) nodes.push(unesc(creditHtml.slice(last, idx)));
    nodes.push(
      <a key={key++} href={unesc(match[1]!)} target="_blank" rel="noopener noreferrer">
        {unesc(match[2]!)}
      </a>
    );
    last = idx + match[0].length;
  }
  if (last < creditHtml.length) nodes.push(unesc(creditHtml.slice(last)));
  return nodes;
}

/** 3D terrain views read altitudes in MSL so launch, climb bar, Top of Lift, and Cloud base share one vertical datum. */
function formatMslAlt(mslM: number | null | undefined, units: DisplayUnits): string | null {
  if (mslM === null || mslM === undefined || !Number.isFinite(mslM)) return null;
  return `${formatAltitude(mslM, units)} MSL`;
}

function haversineM(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const s1 = Math.sin(dLat * 0.5), s2 = Math.sin(dLon * 0.5);
  const h = s1 * s1 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * s2 * s2;
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function decodeEncodedRoute(search: string): {
  readonly points: readonly GeoPoint[];
  readonly cumM: readonly number[];
  readonly totalM: number;
  readonly startIso: string | null;
  readonly speedMps: number;
} | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  const encoded = params.get('route');
  if (!encoded || encoded.length < 4 || encoded.length > 400) return null;
  const nums: number[] = [];
  let cur = 0, shift = 0;
  for (let i = 0; i < encoded.length; i++) {
    const b = encoded.charCodeAt(i) - 63;
    if (b < 0 || b > 63) return null;
    cur |= (b & 0x1f) << shift;
    if (b < 0x20) {
      nums.push(cur & 1 ? ~(cur >> 1) : cur >> 1);
      cur = 0;
      shift = 0;
    } else if ((shift += 5) > 30) {
      return null;
    }
  }
  if (shift !== 0 || nums.length % 2 !== 0 || nums.length < 4 || nums.length > 60) return null;
  const points: GeoPoint[] = [];
  let lat = 0, lon = 0;
  for (let i = 0; i < nums.length; i += 2) {
    lat += nums[i]!;
    lon += nums[i + 1]!;
    if (Math.abs(lat) > 90e5 || Math.abs(lon) > 180e5) return null;
    points.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  const cumM = [0];
  for (let i = 1; i < points.length; i++) {
    cumM.push(cumM[i - 1]! + haversineM(points[i - 1]!, points[i]!));
  }
  const totalM = cumM[cumM.length - 1] ?? 0;
  if (totalM <= 50 || totalM > 500_000) return null;
  const rawAt = params.get('routeAt');
  const startIso = rawAt && Number.isFinite(Date.parse(rawAt)) ? rawAt : null;
  const rawSpd = Number(params.get('routeSpeed'));
  const speedKmh = Number.isFinite(rawSpd) && rawSpd >= 5 && rawSpd <= 80 ? rawSpd : 22;
  return { points, cumM, totalM, startIso, speedMps: speedKmh / 3.6 };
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
  const isRoutePanelOpen = useComputed(() => routeOpen.value).value;
  const initUrlCfg = useMemo(() => snowglobeUrlConfig.peek(), []);

  const api: ForecastApiSeam = useMemo(
    () => services?.api ?? new ApiClient({ baseUrl: apiBaseUrl }),
    [services?.api]
  );
  const tileSource: TileRequestSource | undefined = services?.mapSource;
  const baseUrl = services?.mapSource.baseUrl ?? apiBaseUrl;

  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<SnowglobeRenderer | null>(null);
  const framesCacheRef = useRef<Map<string, SnowglobeFrameData>>(new Map());
  const terrainRef = useRef<SnowglobeTerrain | null>(null);

  const [showLift, setShowLift] = useState(true);
  const [showClouds, setShowClouds] = useState(true);
  const [showWind, setShowWind] = useState(true);
  const [showRidge, setShowRidge] = useState(() => Boolean(initUrlCfg?.ridge));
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
  const [autoOrbit, setAutoOrbit] = useState(() => initUrlCfg?.azimuthDeg === undefined && initUrlCfg?.elevDeg === undefined);
  const [playingDay, setPlayingDay] = useState(false);
  const [loadingTerrain, setLoadingTerrain] = useState(true);
  const [activeSpatial, setActiveSpatial] = useState<SnowglobeFrameData | null>(null);
  const [credits, setCredits] = useState<readonly string[]>([]);
  const [launchPois, setLaunchPois] = useState<readonly SnowglobeLaunchPoi[]>([]);
  const [footPx, setFootPx] = useState<number | null>(null);
  const [webglError, setWebglError] = useState(false);

  const didHopRef = useRef(false);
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

  // Direct rAF DOM fast-path: updates GPU translate3d coordinates & visibility with ZERO Preact VDOM re-renders!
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
      const span = el.lastElementChild;
      const nextText = `${compassPoint(fromDeg)} ${spd} ${unitLab}`;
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
        lzEl.dataset.state = lz.state;
        const sw = windSwatch(lz.speedMps);
        if (sw) lzEl.style.setProperty('--swatch-bg', sw.bg);
        lzEl.style.setProperty('--sg-x', `${lz.x.toFixed(2)}px`);
        lzEl.style.setProperty('--sg-y', `${lz.y.toFixed(2)}px`);
        const fromDeg = ((Math.atan2(-lz.u, -lz.v) * 180) / Math.PI + 360) % 360;
        const spd = displayedWindSpeed(lz.speedMps, curUnits);
        const prefix = lz.isPinned ? 'LZ' : 'Valley';
        const suffix = lz.state === 'blowout' ? ' !' : '';
        const text = `${prefix} · ${compassPoint(fromDeg)} ${spd} ${unitLab}${suffix}`;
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
      if (asEl.textContent !== item.label) asEl.textContent = item.label;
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
      tpBtn.toggleAttribute('data-active', item.active);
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

  // Active multi-turnpoint XC route decoded from Windmark's `route=` URL parameter (when >= 2 turnpoints exist)
  const routePlan = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const decoded = decodeEncodedRoute(window.location.search);
    if (!decoded) return null;
    const frames = forecast.build?.manifest.frames ?? [];
    const baseStartMs = decoded.startIso
      ? Date.parse(decoded.startIso)
      : (point.validMs ?? (frames[0] ? Date.parse(frames[0].validTime) : Date.now()));
    const turnpoints: Array<SnowglobeRouteTurnpoint & { readonly frameId: string | null }> = decoded.points.map((pt, i) => {
      const label = i === 0 ? 'Start' : i === decoded.points.length - 1 ? 'Goal' : `TP${i}`;
      const etaMs = baseStartMs + (decoded.cumM[i]! / Math.max(2, decoded.speedMps)) * 1000;
      let bestFrameId: string | null = null;
      let bestDiff = Infinity;
      for (const fr of frames) {
        const d = Math.abs(Date.parse(fr.validTime) - etaMs);
        if (d < bestDiff) {
          bestDiff = d;
          bestFrameId = fr.id;
        }
      }
      return { lat: pt.lat, lon: pt.lon, label, frameId: bestFrameId };
    });
    return { turnpoints, totalM: decoded.totalM };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forecast.build, forecast.selectedFrame, point.at, isRoutePanelOpen]);

  // Active selected target: Glide launch vs XC Route focus vs Point pin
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

  // 30 km 3D basin origin stays anchored while flying between ridges within ~11.5 km so clicks never reload or flash the scene!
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

  // Offset `(eastM, northM)` of the active selected point inside the loaded 30 km basin
  const pointOffset = useMemo((): [number, number] => {
    const base = terrainRef.current?.center ?? basinOrigin;
    if (!base || !selectedAt || !Number.isFinite(selectedAt.lat) || !Number.isFinite(selectedAt.lon)) return [0, 0];
    const mPerLon = terrainRef.current?.metresPerLon ?? Math.max(1e-3, Math.cos(base.lat * (Math.PI / 180))) * 111_320;
    return latLonToLocal(base, mPerLon, selectedAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basinOrigin, selectedAt, loadingTerrain]);
  const build = forecast.build;
  const selectedFrameId = forecast.selectedFrame;
  const frameEntry = useMemo(
    () => build?.manifest.frames.find(f => f.id === selectedFrameId) ?? null,
    [build, selectedFrameId]
  );
  const validMs = frameEntry ? Date.parse(frameEntry.validTime) : (point.validMs ?? null);
  const imperial = baseUnitSystem(intent.units) === 'imperial';

  // Mark `#app[data-snowglobe]` before paint so 2D map chrome steps aside with zero flash while `#clock-foot` stays active.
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

  // Close on Escape without registering as a click-outside popover (so pressing `#clock` never closes Snowglobe!).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        handleClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [handleClose]);

  const daylight = useMemo(() => {
    if (!build || !Number.isFinite(atLat) || !Number.isFinite(atLon)) return [];
    return resolveDaylightFrames(build, { lat: atLat, lon: atLon }, validMs, forecast.timeZone);
  }, [build, atLat, atLon, validMs, forecast.timeZone]);

  const didInitialSnap = useRef(false);
  // Snap off night ONLY once on initial open — never fight manual Clock drags across hours or days.
  useEffect(() => {
    if (didInitialSnap.current || !daylight.length || !selectedFrameId) return;
    didInitialSnap.current = true;
    if (!daylight.some(d => d.id === selectedFrameId)) {
      const ref = validMs ?? daylight[0]!.validMs;
      let best = daylight[0]!;
      for (const item of daylight) {
        if (Math.abs(item.validMs - ref) < Math.abs(best.validMs - ref)) best = item;
      }
      commands.selectFrameId(best.id, 'replace');
    }
  }, [daylight, selectedFrameId, validMs, commands]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const isMobile = typeof window.matchMedia === 'function' && window.matchMedia(COARSE_MEDIA).matches;
    let renderer: SnowglobeRenderer;
    try {
      renderer = new SnowglobeRenderer(canvas, isMobile, syncAnchorDom);
    } catch {
      setWebglError(true);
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
  }, [syncAnchorDom, initUrlCfg]);

  useEffect(() => {
    if (!glideState) return;
    setShowGlide(true);
    setGlideRatio(glideState.ratio);
    if (glideState.to) setGlideTarget(glideState.to);
  }, [glideState]);

  useEffect(() => {
    rendererRef.current?.setAutoOrbit(autoOrbit);
  }, [autoOrbit]);

  // Load DEM, progressive satellite drape, and `/v1/terrain/ridge` response when the 30 km basin origin shifts (> 9.8 km hop).
  useEffect(() => {
    if (!Number.isFinite(atLat) || !Number.isFinite(atLon)) return;
    const ac = new AbortController();
    const isMobile = typeof window.matchMedia === 'function' && window.matchMedia(COARSE_MEDIA).matches;
    const validIso = validMs !== null ? new Date(validMs).toISOString() : null;
    const hadTerrain = terrainRef.current !== null;
    if (!hadTerrain) setLoadingTerrain(true);
    framesCacheRef.current.clear();

    void loadSnowglobeTerrain({ lat: atLat, lon: atLon }, ac.signal)
      .then(terrain => {
        if (ac.signal.aborted) return;
        terrainRef.current = terrain;
        rendererRef.current?.setTerrain(terrain);
        setLoadingTerrain(false);
        setGlideSolveTick(n => n + 1);

        void loadSnowglobeSatellite(
          terrain,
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

        void loadSnowglobeLaunchPois(terrain, ac.signal).then(pois => {
          if (ac.signal.aborted) return;
          setLaunchPois(pois);
          rendererRef.current?.setLaunchPois(pois);
        });
      })
      .catch(() => {
        if (!ac.signal.aborted) setLoadingTerrain(false);
      });

    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atLat, atLon, intent.satelliteSeason, tileSource, baseUrl]);

  // Lazy-load 50 m ridge response only when the pilot toggles Ridge ON (off by default).
  const ridgeLoadedForRef = useRef('');
  useEffect(() => {
    const terrain = terrainRef.current;
    if (!showRidge || !terrain || loadingTerrain) return;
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
  }, [showRidge, loadingTerrain, tileSource, baseUrl, atLat, atLon]);

  // Lazy-load 3D OpenAIP airspace volumes when Airspace is active in the 3D basin
  const airspaceLoadedForRef = useRef('');
  useEffect(() => {
    const terrain = terrainRef.current;
    if (!showAirspace || AIRSPACE_TAG === '' || !terrain || loadingTerrain) return;
    const key = `${terrain.center.lat.toFixed(4)},${terrain.center.lon.toFixed(4)},${point.levels?.length ?? 0}`;
    if (airspaceLoadedForRef.current === key) return;
    const ac = new AbortController();
    void loadSnowglobeAirspace3D(terrain, point.levels, ac.signal).then(volumes => {
      if (!ac.signal.aborted) {
        airspaceLoadedForRef.current = key;
        rendererRef.current?.setAirspaceVolumes(volumes);
      }
    });
    return () => ac.abort();
  }, [showAirspace, loadingTerrain, point.levels, atLat, atLon]);

  // Sync 3D Multi-Turnpoint XC Route cylinders & course ribbon into the renderer
  useEffect(() => {
    rendererRef.current?.setRoute(routePlan?.turnpoints ?? [], routeIdx);
  }, [routePlan, routeIdx, loadingTerrain]);

  const daylightKey = useMemo(() => daylight.map(d => d.id).join(','), [daylight]);
  const selectedRef = useRef(selectedFrameId);
  selectedRef.current = selectedFrameId;

  // Load & warm the active local day's daylight spatial 3D frames via `ApiClient` (`samples` & `profile`).
  useEffect(() => {
    const terrain = terrainRef.current;
    if (!build || !terrain || !daylight.length || loadingTerrain) return;
    const ac = new AbortController();
    const priority = selectedRef.current ?? daylight[0]!.id;
    const alreadyCached = daylight.filter(d => framesCacheRef.current.get(d.id)?.spatialReady).length;
    if (alreadyCached === daylight.length) return;

    // Degraded-cellular / offline fallback: if spatial `/samples` hasn't landed yet or is offline, ensure an immediate frame is active!
    if (!framesCacheRef.current.has(priority)) {
      const seriesFrame = point.series?.frames.find(f => f.id === priority) ?? point.series?.frames[0];
      const ms = validMs ?? Date.now();
      const fallbackFrame = buildSnowglobeFrameData(priority, ms, terrain, null, seriesFrame, null);
      rendererRef.current?.setFrame(fallbackFrame, sunDirectionWorld(terrain.center, ms));
      setActiveSpatial(prev => prev ?? fallbackFrame);
    }

    void loadSnowglobeDayFrames({
      api,
      build,
      terrain,
      daylight,
      priorityFrameId: priority,
      pointSeries: point.series,
      signal: ac.signal,
      onFrame: frameData => {
        framesCacheRef.current.set(frameData.frameId, frameData);
        if (frameData.frameId === selectedRef.current) {
          const sun = sunDirectionWorld(terrain.center, frameData.validMs);
          rendererRef.current?.setFrame(frameData, sun);
          setActiveSpatial(frameData);
          setGlideSolveTick(n => n + 1);
        }
      }
    });

    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, build, daylightKey, loadingTerrain]);

  // Instantaneous Clock scrub response: push cached spatial frame, or synthesize immediately from `point.series` while spatial warms!
  useEffect(() => {
    const terrain = terrainRef.current;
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
      const seriesFrame = point.series?.frames.find(f => f.id === selectedFrameId);
      if (seriesFrame) {
        const quick = buildSnowglobeFrameData(selectedFrameId, ms, terrain, null, seriesFrame, null);
        rendererRef.current?.setFrame(quick, sun);
        setActiveSpatial(quick);
        setGlideSolveTick(n => n + 1);
        return;
      }
    }
    rendererRef.current?.setSun(sun);
  }, [selectedFrameId, validMs, atLat, atLon, point.series, loadingTerrain]);

  // Daylight progression player: steps Windmark's native Clock across today's daylight frames.
  useEffect(() => {
    if (!playingDay || daylight.length < 2) return;
    const timer = window.setInterval(() => {
      const curId = selectedRef.current;
      const idx = daylight.findIndex(d => d.id === curId);
      const next = daylight[(idx + 1) % daylight.length]!;
      commands.selectFrameId(next.id, 'replace');
    }, 1150);
    return () => window.clearInterval(timer);
  }, [playingDay, daylight, commands]);

  // Pause auto-play whenever the user interacts directly with `#clock-foot`.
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
    if (snowglobeGlide.peek()) {
      snowglobeGlide.value = null;
    }
    setGlideTarget(null);
    if (routeOpen.peek()) {
      setRouteFocusAt(geo);
      return;
    }
    setRouteFocusAt(null);
    didHopRef.current = true;
    if (commands.pickPoint) {
      commands.pickPoint(geo);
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
    if (routeOpen.peek()) {
      setRouteFocusAt(geo);
    } else {
      setRouteFocusAt(null);
      didHopRef.current = true;
      commands.pickPoint?.(geo);
    }
    if (tp.frameId) {
      commands.selectFrameId(tp.frameId, 'replace');
    }
  }, [routePlan, routeIdx, commands]);

  const onPointerUp = useCallback((e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchDist.current = null;
    const press = clickStartRef.current;
    if (pointers.current.size === 0) {
      clickStartRef.current = null;
      if (press?.moved && rendererRef.current) {
        const ang = rendererRef.current.getCameraAngles();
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
      }
    }
    if (
      press &&
      !press.moved &&
      !press.multi &&
      e.type === 'pointerup' &&
      performance.now() - press.t < 500
    ) {
      const canvas = canvasRef.current;
      const terrain = terrainRef.current;
      if (!canvas || !terrain) return;
      const rect = canvas.getBoundingClientRect();
      const hit = rendererRef.current?.pickTerrain(e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) return;

      // Consolidated dual-click when Glide Ring is active (and Shift isn't held):
      // - Clicking INSIDE the reachable 3D glide ring adjusts the 3D Glide Arrival Target!
      // - Clicking OUTSIDE the glide ring Red-Ring Jumps the Launch to that peak/ridge!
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

      // Snap within 300 m to a catalogued launch POI so clicking near a launch locks onto its official site & wind sectors!
      const nearPoi = launchPoisRef.current.find(p => Math.hypot(p.eastM - hit.eastM, p.northM - hit.northM) < 300);
      const geo = nearPoi
        ? { lat: nearPoi.lat, lon: nearPoi.lon }
        : localToLatLon(terrain.center, terrain.metresPerLon, hit.eastM, hit.northM);
      jumpLaunchTo(geo, nearPoi?.name ?? '');
    }
  }, [jumpLaunchTo, showGlide, glideRatio, glideFromTol, glideTarget, showRidge, showAirspace]);

  const onPointerLeave = useCallback(() => {
    canvasRef.current?.removeAttribute('data-hover');
    rendererRef.current?.clearHover();
  }, []);

  const onWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    const factor = Math.exp(Math.max(-0.25, Math.min(0.25, e.deltaY * 0.0012)));
    rendererRef.current?.zoomBy(factor);
  }, []);

  const values = point.card ?? null;
  const cardReady = !point.busy && values !== null;
  const cardValues = cardReady ? values : null;

  // Immediate spatial fallback at `(pointOffset)` so intra-basin 3D hops update altitude, TOL, climb & wind on frame 0 without waiting!
  const localSpatial = useMemo(() => {
    if (!activeSpatial) return null;
    const [eM, nM] = pointOffset;
    const u01 = Math.max(0, Math.min(1, eM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const v01 = Math.max(0, Math.min(1, nM / (2 * SNOWGLOBE_RADIUS_M) + 0.5));
    const mask = bilerpGrid(activeSpatial.liftMask64, FIELD_TEX_SIDE, u01, v01);
    const liftM = mask >= 0.45 ? bilerpGrid(activeSpatial.liftMsl64, FIELD_TEX_SIDE, u01, v01) : null;
    const climb = mask >= 0.45 ? peakNetClimbMps(bilerpGrid(activeSpatial.climb64, FIELD_TEX_SIDE, u01, v01)) : null;
    const sp = activeSpatial.spatialWind;
    const wU = sp ? bilerpGrid(sp.u10, WIND_GRID_SIDE, u01, v01) : null;
    const wV = sp ? bilerpGrid(sp.v10, WIND_GRID_SIDE, u01, v01) : null;
    return { liftM, climb, wU, wV };
  }, [activeSpatial, pointOffset]);

  // Keep the 3D Climb Bar, Wind-Sector Wedge, Wind Sail & helicopter camera focus smoothly synced to the selected point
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
      lclMslM: cardValues?.cloudBase ? cardValues.liftMslM : null,
      climbMps: cardValues?.climbMps ?? null,
      noLift: Boolean(cardValues?.noLift),
      windSectors: routeFocusAt ? undefined : point.site?.wind,
      windEstimated: routeFocusAt ? undefined : point.site?.windEstimated,
      surfaceWindFromDeg: cardValues?.windFromDeg ?? fallbackDir,
      surfaceWindMps: cardValues?.windMps ?? fallbackSpd,
      launchGustKmh: cardValues?.launchGustKmh ?? null,
      animate: !prefersReducedMotion()
    });
  }, [pointOffset, cardValues, localSpatial, point.site?.wind, point.site?.windEstimated, routeFocusAt]);

  const hour = useMemo(
    () => assessedHourPresentation({
      values: cardValues,
      units: intent.units,
      sectors: point.site?.wind,
      sectorsEstimated: point.site?.windEstimated
    }),
    [cardValues, intent.units, point.site?.wind, point.site?.windEstimated]
  );

  const localDemM = terrainRef.current && (terrainRef.current.maxElevM > 0 || terrainRef.current.minElevM < 0)
    ? terrainRef.current.elevAt(pointOffset[0], pointOffset[1])
    : null;
  const groundM = glideState
    ? (localDemM ?? terrainRef.current?.centerElevM ?? null)
    : (point.site?.altitude ?? (!point.busy ? point.elevationM : null) ?? localDemM ?? point.elevationM ?? null);
  const activeTp = routePlan && routePlan.turnpoints.length >= 2
    ? routePlan.turnpoints[Math.min(routeIdx, routePlan.turnpoints.length - 1)] ?? null
    : null;
  const placeTitle = glideState
    ? (glideState.from.name || `${glideState.from.lat.toFixed(3)}°, ${glideState.from.lon.toFixed(3)}°`)
    : routeFocusAt && activeTp
      ? `${activeTp.label} · ${routeFocusAt.lat.toFixed(3)}°, ${routeFocusAt.lon.toFixed(3)}°`
      : (point.location || (selectedAt ? `${selectedAt.lat.toFixed(3)}°, ${selectedAt.lon.toFixed(3)}°` : 'Launch'));
  const groundText = glideState && glideState.startM !== null
    ? `${formatAltitude(glideState.startM, intent.units)} MSL`
    : (groundM !== null && Number.isFinite(groundM) ? `${formatAltitude(groundM, intent.units)} MSL` : null);

  const fallbackWindSpd = localSpatial?.wU !== null && localSpatial?.wU !== undefined && localSpatial.wV !== null
    ? Math.hypot(localSpatial.wU, localSpatial.wV)
    : null;
  const fallbackWindDir = fallbackWindSpd !== null && fallbackWindSpd > 0.2
    ? ((Math.atan2(-localSpatial!.wU!, -localSpatial!.wV!) * 180) / Math.PI + 360) % 360
    : null;

  const windDir = cardValues?.windFromDeg ?? fallbackWindDir;
  const windSpd = cardValues?.windMps ?? fallbackWindSpd;
  const gustSpd = cardValues?.gustMps ?? null;
  const spdUnit = windSpeedUnitLabel(intent.units);
  const dispSpd = windSpd !== null && Number.isFinite(windSpd) ? displayedWindSpeed(windSpd, intent.units) : null;
  const dispGust = gustSpd !== null && windSpd !== null && gustSpd > windSpd + 1.5 ? displayedGustSpeed(gustSpd, intent.units) : null;
  const windText = dispSpd !== null
    ? `${windDir !== null ? `${compassPoint(windDir)} ` : ''}${dispSpd}${dispGust !== null ? ` G${dispGust}` : ''} ${spdUnit}`
    : null;

  const liftMsl = cardValues ? cardValues.liftMslM : (localSpatial?.liftM ?? activeSpatial?.centerLiftMslM ?? null);
  const lclMsl = activeSpatial?.centerLclMslM ?? (cardValues?.cloudBase ? cardValues.liftMslM : null);
  const liftLabel = cardValues?.noLift ? null : formatMslAlt(liftMsl, intent.units);
  const lclLabel = formatMslAlt(lclMsl, intent.units);
  const climbMps = cardValues ? cardValues.climbMps : (localSpatial?.climb ?? activeSpatial?.centerClimbMps ?? null);
  const climbSw = climbSwatch(climbMps);
  const climbText = climbMps !== null && climbMps > 0.05 ? formatClimbRate(climbMps, intent.units) : null;

  const canGlideFromTol = liftMsl !== null && groundM !== null && liftMsl > groundM + 80 && !cardValues?.noLift;
  const glideStartMsl = useMemo(() => {
    if (glideFromTol && canGlideFromTol && liftMsl !== null) return liftMsl;
    if (glideState?.startM !== null && glideState?.startM !== undefined) return glideState.startM;
    if (groundM !== null && Number.isFinite(groundM)) return groundM + 15;
    return null;
  }, [glideFromTol, canGlideFromTol, liftMsl, glideState?.startM, groundM]);

  // Synchronize 3D layers, 30 km basin glide ring solver, and pinned 3D glide flight path ribbon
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
      glideStartMsl,
      airspace: showAirspace,
      reducedMotion: prefersReducedMotion(),
      imperial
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
    const fromMeta = { lat: selectedAt.lat, lon: selectedAt.lon, ...(placeTitle ? { name: placeTitle } : {}) };
    if (!glideTarget) {
      const idle: SnowglobeGlideState = {
        from: fromMeta,
        startM: glideStartMsl,
        ratio: glideRatio,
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
    const terrain = terrainRef.current;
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
        startM: solved.startM,
        ratio: glideRatio,
        to: glideTarget,
        arrivalM: solved.arrivalM,
        distanceM: solved.distanceM,
        missing: null,
        path: solved.path
      };
    } else if (
      !glideFromTol &&
      glideState &&
      glideState.to &&
      Math.abs(glideState.to.lat - glideTarget.lat) < 1e-5 &&
      Math.abs(glideState.to.lon - glideTarget.lon) < 1e-5 &&
      (glideState.path.length >= 2 || Boolean(glideState.missing))
    ) {
      next = { ...glideState, ratio: glideRatio };
    } else {
      const distM = terrain
        ? (() => {
          const [te, tn] = latLonToLocal(terrain.center, terrain.metresPerLon, glideTarget);
          return Math.hypot(te - pointOffset[0], tn - pointOffset[1]);
        })()
        : null;
      next = {
        from: fromMeta,
        startM: glideStartMsl,
        ratio: glideRatio,
        to: glideTarget,
        arrivalM: null,
        distanceM: distM,
        missing: loadingTerrain ? null : 'Out of reach',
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
    glideState,
    selectedAt,
    placeTitle,
    pointOffset,
    loadingTerrain,
    imperial,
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
    const renderer = rendererRef.current;
    if (renderer) {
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
    }
    if (commands.shareView) {
      commands.shareView();
      return;
    }
    const href = withSnowglobeUrl(window.location.href);
    void navigator.clipboard?.writeText(href).then(
      () => commands.hint('Copied 3D link'),
      () => commands.hint("Couldn't copy")
    );
  }, [commands, showGlide, glideRatio, glideFromTol, glideTarget, showRidge, showAirspace]);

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
    const modelStr = build?.manifest.model?.toUpperCase() ?? null;
    const starsStr = hour.stars?.stars != null && hour.stars.stars >= 0.5
      ? `${starFigure(hour.stars.stars)}★`
      : null;
    const titleLine = [placeTitle, groundText].filter(Boolean).join(' · ');
    const metaLine = [
      timeStr,
      modelStr,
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

    const stamp = 'Windmark 3D · Mapterhorn';
    ctx2d.font = `600 ${Math.round(11 * scale)}px system-ui, -apple-system, sans-serif`;
    const sw = ctx2d.measureText(stamp).width + Math.round(14 * scale);
    const sh = Math.round(22 * scale);
    ctx2d.fillStyle = 'rgba(13, 20, 34, 0.72)';
    ctx2d.beginPath();
    ctx2d.roundRect(w - sw - pad, h - sh - pad, sw, sh, Math.round(6 * scale));
    ctx2d.fill();
    ctx2d.fillStyle = '#e2e8f0';
    ctx2d.fillText(stamp, w - sw - pad + Math.round(7 * scale), h - pad - Math.round(7 * scale));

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
    build?.manifest.model,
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
        class="sg-canvas"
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
        />
      ))}

      <div
        ref={valleyLzRef}
        hidden
        class="sg-lz"
      >
        <i class="sg-rung-dot" aria-hidden="true" />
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
        <span>{activeGlide?.arrivalM !== null ? 'Arrival' : 'Glide'}</span>
        <strong>
          {activeGlide?.arrivalM !== null && activeGlide?.arrivalM !== undefined
            ? `+${formatAltitude(Math.max(0, activeGlide.arrivalM), intent.units)} AGL`
            : (activeGlide?.missing ?? '')}
        </strong>
      </div>

      <header class="sg-head glass">
        <button type="button" class="sg-back" aria-label="Back to map" title="Back to map" onClick={handleClose}>
          <Glyph id="back" width={19} height={19} />
        </button>
        <div class="sg-title">
          <div class="sg-place-row">
            <strong class="sg-place">{placeTitle}</strong>
            {groundText ? <span class="sg-elev">{groundText}</span> : null}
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
                  ◀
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
                  ▶
                </button>
              </>
            ) : null}
            {hour.stars ? <Verdict stars={hour.stars} visibility={null} rough={hour.rough} cueOpen={false} onToggleCue={() => {}} /> : null}
            {windText ? <span class="sg-chip">{windText}</span> : null}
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
                      <span class="sg-chip">{activeGlide.missing || 'Out of reach'}</span>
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
                ) : (
                  <span class="sg-chip">Tap ring for arrival</span>
                )}
              </>
            ) : (
              <>
                {climbText ? <TierPill text={climbText} swatch={climbSw} /> : null}
                {liftLabel ? <span class="sg-chip sg-chip-lift">TOL {liftLabel}</span> : null}
              </>
            )}
          </div>
        </div>
      </header>

      <div class="sg-top-tools" role="group" aria-label="3D tools">
        <button
          type="button"
          class="sg-tool glass"
          aria-pressed={autoOrbit}
          aria-label="Orbit 360"
          title="Orbit 360"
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

      {(loadingTerrain || !activeSpatial) && !webglError ? (
        <div class="sg-status glass" role="status">
          <Glyph id="busy" width={13} height={13} />
          <span>{loadingTerrain ? 'Terrain' : 'Forecast'}</span>
        </div>
      ) : null}

      {webglError ? (
        <div class="sg-error glass" role="alert">3D unavailable on this device</div>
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
          {playingDay ? <Glyph id="pause-bars" width={11} height={12} /> : <span class="sg-play-tri" aria-hidden="true" />}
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
      </p>
    </section>
  );
}
