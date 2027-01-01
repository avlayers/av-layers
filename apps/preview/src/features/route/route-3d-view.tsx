/** Unified V1 (`apps/preview`) 3D Explorer & Fly-Along for Routes, Points, Launches & Glides via `@av/route3d`. */
import { useComputed } from '@preact/signals';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DisplayUnits, GeoPoint } from '@av/client';
import { cumulativeM } from '@av/client/route/model';
import { applyHazardSpans } from '@av/client/route/hazards';
import { clearedGround, condition } from '@av/client/route/reading';
import { distanceM } from '@av/contracts/geometry';
import { KPH_PER_MPS } from '@av/contracts/units';
import {
  dataKey,
  defaultQuality,
  nextSpeed,
  routeGround,
  type Route3DAirspaceZone,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DController,
  type Route3DData,
  type Route3DGround,
  type Route3DImagery,
  type Route3DLandmark,
  type Route3DQuality,
  type Route3DSample,
  type Route3DTelemetry,
  type Route3DTurnpoint
} from '@av/route3d/contract';
import type { PreviewCommands } from '../../app/preview-commands';
import type { Services } from '../../app/services';
import { setSnowglobeMenuCloser, snowglobeGlide, snowglobeRoute, snowglobeZoom, type SnowglobeRouteState } from '../../app/snowglobe-state';
import type { AltitudeReference } from '../../layers/lift';
import { dismissMenuOn, sceneGaps, type Route3DMenu } from '@av/route3d/console';
import { sinkMs } from '../glide/glide-model';
import { glideSettings, type GlideSettings } from '../glide/glide-settings';
import { modelCreditHtml, SATELLITE_TILES, satelliteCreditsForView, satelliteImagery } from '../map/basemap';
import { prefersReducedMotion } from '../../platform/layout';
import { online } from '../../platform/network';
import type { PreviewStore } from '../../stores/app-store';
import type { SiteCatalog } from '../sites/site-catalog';
import { distanceText } from '../../ui/distance';
import { Glyph } from '../../ui/glyphs';
import { V1FlightConsole, v1Readout } from './route-3d-console';
import {
  buildV1Point3DData,
  fraction,
  hazardWord,
  liftOf,
  loadV1AirspaceZones,
  mapV1Condition,
  NO_CLOUD,
  nearbyLaunchLandmarks,
  v1Format,
  v1Theme,
  windOf,
  windVectorFrom
} from './route-3d-point';
import type { RouteWind } from './route-winds';
import { arrivalCoverage, blockedAlong, clockText, turnpointEtaMs } from './route-profile';
import './route-3d.css';

const link = (href: string, text: string) => <a href={href} target="_blank" rel="noopener noreferrer">{text}</a>;
/** Text and HTTPS links of a sanitized credit (`sanitizeAttributionHtml`). */
const creditNodes = (html: string) =>
  [...new DOMParser().parseFromString(html, 'text/html').body.childNodes].map(node =>
    node instanceof HTMLAnchorElement && node.protocol === 'https:' ? link(node.href, node.textContent ?? '') : node.textContent
  );
/** Degrees of latitude around the centre that the satellite credits cover. */
const CREDIT_SPAN = 0.15;

/** Licence credits of what the 3D view draws: heights, forecast, imagery, launches and airspace. */
function Credit3D({ data, at, model }: { readonly data: Route3DData | null; readonly at: GeoPoint; readonly model: string | null }) {
  const html = useMemo(() => {
    const photo = data?.theme.basemap === 'satellite' && data.theme.imagery && SATELLITE_TILES;
    const box = [at.lon - CREDIT_SPAN, at.lat - CREDIT_SPAN, at.lon + CREDIT_SPAN, at.lat + CREDIT_SPAN] as const;
    return [modelCreditHtml(model), ...(photo ? satelliteCreditsForView(box, 12, 'base') : [])].filter(part => part !== undefined);
  }, [data?.theme.basemap, data?.theme.imagery, at, model]);
  return (
    <p class="v1-r3d-credit">
      {link('https://mapterhorn.com/attribution', '© Mapterhorn')}
      {html.map(part => <span key={part}> · {creditNodes(part)}</span>)}
      {data?.landmarks.length ? <> · {link('https://www.paragliding.earth/', 'ParaglidingEarth')} (CC BY-SA 3.0) · {link('https://www.openstreetmap.org/copyright', '© OpenStreetMap')}</> : null}
      {data?.layers.airspace && data.airspace.length > 0 ? <> · {link('https://www.openaip.net/', 'openAIP')} (CC BY-NC 4.0)</> : null}
    </p>
  );
}

