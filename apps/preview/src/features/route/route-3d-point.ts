/** Maps V1 (`apps/preview`) Point, Launch & Glide state + nearby sites + airspace into `@av/route3d` `Route3DData`. */
import {
  formatAltitude,
  routeSampleValues,
  sampleFrameWindAtMsl,
  type DisplayUnits,
  type GeoPoint,
  type PinnedBuild,
  type PointFrame,
  type PointSeries,
  type RouteSampleValues,
  SURFACE_VISIBILITY_BANDS_M
} from '@av/client';
import { condition } from '@av/client/route/reading';
import { distanceM, EQUATOR_M_PER_DEGREE } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { displayedWindSpeed, KNOTS_PER_MPS, pilotCeiling, windBarbSpeedColor } from '@av/contracts/units';
import { WEATHER_DISPLAY } from '@av/contracts/weather';
import {
  DEFAULT_ROUTE3D_THEME,
  type Route3DAirspaceZone,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DData,
  type Route3DFormat,
  type Route3DLandmark,
  type Route3DSample,
  type Route3DVerdict
} from '@av/route3d/contract';
import type { SnowglobeGlideState } from '../../app/snowglobe-state';
import { SATELLITE_TILES, satelliteTileUrl } from '../map/basemap';
import type { SiteCatalog } from '../sites/site-catalog';
import { shortenSiteLabel } from '../sites/site-catalog';
import { CONDITION_COLOUR } from './route-colour';
import { clockText } from './route-profile';

const RAD = Math.PI / 180;

export function v1SatelliteUrl(): string | null {
  return SATELLITE_TILES ? satelliteTileUrl(SATELLITE_TILES, 'base') : null;
}

export function windVectorFrom(mps: number, fromDeg: number): readonly [number, number] {
  const rad = (fromDeg + 180) * RAD;
  return [Math.sin(rad) * mps, Math.cos(rad) * mps];
}

export function mapV1Condition(c: ReturnType<typeof condition>): Route3DVerdict {
  if (c === 'good') return 'ok';
  if (c === 'weak' || c === 'low' || c === 'advisory' || c === 'unstable') return 'care';
  if (c === 'hazard' || c === 'nolift') return 'no';
  return 'unknown';
}

interface PointHourEntry {
  readonly frameId: string;
  readonly metres: number;
  readonly timeMs: number;
  readonly label: string;
  readonly verdict: Route3DVerdict;
}

interface BuiltV1PointData {
  readonly data: Route3DData;
  readonly hours: readonly PointHourEntry[];
  readonly selectedMetres: number;
}

/** v1 wind text and Windgram barb colours, and heights above the sea. */
export function v1Format(units: DisplayUnits): Route3DFormat {
  return {
    key: JSON.stringify(units),
    wind: mps => String(displayedWindSpeed(mps, units) ?? ''),
    top: topM => formatAltitude(topM, units),
    windColour: mps => windBarbSpeedColor(mps * KNOTS_PER_MPS)
  };
}

/** Wind vector of a speed and direction, or null without both. */
export const windOf = (mps: number | null, fromDeg: number | null): readonly [number, number] | null =>
  mps !== null && fromDeg !== null ? windVectorFrom(mps, fromDeg) : null;

/** The ceiling and cloud base the route strip draws (`pilotCeiling`, support-gated cloud base). */
export function liftOf(v: RouteSampleValues | null): Pick<Route3DSample, 'topM' | 'lclM' | 'climbMps'> {
  return { topM: v ? (pilotCeiling(v.liftMslM, v.cloudBaseM)?.m ?? null) : null, lclM: v?.cloudBaseM ?? null, climbMps: v?.climbMps ?? null };
}

