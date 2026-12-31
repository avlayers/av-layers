/** Unified V1 (`apps/preview`) 3D Explorer & Fly-Along for Routes, Points, Launches & Glides via `@av/route3d`. */
import { useComputed } from '@preact/signals';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DisplayUnits, GeoPoint } from '@av/client';
import { cumulativeM, etaAt } from '@av/client/route/model';
import { condition } from '@av/client/route/reading';
import { windSpeedUnitLabel } from '@av/contracts/units';
import { DEM_TILES } from '@av/packs/sources';
import {
  DEFAULT_ROUTE3D_THEME,
  ROUTE3D_SPEEDS,
  type Route3DAirspaceZone,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DCameraMode,
  type Route3DController,
  type Route3DData,
  type Route3DLandmark,
  type Route3DQuality,
  type Route3DSample,
  type Route3DTelemetry,
  type Route3DTurnpoint
} from '@av/route3d/contract';
import type { PreviewCommands } from '../../app/preview-commands';
import type { Services } from '../../app/services';
import { snowglobeGlide, snowglobeRoute, snowglobeZoom, type SnowglobeRouteState } from '../../app/snowglobe-state';
import { modelCreditHtml, SATELLITE_TILES, satelliteCreditsForView } from '../map/basemap';
import { prefersReducedMotion } from '../../platform/layout';
import { online } from '../../platform/network';
import type { PreviewStore } from '../../stores/app-store';
import type { SiteCatalog } from '../sites/site-catalog';
import { satelliteImagery } from '../map/basemap';
import { distanceText } from '../../ui/distance';
import { Glyph } from '../../ui/glyphs';
import { CONDITION_COLOUR } from './route-colour';
import { V1FlightConsole } from './route-3d-console';
import {
  buildV1Point3DData,
  loadV1AirspaceZones,
  mapV1Condition,
  nearbyLaunchLandmarks,
  windVectorFrom
} from './route-3d-point';
import { clockText } from './route-profile';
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
    const photo = data?.theme.basemap === 'satellite' && data.theme.online && SATELLITE_TILES;
    const box = [at.lon - CREDIT_SPAN, at.lat - CREDIT_SPAN, at.lon + CREDIT_SPAN, at.lat + CREDIT_SPAN] as const;
    return [modelCreditHtml(model), ...(photo ? satelliteCreditsForView(box, 12, 'base') : [])].filter(part => part !== undefined);
  }, [data?.theme.basemap, data?.theme.online, at, model]);
  return (
    <p class="v1-r3d-credit">
      {link('https://mapterhorn.com/attribution', '© Mapterhorn')}
      {html.map(part => <span key={part}> · {creditNodes(part)}</span>)}
      {data?.landmarks.length ? <> · {link('https://www.paragliding.earth/', 'ParaglidingEarth')} (CC BY-SA 3.0) · {link('https://www.openstreetmap.org/copyright', '© OpenStreetMap')}</> : null}
      {data?.layers.airspace && data.airspace.length > 0 ? <> · {link('https://www.openaip.net/', 'openAIP')} (CC BY-NC 4.0)</> : null}
    </p>
  );
}