/** Wind at a height from the route's multi-height winds (`RouteWind`) over one sample: nearest level below, null above. */
function windAtFrom(levels: readonly RouteWind[]): Pick<Route3DSample, 'windProfile' | 'windAtAlt'> {
  if (levels.length === 0) return {};
  const vectors = levels.map(w => [w.heightM, ...windVectorFrom(w.mps, w.fromDeg)] as const);
  const windAtAlt: Route3DSample['windAtAlt'] = altM => {
    if (altM > vectors.at(-1)![0]) return null;
    const hi = vectors.findIndex(([h]) => h >= altM);
    if (hi <= 0) return [vectors[0]![1], vectors[0]![2]];
    const [h0, u0, v0] = vectors[hi - 1]!;
    const [h1, u1, v1] = vectors[hi]!;
    const t = (altM - h0) / Math.max(1, h1 - h0);
    return [u0 + (u1 - u0) * t, v0 + (v1 - v0) * t];
  };
  return { windAtAlt, windProfile: vectors.flat() };
}

/** The ground (m MSL) nearest `atM` that has loaded; null until any has. */
function groundNearest({ groundAt, groundMid, ground }: NonNullable<SnowglobeRouteState['profile']>, atM: number): number | null {
  const last = groundAt.length - 1, i = Math.round((atM / (groundAt[last] || 1)) * last);
  for (let d = 0; d <= last; d++)
    for (const at of [i - d, i + d])
      for (const m of [groundMid[at], ground[at]]) if (m !== undefined && Number.isFinite(m)) return m;
  return null;
}

/** Notices for what the profile could not read. */
const LACKS = { forecast: 'No forecast', terrain: 'No terrain data' } as const;

/** The planner's speed over the ground at `atM`; undefined where it has none. */
const groundSpeedAt = ({ speedSpans }: NonNullable<SnowglobeRouteState['profile']>, atM: number): number | undefined =>
  (speedSpans?.find(span => atM < span.endM) ?? speedSpans?.at(-1))?.speedMps ?? undefined;

const routeKeyOf = (points: SnowglobeRouteState['points']): string => points.map(p => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';');

/** Greatest distance between the places whose airspace covers a route, m. */
const AIRSPACE_STEP_M = 25_000;
/** Places along a route, its turnpoints included. */
function alongRoute(points: readonly GeoPoint[]): readonly GeoPoint[] {
  return points.flatMap((to, i) => {
    const from = points[i - 1];
    if (!from) return [to];
    const n = Math.max(1, Math.ceil(distanceM(from, to) / AIRSPACE_STEP_M));
    return Array.from({ length: n }, (_, k) => ({ lat: from.lat + ((to.lat - from.lat) * (k + 1)) / n, lon: from.lon + ((to.lon - from.lon) * (k + 1)) / n }));
  });
}

/** The ground and turnpoints of a route that has no forecast, or none yet. */
function routeWithoutForecast(
  route: SnowglobeRouteState,
  units: DisplayUnits,
  reference: AltitudeReference,
  basemap: Route3DBasemap,
  isOnline: boolean,
  imagery: Route3DImagery | null,
  airspace: readonly Route3DAirspaceZone[],
  landmarks: readonly Route3DLandmark[]
): Route3DData {
  const cum = cumulativeM(route.points);
  const totalMetres = Math.max(1, cum.at(-1)!);
  const startMs = route.startMs ?? Date.now();
  return routeGround({
    routeKey: routeKeyOf(route.points),
    totalMetres,
    startMs,
    format: v1Format(units, reference),
    turnpoints: route.points.map((pt, idx) => ({
      id: `v1-tp-${idx}`,
      name: pt.name || (idx === 0 ? 'Launch' : idx === route.points.length - 1 ? 'Goal' : `TP ${idx}`),
      lat: pt.lat,
      lon: pt.lon,
      metres: cum[idx]!,
      timeMs: startMs,
      groundM: 0,
      verdict: 'unknown',
      clockLabel: '',
      distLabel: idx === 0 ? 'Launch' : distanceText(cum[idx]!, units)
    })),
    airspace,
    landmarks,
    lacks: !isOnline ? 'Offline' : route.failed ? LACKS[route.failed] : route.profile ? null : LACKS.forecast,
    theme: v1Theme(isOnline, basemap, imagery)
  });
}