/** Fog where visibility falls in the map's lowest band without rain; v1 has no fog top, so it sits at the ground. */
const fogTopOf = (visibilityM: number | null, precipMmHr: number | null, groundM: number): number | null =>
  visibilityM !== null && visibilityM < SURFACE_VISIBILITY_BANDS_M.veryLow && !((precipMmHr ?? 0) > WEATHER_DISPLAY.rainMinMmH)
    ? groundM
    : null;

const fraction = (percent: number | null): number | null => (percent === null ? null : percent / 100);

function sampleFromPointFrame(
  at: GeoPoint,
  frame: PointFrame,
  build: PinnedBuild | null,
  groundM: number,
  metres: number
): Route3DSample {
  const v = routeSampleValues(frame, build);
  const read = (id: LayerId): number | null => (frame.layers[id]?.status === 'valid' ? frame.layers[id].value : null);
  const lift = liftOf(v);
  const wind = windOf(v.windMps, v.windFromDeg);
  const visibilityM = read('visibility');
  const hasProfile = frame.profile?.status === 'valid' && frame.profile.levels.length > 0;
  const validMs = Date.parse(frame.validTime);

  return {
    lat: at.lat,
    lon: at.lon,
    metres,
    timeMs: Number.isFinite(validMs) ? validMs : Date.now(),
    groundM,
    altM: Math.max(groundM + 80, v.liftMslM ?? lift.topM ?? groundM),
    windAtAlt: hasProfile
      ? (targetAltM: number) => {
          const w = sampleFrameWindAtMsl(frame, targetAltM, groundM);
          return w ? windOf(w.mps, w.fromDeg) : null;
        }
      : null,
    ...lift,
    windU: wind?.[0] ?? null,
    windV: wind?.[1] ?? null,
    waveW: 0,
    cloudLow: fraction(v.lowCloudPercent),
    cloudMid: fraction(read('cloud-cover-mid')),
    cloudHigh: fraction(read('cloud-cover-high')),
    cape: read('cape-jkg'),
    precipRate: v.precipMmHr,
    stormLevel: read('storm-level'),
    fogTopM: fogTopOf(visibilityM, v.precipMmHr, groundM),
    visibilityM,
    verdict: mapV1Condition(condition(v, groundM)),
    reason: v.hazard ?? v.weatherCap ?? null
  };
}