function buildV1Route3DData(
  route: SnowglobeRouteState,
  basemap: Route3DBasemap,
  isOnline: boolean,
  showLift: boolean,
  airspace: readonly Route3DAirspaceZone[],
  landmarks: readonly Route3DLandmark[]
): Route3DData | null {
  if (route.points.length < 2) return null;
  const profile = route.profile ?? null;
  const cum = route.cumulative ?? cumulativeM(route.points);
  const totalMetres = Math.max(1, cum.at(-1) ?? 1);
  const startMs = route.startMs ?? Date.now();
  const tz = route.timeZone ?? 'UTC';
  const units: DisplayUnits = route.units ?? 'metric';
  const speedMps = Math.max(1, route.speedMps);

  const samples: Route3DSample[] = [];
  if (profile && profile.samples.length > 0) {
    for (let i = 0; i < profile.samples.length; i++) {
      const sp = profile.samples[i]!;
      const v = profile.values[i] ?? null;
      const gnd = Number.isFinite(profile.groundMid[i]) ? profile.groundMid[i]! : (profile.ground[i] ?? 500);
      const topM = v?.thermalTopM ?? v?.liftMslM ?? gnd + 650;
      const lclM = v?.cloudBaseM ?? v?.lclM ?? topM + 250;
      const altM = Math.max(gnd + 90, Math.min(lclM - 60, v?.liftMslM ?? topM));
      const spd = v?.windMps ?? 0;
      const [windU, windV] = windVectorFrom(spd, v?.windFromDeg);
      const lowFrac = v?.lowCloudPercent !== null && v?.lowCloudPercent !== undefined ? v.lowCloudPercent / 100 : (v?.lowCloud ? 0.75 : 0);
      const totFrac = v?.cloudCoverPercent !== null && v?.cloudCoverPercent !== undefined ? v.cloudCoverPercent / 100 : lowFrac;
      const cond = v ? condition(v, gnd) : 'none';

      samples.push({
        lat: sp.lat,
        lon: sp.lon,
        metres: sp.atM,
        timeMs: sp.etaMs,
        groundM: gnd,
        altM,
        topM,
        lclM,
        climbMps: v?.climbMps ?? v?.wStarMps ?? 0,
        windU,
        windV,
        surfaceWindU: windU,
        surfaceWindV: windV,
        gustMps: spd * 1.25,
        waveW: 0,
        cloudLow: lowFrac,
        cloudMid: Math.max(0, (totFrac - lowFrac) * 0.5),
        cloudHigh: Math.max(0, totFrac - lowFrac) * 0.5,
        cloudTotal: totFrac,
        cape: (v?.stormLevel ?? 0) >= 2 ? 1200 : v?.advisories.includes('unstable') ? 750 : 0,
        precipRate: v?.precipMmHr ?? 0,
        stormLevel: v?.stormLevel ?? 0,
        fogTopM: null,
        visibilityM: null,
        tempC: v?.surfaceTempC ?? null,
        dewpointC: v?.dewPointC ?? null,
        verdict: mapV1Condition(cond),
        reason: v?.hazard ?? v?.weatherCap ?? null
      });
    }
  } else {
    for (let i = 0; i < route.points.length; i++) {
      const p = route.points[i]!;
      const m = cum[i] ?? 0;
      const eta = startMs + (m / speedMps) * 1000;
      samples.push({
        lat: p.lat,
        lon: p.lon,
        metres: m,
        timeMs: eta,
        groundM: 600,
        altM: 1400,
        topM: 1800,
        lclM: 2100,
        climbMps: 1.5,
        windU: 0,
        windV: 0,
        surfaceWindU: 0,
        surfaceWindV: 0,
        gustMps: 0,
        waveW: 0,
        cloudLow: 0.25,
        cloudMid: 0,
        cloudHigh: 0,
        cloudTotal: 0.25,
        cape: 0,
        precipRate: 0,
        stormLevel: 0,
        fogTopM: null,
        visibilityM: null,
        tempC: null,
        dewpointC: null,
        verdict: 'unknown'
      });
    }
  }

  const turnpoints: Route3DTurnpoint[] = route.points.map((pt, idx) => {
    const m = cum[idx] ?? 0;
    const rawEta = profile ? etaAt(profile.samples, m) : null;
    const eta = rawEta ?? startMs + (m / speedMps) * 1000;
    const nearest = samples.reduce((best, s) => (Math.abs(s.metres - m) < Math.abs(best.metres - m) ? s : best), samples[0]!);
    return {
      id: `v1-tp-${idx}`,
      index: idx,
      name: pt.name || (idx === 0 ? 'Launch' : idx === route.points.length - 1 ? 'Goal' : `TP ${idx}`),
      lat: pt.lat,
      lon: pt.lon,
      metres: m,
      timeMs: eta,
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

  let hazards = 0;
  for (const s of samples) {
    if (hazards >= 3) break;
    if ((s.verdict === 'no' || s.verdict === 'care') && s.reason && s.metres > totalMetres * 0.08) {
      anchors.push({
        id: `v1-warn-${Math.round(s.metres)}`,
        kind: 'hazard',
        label: s.reason.replaceAll('-', ' '),
        sub: clockText(s.timeMs, tz, startMs),
        metres: s.metres,
        tone: s.verdict
      });
      hazards++;
    }
  }

  return {
    mode: 'route',
    routeKey: route.points.map(p => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(';'),
    totalMetres,
    startMs,
    endMs: samples.at(-1)?.timeMs ?? startMs + 3_600_000,
    airspeedMps: speedMps,
    windUnit: windSpeedUnitLabel(units),
    heightUnit: units === 'imperial' ? 'ft' : 'm',
    heightRef: 'msl',
    turnpoints,
    samples,
    airspace,
    landmarks,
    anchors,
    lacks: !isOnline ? 'Offline' : null,
    theme: {
      ...DEFAULT_ROUTE3D_THEME,
      verdict: {
        ok: CONDITION_COLOUR.good,
        care: CONDITION_COLOUR.weak,
        no: CONDITION_COLOUR.hazard,
        unknown: '#94a3b8'
      },
      online: isOnline,
      basemap,
      heightTiles: DEM_TILES[0]!,
      imagery: satelliteImagery('base')
    },
    layers: {
      clouds: true,
      rain: true,
      wind: true,
      lift: showLift,
      airspace: true,
      ribbon: true,
      labels: true
    }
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

  const isRoute = Boolean(route && route.points.length >= 2);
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
  const commandsRef = useRef(commands);
  const onCloseRef = useRef(onClose);
  commandsRef.current = commands;
  onCloseRef.current = onClose;

  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speedX, setSpeedX] = useState<number>(32);
  const [cameraMode, setCameraMode] = useState<Route3DCameraMode>('overview');
  const [quality, setQuality] = useState<Route3DQuality>(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 'low' : 'medium'
  );
  const [basemap, setBasemap] = useState<Route3DBasemap>('satellite');
  const [showLift, setShowLift] = useState(true);
  const [activeAnchor, setActiveAnchor] = useState('overview');
  const [telemetry, setTelemetry] = useState<Route3DTelemetry | null>(null);
  const [footPx, setFootPx] = useState(0);
  const [airspaceZones, setAirspaceZones] = useState<readonly Route3DAirspaceZone[]>([]);
  const initOptsRef = useRef({ speedX, quality, metres: 0 });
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
  const lastDataSigRef = useRef('');

  // Keep V1's bottom #clock-foot live and unobstructed in Point/Glide mode
  useLayoutEffect(() => {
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

  useEffect(() => {
    const ctrl = new AbortController();
    void loadV1AirspaceZones(centerAt, point.elevationM ?? glide?.groundM ?? 600, point.levels, ctrl.signal).then(zones => {
      if (!ctrl.signal.aborted) setAirspaceZones(zones);
    });
    return () => ctrl.abort();
  }, [centerAt, point.elevationM, point.levels, glide?.groundM]);

  const units: DisplayUnits = route?.units ?? intent.units;
  const tz = route?.timeZone ?? forecast.timeZone ?? 'UTC';
  const landmarks = useMemo(
    () => nearbyLaunchLandmarks(centerAt, services?.sites?.() ?? null, units, point.elevationM ?? 600),
    [centerAt, services, units, point.elevationM]
  );

  const builtPoint = useMemo(() => {
    if (isRoute) return null;
    return buildV1Point3DData({
      at: centerAt,
      name: glide?.from.name || point.location || 'Launch',
      elevationM: point.elevationM ?? null,
      series: point.series ?? null,
      build: forecast.expired ? null : forecast.build,
      selectedFrameId: forecast.selectedFrame,
      validMs: point.validMs ?? null,
      timeZone: tz,
      units,
      basemap,
      isOnline,
      cloudsOn: intent.cloudsVisible || true,
      rainOn: intent.rainVisible || true,
      windOn: intent.windVisible || true,
      liftOn: showLift,
      airspaceOn: intent.airspaceVisible || Boolean(point.airspace || point.airspaceNearby),
      glide,
      landmarks,
      airspace: airspaceZones
    });
  }, [isRoute, centerAt, glide, point, forecast, tz, units, basemap, isOnline, intent, showLift, landmarks, airspaceZones]);

  hoursRef.current = builtPoint?.hours ?? [];
  initOptsRef.current.metres = builtPoint?.selectedMetres ?? 0;
  const data = useMemo(
    () => (isRoute && route ? buildV1Route3DData(route, basemap, isOnline, showLift, airspaceZones, landmarks) : builtPoint?.data ?? null),
    [isRoute, route, basemap, isOnline, showLift, airspaceZones, landmarks, builtPoint]
  );

  const selectedPointMetres = builtPoint?.selectedMetres;
  useEffect(() => {
    if (!isRoute && selectedPointMetres !== undefined && ctrlRef.current && !playing) {
      ctrlRef.current.setState({ metres: selectedPointMetres });
    }
  }, [isRoute, selectedPointMetres, playing]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let alive = true;
    void import('@av/route3d')
      .then(({ createRoute3DViewer }) => {
        if (!alive || !hostRef.current) return;
        const ctrl = createRoute3DViewer(hostRef.current, {
          onMetresChange(metres) {
            if (snowglobeRoute.peek()) {
              snowglobeRoute.peek()?.scrub?.(metres);
            } else if (hoursRef.current.length > 0 && commandsRef.current) {
              const nearest = hoursRef.current.reduce(
                (best, h) => (Math.abs(h.metres - metres) < Math.abs(best.metres - metres) ? h : best),
                hoursRef.current[0]!
              );
              commandsRef.current.selectFrameId(nearest.frameId, 'none');
            }
          },
          onTelemetry: setTelemetry,
          onPlayingChange: setPlaying,
          onCameraChange: snap => setCameraMode(snap.mode),
          onAnchorClick: id => setActiveAnchor(id),
          onLandmarkClick: ({ kind, lat, lon, name }) => {
            if (kind === 'launch') pickAt({ lat, lon }, name);
          },
          onTerrainTap: (lat, lon) => pickAt({ lat, lon }),
          onError() {
            commandsRef.current?.hint('3D unavailable', 'warn');
            onCloseRef.current();
          }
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
        if (alive) onCloseRef.current();
      });

    const onResize = () => ctrlRef.current?.resize();
    window.addEventListener('resize', onResize);
    return () => {
      alive = false;
      window.removeEventListener('resize', onResize);
      ctrlRef.current?.dispose();
      ctrlRef.current = null;
    };
  }, []);

  const dataSig = data
    ? `${data.mode}|${data.routeKey}|${data.samples.length}|${data.airspace.length}|${data.landmarks.length}|${data.layers.lift ?? true}|${data.theme.basemap}|${data.theme.online}|${data.startMs}`
    : '';
  useEffect(() => {
    if (ready && data && ctrlRef.current && dataSig !== lastDataSigRef.current) {
      lastDataSigRef.current = dataSig;
      ctrlRef.current.updateData(data);
    }
  }, [ready, data, dataSig]);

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

  return (
    <section
      class="v1-r3d-overlay"
      aria-label={isRoute ? '3D Route View' : '3D Launch View'}
      style={{ '--v1-r3d-foot': `${footPx}px` }}
    >
      <div class="v1-r3d-canvas-host" ref={hostRef} />

      <header class="v1-r3d-top">
        <button type="button" class="v1-r3d-close" aria-label="Close 3D view" onClick={onClose}>
          <Glyph id="close" width={13} height={13} />
          <span>Map</span>
        </button>
        {data?.lacks && <span class="v1-r3d-lack">{data.lacks}</span>}
      </header>

      {ready && (
        <V1FlightConsole
          isPoint={!isRoute}
          units={units}
          timeZone={tz}
          data={data}
          telemetry={telemetry}
          activeAnchor={activeAnchor === 'overview' && cameraMode !== 'overview' ? '' : activeAnchor}
          playing={playing}
          speedX={speedX}
          cameraMode={cameraMode}
          quality={quality}
          liftOn={showLift}
          basemap={basemap}
          online={isOnline}
          onPlay={() => {
            const next = !playing;
            setPlaying(next);
            if (isRoute && next && (cameraMode === 'overview' || cameraMode === 'free')) setCameraMode('chase');
            ctrlRef.current?.setState({ playing: next });
          }}
          onSpeed={() => {
            const next = ROUTE3D_SPEEDS[(ROUTE3D_SPEEDS.indexOf(speedX as (typeof ROUTE3D_SPEEDS)[number]) + 1) % ROUTE3D_SPEEDS.length]!;
            setSpeedX(next);
            ctrlRef.current?.setState({ speedX: next });
          }}
          onMode={pickMode}
          onPickAnchor={a => {
            setActiveAnchor(a.id);
            if (a.kind === 'overview') pickMode('overview');
            else ctrlRef.current?.jumpTo({ metres: a.metres });
          }}
          onLift={() => setShowLift(v => !v)}
          onBasemap={setBasemap}
          onQuality={next => {
            setQuality(next);
            ctrlRef.current?.setState({ quality: next });
          }}
        >
          <Credit3D data={data} at={centerAt} model={model} />
        </V1FlightConsole>
      )}
    </section>
  );
}