const MAX_ALERTS = 3;
/** Where each stretch of one hazard starts, along the route: hazards before cautions, and every kind before a repeat. */
function alertsOf(samples: readonly Route3DSample[]): readonly (Route3DSample & { readonly reason: string })[] {
  const starts = samples.flatMap((s, i) => {
    const isAlert = (s.verdict === 'no' || s.verdict === 'care') && !!s.reason;
    return isAlert && samples[i - 1]?.reason !== s.reason ? [{ ...s, reason: s.reason! }] : [];
  });
  const rank = (s: (typeof starts)[number]) => (s.verdict === 'no' ? 0 : 2) + (starts.find(o => o.reason === s.reason) === s ? 0 : 1);
  return starts.sort((a, b) => rank(a) - rank(b) || a.metres - b.metres).slice(0, MAX_ALERTS).sort((a, b) => a.metres - b.metres);
}

/** The route profile in `@av/route3d` terms; null until the profile and its ground have loaded. */
function buildV1Route3DData(
  route: SnowglobeRouteState,
  units: DisplayUnits,
  reference: AltitudeReference,
  basemap: Route3DBasemap,
  isOnline: boolean,
  imagery: Route3DImagery | null,
  showLift: boolean,
  wing: GlideSettings,
  airspace: readonly Route3DAirspaceZone[],
  landmarks: readonly Route3DLandmark[]
): Route3DData | null {
  const profile = route.profile ?? null;
  if (route.points.length < 2 || !profile || profile.samples.length === 0 || groundNearest(profile, 0) === null) return null;
  const cum = route.cumulative ?? cumulativeM(route.points);
  const totalMetres = Math.max(1, cum.at(-1) ?? 1);
  const startMs = route.startMs ?? Date.now();
  const tz = route.timeZone ?? 'UTC';
  const speedMps = Math.max(1, route.speedMps);

  const windsAt = new Map<number, RouteWind[]>();
  for (const w of profile.winds ?? []) {
    const list = windsAt.get(w.atM);
    if (list) list.push(w);
    else windsAt.set(w.atM, [w]);
  }
  for (const list of windsAt.values()) list.sort((a, b) => a.heightM - b.heightM);

  // As the 2D line: hazards between samples count, and ceilings clear the highest ground around each.
  const values = applyHazardSpans(profile.samples, profile.values, totalMetres, profile.hazardSpans);
  const cleared = clearedGround(profile, profile.samples.map(sp => sp.atM));
  const samples: Route3DSample[] = profile.samples.map((sp, i) => {
    // Past the place where headwind stops the wing, the weather at the nominal time.
    const v = values[i] ?? profile.unreached?.[i] ?? null;
    const parent = profile.parent?.[i];
    const isWarned = parent?.state === 'warning';
    const gnd = groundNearest(profile, sp.atM)!;
    const lift = liftOf(v);
    const wind = v ? windOf(v.windMps, v.windFromDeg) : null;
    return {
      lat: sp.lat,
      lon: sp.lon,
      metres: sp.atM,
      timeMs: Number.isFinite(sp.etaMs) ? sp.etaMs : startMs + (sp.atM / speedMps) * 1000,
      groundM: gnd,
      speedMps: groundSpeedAt(profile, sp.atM),
      altM: Math.max(gnd + 90, Math.min((lift.lclM ?? Infinity) - 60, v?.liftMslM ?? lift.topM ?? gnd + 90)),
      ...windAtFrom(windsAt.get(sp.atM) ?? []),
      ...lift,
      windU: wind?.[0] ?? null,
      windV: wind?.[1] ?? null,
      waveW: 0,
      cloudLow: fraction(v?.lowCloudPercent ?? null),
      // Route packs carry low and total cover: the rest of the total draws as thin high cloud.
      cloudMid: null,
      cloudHigh: v?.cloudCoverPercent != null && v.lowCloudPercent !== null ? Math.max(0, v.cloudCoverPercent - v.lowCloudPercent) / 100 : null,
      cape: null,
      precipRate: v?.precipMmHr ?? null,
      stormLevel: v ? (v.stormLevel ?? 0) : null,
      fogTopM: null,
      visibilityM: null,
      verdict: isWarned ? 'no' : mapV1Condition(v ? condition(v, cleared[i] ?? null) : 'none'),
      reason: v?.hazard ?? (isWarned ? (parent?.assessment?.limit ?? 'hazard') : (v?.weatherCap ?? null))
    };
  });

  const { unknownEnd } = arrivalCoverage(profile, route.failed === 'forecast');
  const reachM = blockedAlong(profile);
  const turnpoints: Route3DTurnpoint[] = route.points.map((pt, idx) => {
    const m = cum[idx] ?? 0;
    const eta = idx > 0 && unknownEnd ? Infinity : turnpointEtaMs(profile, idx);
    const nearest = samples.reduce((best, s) => (Math.abs(s.metres - m) < Math.abs(best.metres - m) ? s : best), samples[0]!);
    return {
      id: `v1-tp-${idx}`,
      name: pt.name || (idx === 0 ? 'Launch' : idx === route.points.length - 1 ? 'Goal' : `TP ${idx}`),
      lat: pt.lat,
      lon: pt.lon,
      metres: m,
      timeMs: Number.isFinite(eta) ? eta : startMs + (m / speedMps) * 1000,
      groundM: nearest.groundM,
      verdict: nearest.verdict,
      clockLabel: clockText(eta, tz, startMs),
      distLabel: idx === 0 ? 'Launch' : distanceText(m, units)
    };
  });

  const anchors: Route3DAnchor[] = [
    { id: 'overview', kind: 'overview', label: 'Overview', sub: distanceText(totalMetres, units), metres: 0, tone: 'ok' },
    ...turnpoints.map((tp, idx): Route3DAnchor => ({
      id: tp.id,
      kind: idx === 0 ? 'start' : idx === turnpoints.length - 1 ? 'goal' : 'turnpoint',
      label: idx === 0 ? 'Launch' : idx === turnpoints.length - 1 ? 'Goal' : `TP ${idx}`,
      sub: tp.clockLabel,
      metres: tp.metres,
      tone: tp.verdict
    }))
  ];

  for (const s of alertsOf(samples)) {
    anchors.push({
      id: `v1-warn-${Math.round(s.metres)}`,
      kind: 'hazard',
      label: hazardWord(s.reason),
      sub: clockText(unknownEnd || (reachM !== null && s.metres > reachM) ? Infinity : s.timeMs, tz, startMs),
      metres: s.metres,
      tone: s.verdict
    });
  }

  return {
    mode: 'route',
    routeKey: routeKeyOf(route.points),
    totalMetres,
    startMs,
    endMs: samples.at(-1)?.timeMs ?? startMs + 3_600_000,
    airspeedMps: wing.speedKmh / KPH_PER_MPS,
    planAirspeedMps: speedMps,
    sinkMps: sinkMs(wing),
    reachM,
    ...(unknownEnd && { untimed: true }),
    format: v1Format(units, reference),
    turnpoints,
    samples,
    airspace,
    landmarks,
    anchors,
    lacks: !isOnline ? 'Offline' : route.failed ? LACKS[route.failed] : samples.some(s => s.cloudLow === null) ? NO_CLOUD : null,
    theme: v1Theme(isOnline, basemap, imagery),
    layers: { clouds: true, rain: true, wind: true, airspace: true, lift: showLift, ribbon: true, labels: true }
  };
}