export function buildV1Point3DData(opts: {
  readonly at: GeoPoint;
  readonly name: string;
  readonly elevationM: number | null;
  readonly series: PointSeries | null;
  readonly build: PinnedBuild | null;
  readonly selectedFrameId: string | null;
  readonly validMs: number | null;
  readonly timeZone: string;
  readonly units: DisplayUnits;
  readonly basemap: Route3DBasemap;
  readonly isOnline: boolean;
  readonly cloudsOn: boolean;
  readonly rainOn: boolean;
  readonly windOn: boolean;
  readonly liftOn: boolean;
  readonly airspaceOn: boolean;
  readonly glide: SnowglobeGlideState | null;
  readonly landmarks: readonly Route3DLandmark[];
  readonly airspace: readonly Route3DAirspaceZone[];
}): BuiltV1PointData {
  const { at, name, series, build, selectedFrameId, timeZone, units, glide } = opts;
  const groundM = opts.elevationM ?? glide?.groundM ?? 650;

  const allFrames = series?.frames ?? [];
  const anchorMs = opts.validMs ?? (allFrames[0] ? Date.parse(allFrames[0].validTime) : Date.now());
  const selectedIdx = selectedFrameId ? allFrames.findIndex(f => f.id === selectedFrameId) : -1;
  const dayStart = Math.max(0, selectedIdx >= 0 ? selectedIdx - 5 : 0);
  const windowFrames = allFrames.slice(dayStart, Math.min(allFrames.length, dayStart + 14));

  const samples: Route3DSample[] = [];
  const hours: PointHourEntry[] = [];

  windowFrames.forEach((frame, idx) => {
    const m = idx * 100;
    const sample = sampleFromPointFrame(at, frame, build, groundM, m);
    samples.push(sample);
    hours.push({
      frameId: frame.id,
      metres: m,
      timeMs: sample.timeMs,
      label: clockText(sample.timeMs, timeZone, sample.timeMs),
      verdict: sample.verdict
    });
  });
  if (samples.length === 0) {
    samples.push({
      lat: at.lat,
      lon: at.lon,
      metres: 0,
      timeMs: anchorMs,
      groundM,
      altM: groundM,
      ...liftOf(null),
      windU: null,
      windV: null,
      waveW: 0,
      cloudLow: null,
      cloudMid: null,
      cloudHigh: null,
      cape: null,
      precipRate: null,
      stormLevel: null,
      fogTopM: null,
      visibilityM: null,
      verdict: 'unknown'
    });
  }

  const totalMetres = Math.max(100, (samples.length - 1) * 100);
  const matchedHour = selectedFrameId ? hours.find(h => h.frameId === selectedFrameId) : null;
  const selectedMetres = matchedHour?.metres ?? 0;

  const anchors: Route3DAnchor[] = [
    {
      id: 'overview',
      kind: 'overview',
      label: name || 'Launch',
      sub: formatAltitude(groundM, units),
      metres: selectedMetres,
      tone: matchedHour?.verdict ?? samples[0]!.verdict
    }
  ];

  const stride = hours.length > 7 ? 2 : 1;
  hours.forEach((h, idx) => {
    if (idx % stride !== 0 && h.frameId !== selectedFrameId) return;
    anchors.push({
      id: `hr-${h.frameId}`,
      kind: 'turnpoint',
      label: h.label,
      sub: '',
      metres: h.metres,
      tone: h.verdict
    });
  });

  const glidePath = glide?.path?.length
    ? glide.path.map(p => ({ lat: p.lat, lon: p.lon, altM: p.altitude, groundM: p.ground }))
    : undefined;

  const data: Route3DData = {
    mode: 'point',
    routeKey: `pt:${at.lat.toFixed(4)},${at.lon.toFixed(4)}:${glidePath?.length ?? 0}`,
    totalMetres,
    startMs: samples[0]!.timeMs,
    endMs: samples.at(-1)!.timeMs,
    format: v1Format(units),
    turnpoints: [
      {
        id: 'point-center',
        index: 0,
        name: name || 'Launch',
        lat: at.lat,
        lon: at.lon,
        metres: 0,
        timeMs: anchorMs,
        groundM,
        verdict: matchedHour?.verdict ?? samples[0]!.verdict,
        clockLabel: clockText(anchorMs, timeZone, anchorMs),
        distLabel: formatAltitude(groundM, units)
      }
    ],
    samples,
    ...(glidePath ? { glidePath } : {}),
    airspace: opts.airspace,
    landmarks: opts.landmarks,
    anchors,
    lacks: !opts.isOnline ? 'Offline' : windowFrames.length === 0 ? 'No forecast' : null,
    theme: {
      ...DEFAULT_ROUTE3D_THEME,
      verdict: {
        ok: CONDITION_COLOUR.good,
        care: CONDITION_COLOUR.weak,
        no: CONDITION_COLOUR.hazard,
        unknown: '#94a3b8'
      },
      online: opts.isOnline,
      basemap: opts.basemap,
      satelliteUrl: v1SatelliteUrl()
    },
    layers: {
      clouds: opts.cloudsOn,
      rain: opts.rainOn,
      wind: opts.windOn,
      lift: opts.liftOn,
      airspace: opts.airspaceOn,
      ribbon: true,
      labels: true
    }
  };

  return { data, hours, selectedMetres };
}

/** Loads nearby catalog & saved launches within 16 km of `at` as clickable 3D pins. */
export function nearbyLaunchLandmarks(
  at: GeoPoint,
  siteCatalog: SiteCatalog | null,
  units: DisplayUnits,
  fallbackElevM: number
): readonly Route3DLandmark[] {
  if (!siteCatalog) return [];
  const out: Array<{ dist: number; lm: Route3DLandmark }> = [];
  for (const s of siteCatalog.sites()) {
    const name = s.name?.trim();
    if (!name) continue;
    const dM = distanceM(at, s);
    if (dM < 250 || dM > 16_000) continue;
    const elev = s.altitude ?? fallbackElevM;
    out.push({
      dist: dM,
      lm: {
        id: `v1-site-${s.lat.toFixed(4)}-${s.lon.toFixed(4)}`,
        name: shortenSiteLabel(name),
        sub: formatAltitude(elev, units),
        kind: 'launch',
        lat: s.lat,
        lon: s.lon,
        elevM: elev,
        priority: 70
      }
    });
  }
  out.sort((a, b) => a.dist - b.dist);
  return out.slice(0, 14).map(x => x.lm);
}

/** Loads OpenAIP 3D airspace walls around `at` directly from V1's `airspace-query` module. */
export async function loadV1AirspaceZones(
  at: GeoPoint,
  centerElevM: number,
  levels: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[] | undefined,
  signal: AbortSignal
): Promise<readonly Route3DAirspaceZone[]> {
  const aq = await import('../airspace/airspace-query').catch(() => null);
  if (!aq || signal.aborted) return [];
  const mPerUnit = aq.metresPerTileUnit(at.lat);
  if (!(mPerUnit > 0)) return [];
  const rM = 16_000;
  const around = await aq.tilesAround(at.lat, at.lon, rM).catch(() => []);
  if (signal.aborted || !around.length) return [];

  const cosLat = Math.max(0.2, Math.cos(at.lat * RAD));
  const byId = new Map<string, { zone: Omit<Route3DAirspaceZone, 'rings'>; rings: Array<Array<readonly [number, number]>> }>();

  for (const { cx, cy, parts } of around) {
    if (!parts) continue;
    for (const part of parts) {
      const { props, rings } = part;
      const k = props.k;
      if (k === 'notice') continue;
      let entry = byId.get(props.id);
      if (!entry) {
        const { floor, ceiling } = aq.limits(props);
        const floorAgl = !aq.isSurface(floor) && floor.u !== 'UNL' && floor.u !== 'FL' && floor.d === 'GND';
        const resolveAlt = (lim: typeof floor, isCeil: boolean): number => {
          if (lim.u === 'UNL') return 4800;
          if (!isCeil && aq.isSurface(floor)) return 0;
          if (lim.u === 'FL') {
            return (levels?.length ? aq.flightLevelM(levels, lim.v) : null) ?? (isCeil ? aq.ceilingHighM(lim, 0) : aq.floorLowM(lim));
          }
          return aq.limitMetres(lim);
        };
        const floorM = resolveAlt(floor, false);
        const ceilingM = Math.max(floorM + 120, resolveAlt(ceiling, true));
        entry = {
          zone: {
            id: props.id,
            name: aq.tagText(props.s || props.n, props.c, floor, ceiling).trim() || props.n || props.c,
            kind: k,
            floorM,
            ceilingM: floorAgl ? centerElevM + ceilingM : ceilingM,
            floorAgl
          },
          rings: []
        };
        byId.set(props.id, entry);
      }
      for (const ring of rings) {
        if (ring.length < 3) continue;
        const pts: Array<readonly [number, number]> = [];
        for (const pt of ring) {
          const eM = (pt.x - cx) * mPerUnit;
          const nM = (cy - pt.y) * mPerUnit;
          const lon = at.lon + eM / (EQUATOR_M_PER_DEGREE * cosLat);
          const lat = at.lat + nM / EQUATOR_M_PER_DEGREE;
          pts.push([lon, lat] as const);
        }
        entry.rings.push(pts);
      }
    }
  }

  return [...byId.values()].map(e => ({ ...e.zone, rings: e.rings }));
}