type AirspaceResult = Awaited<ReturnType<typeof loadV1AirspaceZones>>;
const PENDING_AIRSPACE = { zones: [], isComplete: false } as const;

function useAirspace(places: string, levels: Parameters<typeof loadV1AirspaceZones>[1], online: boolean) {
  const query = useMemo(() => ({ places, levels, online }), [places, levels, online]);
  const [held, setHeld] = useState<{ query: typeof query; result: AirspaceResult } | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const receive = (result: AirspaceResult) => {
      if (!ctrl.signal.aborted) setHeld({ query, result });
    };
    void loadV1AirspaceZones(JSON.parse(query.places) as GeoPoint[], query.levels, ctrl.signal)
      .then(receive, () => receive(PENDING_AIRSPACE));
    return () => ctrl.abort();
  }, [query]);
  return held?.query === query ? held.result : null;
}

/** The map is covered. Only the 3D controls and a visible clock remain interactive. */
function coverMap(stage: HTMLElement, showClock: boolean) {
  const root = stage.parentElement;
  if (!root) return;
  const covered = root.querySelectorAll<HTMLElement>(
    ':scope > :is(#forecast-here,#map,#topbar,#right-rail,#route-host,#packs-host),' +
    (showClock ? '#map-controls > .sh-float, #map-dock > :not(#clock-foot)' : '#map-controls')
  );
  const background = [...covered].filter(node => !node.inert);
  for (const node of background) node.inert = true;
  return () => {
    for (const node of background) node.inert = false;
  };
}

export function Route3DV1View({
  store,
  commands,
  services,
  onClose
}: {
  readonly store: PreviewStore;
  readonly commands?: PreviewCommands;
  readonly services?: Pick<Services, 'api' | 'mapSource'> & { readonly sites?: () => SiteCatalog | null };
  readonly onClose: () => void;
}) {
  const route = useComputed(() => snowglobeRoute.value).value;
  const glide = useComputed(() => snowglobeGlide.value).value;
  const point = useComputed(() => store.view.point.value).value;
  const forecast = useComputed(() => store.view.forecast.value).value;
  const intent = useComputed(() => store.view.intent.value).value;
  const isOnline = useComputed(() => online.value).value;
  const wing = useComputed(() => glideSettings.value).value;

  const isRoute = Boolean(route && route.points.length >= 2);
  /** The tiles' description arrives after the view opens. */
  const imagery = useComputed(() => satelliteImagery('base')).value;
  const centerAt: GeoPoint = useMemo(() => {
    if (route && route.points.length >= 2) {
      const mid = route.points[Math.floor(route.points.length / 2)]!;
      return { lat: mid.lat, lon: mid.lon };
    }
    if (glide?.from) return glide.from;
    if (point.at) return point.at;
    if (forecast.mapCenter) return { lat: forecast.mapCenter.lat, lon: forecast.mapCenter.lng };
    return { lat: 46.418, lon: 8.117 };
  }, [route, glide?.from, point.at, forecast.mapCenter]);

  const hostRef = useRef<HTMLDivElement>(null);
  const ctrlRef = useRef<Route3DController | null>(null);
  const hoursRef = useRef<readonly { frameId: string; metres: number }[]>([]);
  const frameRef = useRef(forecast.selectedFrame);
  const playingRef = useRef(false);
  const commandsRef = useRef(commands);
  const onCloseRef = useRef(onClose);
  commandsRef.current = commands;
  onCloseRef.current = onClose;

  const [ready, setReady] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [width, setWidth] = useState(() => (typeof window !== 'undefined' ? window.innerWidth : 1024));
  const [playing, setPlaying] = useState(false);
  const [speedX, setSpeedX] = useState<number>(32);
  const [cameraMode, setCameraMode] = useState<Route3DCameraMode>('overview');
  const [quality, setQuality] = useState(defaultQuality);
  const [basemap, setBasemap] = useState<Route3DBasemap>('satellite');
  const [showLift, setShowLift] = useState(true);
  const [activeAnchor, setActiveAnchor] = useState('overview');
  const [groundStatus, setGroundStatus] = useState<Route3DGround>('loading');
  const [menu, setMenu] = useState<Route3DMenu>(null);
  const [telemetry, setTelemetry] = useState<Route3DTelemetry | null>(null);
  const [footPx, setFootPx] = useState(0);
  const initOptsRef = useRef({ speedX, quality, metres: 0 });
  playingRef.current = playing;
  /** Opens the point or launch at `at`, as a tap on the 2D map does. Route playback keeps its own point. */
  const pickAt = (at: GeoPoint, name?: string) => {
    if (snowglobeRoute.peek()) return;
    const glideNow = snowglobeGlide.peek();
    const c = commandsRef.current;
    if (glideNow?.moveLaunch) {
      glideNow.pick?.(null);
      glideNow.moveLaunch(name ? { ...at, name } : at);
    } else if (c?.pickPoint) c.pickPoint(at, name);
    else c?.openSite({ ...at, name: name ?? '' });
  };
  /** The day's hour in the URL, as the 2D map keeps it; playback writes it when it stops. */
  const keepFrame = (frameId: string, isPlaying: boolean) => {
    if (frameRef.current === frameId && isPlaying) return;
    frameRef.current = frameId;
    commandsRef.current?.selectFrameId(frameId, isPlaying ? 'none' : 'replace');
  };
  const lastDataSigRef = useRef('');

  // Keep V1's bottom #clock-foot live and unobstructed in Point/Glide mode
  useEffect(() => {
    const clockFoot = document.getElementById('clock-foot');
    const measure = () => {
      const h = clockFoot ? Math.round(clockFoot.getBoundingClientRect().height) : 0;
      setFootPx(isRoute ? 0 : h > 36 ? h : 0);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && clockFoot) ro.observe(clockFoot);
    snowglobeZoom.value = factor => ctrlRef.current?.zoomBy(factor);
    return () => {
      ro?.disconnect();
      snowglobeZoom.value = null;
    };
  }, [isRoute]);

  useLayoutEffect(() => {
    hostRef.current?.parentElement?.querySelector<HTMLElement>('.v1-r3d-close')?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const stage = hostRef.current?.parentElement;
    return stage ? coverMap(stage, !isRoute && footPx > 0) : undefined;
  }, [isRoute, footPx, point.open]);

  // Before paint, so an Escape right after opening closes the popover and keeps the view.
  useLayoutEffect(() => {
    if (!menu) return;
    const host = hostRef.current?.parentElement;
    const close = () => setMenu(null);
    setSnowglobeMenuCloser(() => {
      close();
      return true;
    });
    const stopDismiss = host ? dismissMenuOn(host, () => true, close) : undefined;
    return () => {
      setSnowglobeMenuCloser(null);
      stopDismiss?.();
    };
  }, [menu]);

  /** By value: a new forecast for the same route keeps its airspace. */
  const airspacePlaces = JSON.stringify(isRoute && route ? alongRoute(route.points) : [{ lat: centerAt.lat, lon: centerAt.lon }]);
  /** One point's flight levels do not fit a whole route. */
  const pointHere = !glide || (!!point.at && distanceM(point.at, glide.from) < 1);
  const result = useAirspace(airspacePlaces, isRoute || !pointHere ? undefined : point.levels, isOnline);
  const airspace = result ?? PENDING_AIRSPACE;

  const units: DisplayUnits = intent.units;
  const { reference } = intent;
  const tz = route?.timeZone ?? forecast.timeZone ?? 'UTC';
  const landmarks = useMemo(
    () => nearbyLaunchLandmarks(centerAt, services?.sites?.() ?? null, units, point.elevationM ?? 600),
    [centerAt, services, units, point.elevationM]
  );

  const builtPoint = useMemo(() => {
    if (isRoute) return null;
    const sameBuild = !point.seriesBuild || point.seriesBuild.manifest.buildId === forecast.build?.manifest.buildId;
    const series = forecast.expired ? null : glide?.series ?? (pointHere && sameBuild ? point.series : null) ?? null;
    const frame = forecast.build?.manifest.frames.find(f => f.id === forecast.selectedFrame);
    return buildV1Point3DData({
      at: centerAt,
      name: glide?.from.name || point.location || 'Launch',
      elevationM: pointHere ? point.elevationM ?? null : null,
      series,
      isLoading: forecast.resolving || (glide ? glide.series === undefined : point.busy),
      build: forecast.expired ? null : forecast.build,
      selectedFrameId: forecast.selectedFrame,
      validMs: frame ? Date.parse(frame.validTime) : pointHere && sameBuild ? point.validMs ?? null : null,
      timeZone: tz,
      units,
      reference,
      basemap,
      isOnline,
      imagery,
      liftOn: showLift,
      airspaceOn: intent.airspaceVisible || Boolean(point.airspace || point.airspaceNearby),
      glide,
      landmarks,
      airspace: airspace.zones
    });
  }, [isRoute, centerAt, glide, point, pointHere, forecast, tz, units, reference, basemap, isOnline, intent, showLift, landmarks, airspace, imagery]);

  hoursRef.current = builtPoint?.hours ?? [];
  initOptsRef.current.metres = builtPoint?.selectedMetres ?? 0;
  const data = useMemo(
    () =>
      isRoute && route
        ? (buildV1Route3DData(route, units, reference, basemap, isOnline, imagery, showLift, wing, airspace.zones, landmarks) ??
          routeWithoutForecast(route, units, reference, basemap, isOnline, imagery, airspace.zones, landmarks))
        : builtPoint?.data ?? null,
    [isRoute, route, units, reference, basemap, isOnline, showLift, wing, airspace, landmarks, builtPoint, imagery]
  );

  const pausePoint = (metres: number) => {
    playingRef.current = false;
    setPlaying(false);
    ctrlRef.current?.setState({ playing: false, metres });
  };
  const selectedPointMetres = builtPoint?.selectedMetres;
  useLayoutEffect(() => {
    if (selectedPointMetres === undefined) return;
    if (playing && frameRef.current === forecast.selectedFrame) return;
    // The exposed clock moved. A synchronous pause callback must not restore the previous frame.
    frameRef.current = forecast.selectedFrame;
    pausePoint(selectedPointMetres);
  }, [selectedPointMetres, forecast.selectedFrame, playing]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    void import('@av/route3d')
      .then(({ createRoute3DViewer }) => {
        if (!alive || !hostRef.current) return;
        const ctrl = createRoute3DViewer(hostRef.current, {
          onMetresChange(metres, timeMs) {
            if (snowglobeRoute.peek()) {
              snowglobeRoute.peek()?.scrub?.(metres, timeMs);
            } else if (playingRef.current && store.view.forecast.peek().selectedFrame === frameRef.current && hoursRef.current.length > 0) {
              const nearest = hoursRef.current.reduce(
                (best, h) => (Math.abs(h.metres - metres) < Math.abs(best.metres - metres) ? h : best),
                hoursRef.current[0]!
              );
              keepFrame(nearest.frameId, true);
            }
          },
          onTelemetry: setTelemetry,
          onPlayingChange(next) {
            if (!next && playingRef.current && frameRef.current && !snowglobeRoute.peek()) keepFrame(frameRef.current, false);
            playingRef.current = next;
            setPlaying(next);
          },
          onCameraChange: snap => setCameraMode(snap.mode),
          onAnchorClick: id => setActiveAnchor(id),
          onLandmarkClick: ({ kind, lat, lon, name }) => {
            if (kind === 'launch') pickAt({ lat, lon }, name);
          },
          onTerrainTap: (lat, lon) => pickAt({ lat, lon }),
          onError() {
            commandsRef.current?.hint('3D unavailable', 'warn');
            onCloseRef.current();
          },
          onDrawn: () => setDrawn(true),
          onGround: setGroundStatus
        });
        if (!ctrl.works3d) return;
        ctrlRef.current = ctrl;
        setReady(true);
        ctrl.setState({
          metres: initOptsRef.current.metres,
          playing: false,
          speedX: initOptsRef.current.speedX,
          cameraMode: 'overview',
          quality: initOptsRef.current.quality,
          reducedMotion: prefersReducedMotion(),
          padding: { top: 64, right: 16, bottom: 108, left: 16 }
        });
      })
      .catch(() => {
        if (!alive) return;
        commandsRef.current?.hint('3D unavailable', 'warn');
        onCloseRef.current();
      });

    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      setWidth(host.clientWidth);
      ctrlRef.current?.resize();
    });
    ro?.observe(host);
    return () => {
      alive = false;
      ro?.disconnect();
      ctrlRef.current?.dispose();
      ctrlRef.current = null;
    };
  }, [store]);

  const hasPlayback = !isRoute || data?.mode === 'route';

  // The camera centres its target above the console, which folds.
  useEffect(() => {
    const stage = hostRef.current, overlay = stage?.parentElement;
    const dock = overlay?.querySelector('.r3d-console');
    if (!stage || !dock || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() =>
      ctrlRef.current?.setState({ padding: { bottom: stage.getBoundingClientRect().bottom - dock.getBoundingClientRect().top } }));
    ro.observe(dock);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [ready, drawn, footPx, isRoute, hasPlayback]);

  const dataSig = useMemo(() => (data ? dataKey(data) : ''), [data]);
  useEffect(() => {
    if (ready && data && ctrlRef.current && dataSig !== lastDataSigRef.current) {
      lastDataSigRef.current = dataSig;
      ctrlRef.current.updateData(data);
    }
  }, [ready, data, dataSig]);

  const airGap = !result ? 'Loading airspace' : result.isComplete ? null : result.zones.length ? 'Partial airspace' : 'No airspace data';
  const lacks = sceneGaps(data, groundStatus, airGap);
  const model = forecast.expired ? null : (forecast.build?.manifest.model ?? null);
  const pickMode = (mode: Route3DCameraMode) => {
    setCameraMode(mode);
    if (mode === 'overview') setActiveAnchor('overview');
    if (mode === 'chase' && isRoute) {
      setActiveAnchor('');
      ctrlRef.current?.focusPilot();
    } else {
      ctrlRef.current?.setState({ cameraMode: mode });
    }
  };
  /** The console's taps (`data-act`), as v2's commands of the same names. */
  const onAct = (text: string) => {
    const at = text.indexOf(':');
    const [name, arg] = at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
    if (name === 'relief-play') {
      const next = !playing;
      setPlaying(next);
      if (isRoute && next && (cameraMode === 'overview' || cameraMode === 'free')) setCameraMode('chase');
      ctrlRef.current?.setState({ playing: next });
    } else if (name === 'relief-speed') {
      const next = nextSpeed(speedX);
      setSpeedX(next);
      ctrlRef.current?.setState({ speedX: next });
    } else if (name === 'relief-mode') {
      pickMode(arg as Route3DCameraMode);
      if (arg === 'stand' || arg === 'overview') setMenu(null);
    } else if (name === 'relief-anchor') {
      const a = data?.anchors.find(x => x.id === arg);
      if (!a) return;
      setActiveAnchor(a.id);
      setMenu(null);
      const hour = builtPoint?.hours.find(h => h.metres === a.metres);
      if (a.kind === 'overview') pickMode('overview');
      else if (hour) {
        pausePoint(hour.metres);
        keepFrame(hour.frameId, false);
      } else ctrlRef.current?.jumpTo({ metres: a.metres });
    } else if (name === 'relief-menu') {
      const next = (arg || null) as Route3DMenu;
      setMenu(m => (m === next ? null : next));
    } else if (name === 'relief-lift') setShowLift(v => !v);
    else if (name === 'relief-basemap') setBasemap(arg as Route3DBasemap);
    else if (name === 'relief-quality') {
      setQuality(arg as Route3DQuality);
      ctrlRef.current?.setState({ quality: arg as Route3DQuality });
    }
  };

  return (
    <section
      class="v1-r3d-overlay"
      aria-label={isRoute ? '3D route' : '3D view'}
      aria-busy={!drawn}
      style={{ '--v1-r3d-foot': `${footPx}px` }}
    >
      <div class="v1-r3d-canvas-host" ref={hostRef} />
      {!drawn && (
        <div class="v1-r3d-loading" role="progressbar" aria-label="Loading 3D view">
          <i />
        </div>
      )}

      <header class="v1-r3d-top">
        <button type="button" class="v1-r3d-close" aria-label="Close 3D view" onClick={onClose}>
          <Glyph id="close" width={13} height={13} />
          <span>Map</span>
        </button>
        {lacks && <span class="v1-r3d-lack">{lacks}</span>}
      </header>

      {ready && drawn && hasPlayback && (
        <V1FlightConsole
          isPoint={!isRoute}
          width={width}
          anchors={data?.anchors ?? []}
          activeAnchor={activeAnchor === 'overview' && cameraMode !== 'overview' ? '' : activeAnchor}
          metres={builtPoint?.selectedMetres ?? 0}
          telemetry={builtPoint && !builtPoint.hours.length ? null : telemetry}
          readout={v1Readout(units, tz, reference, data?.startMs)}
          playing={playing}
          speedX={speedX}
          cameraMode={cameraMode}
          quality={quality}
          liftOn={showLift}
          basemap={basemap}
          hasSatellite={Boolean(data?.theme.online && data.theme.imagery)}
          menu={menu}
          onAct={onAct}
        >
          <Credit3D data={data} at={centerAt} model={model} />
        </V1FlightConsole>
      )}
    </section>
  );
}
