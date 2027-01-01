/** Maps V1 (`apps/preview`) Point, Launch & Glide state + nearby sites + airspace into `@av/route3d` `Route3DData`. */
import {
  formatAltitude,
  pointCardValues,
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
import type { AirspaceLimit } from '@av/contracts/airspace';
import type { LayerId } from '@av/contracts/layers';
import { displayedGustSpeed, displayedWindSpeed, KNOTS_PER_MPS, pilotCeiling, windBarbSpeedColor } from '@av/contracts/units';
import { WEATHER_DISPLAY } from '@av/contracts/weather';
import { isDark } from '@av/pilot';
import {
  DEFAULT_ROUTE3D_THEME,
  emptySample,
  HOUR_METRES,
  type Route3DAirspaceZone,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DData,
  type Route3DFormat,
  type Route3DGroundOverlay,
  type Route3DImagery,
  type Route3DLandmark,
  type Route3DSample,
  type Route3DVerdict
} from '@av/route3d/contract';
import type { SnowglobeGlideState } from '../../app/snowglobe-state';
import type { AltitudeReference } from '../../layers/lift';
import { HAZARD_WORD } from '../point/hazard-items';
import { DEM_TILES } from '@av/packs/sources';
import type { SiteCatalog } from '../sites/site-catalog';
import { shortenSiteLabel } from '../sites/site-catalog';
import { CONDITION_COLOUR } from './route-colour';
import { clockText } from './route-profile';

const RAD = Math.PI / 180;

export function windVectorFrom(mps: number, fromDeg: number | null | undefined): readonly [number, number] {
  const rad = ((fromDeg ?? 0) + 180) * RAD;
  return [Math.sin(rad) * mps, Math.cos(rad) * mps];
}

export function mapV1Condition(c: ReturnType<typeof condition>): Route3DVerdict {
  if (c === 'good') return 'ok';
  if (c === 'weak' || c === 'low' || c === 'advisory' || c === 'unstable') return 'care';
  if (c === 'hazard') return 'no';
  if (c === 'nolift') return 'nolift';
  return 'unknown';
}

const HALF_HOUR_MS = 1_800_000;
const dayKey = (ms: number, timeZone: string): string => new Date(ms).toLocaleDateString('en-CA', { timeZone });
/**
 * The frames of the day of `dayMs` with light at `at`: v2's day hours (`lightHours` in `@av/state`), an hour lit half an
 * hour after it starts or before it ends. The `selected` hour stays, dark or not.
 */
function daylightFrames(frames: readonly PointFrame[], selected: PointFrame, at: GeoPoint, timeZone: string): readonly PointFrame[] {
  const day = dayKey(Date.parse(selected.validTime), timeZone);
  return frames.filter(f => {
    if (f === selected) return true;
    const ms = Date.parse(f.validTime);
    return dayKey(ms, timeZone) === day && (!isDark(at, ms + HALF_HOUR_MS) || !isDark(at, ms - HALF_HOUR_MS));
  });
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

/** v1 wind text and Windgram barb colours, and lift tops over the ground or the sea as the lift layer reads. */
export function v1Format(units: DisplayUnits, reference: AltitudeReference): Route3DFormat {
  return {
    key: `${JSON.stringify(units)}|${reference}`,
    wind: mps => String(displayedWindSpeed(mps, units) ?? ''),
    gust: mps => String(displayedGustSpeed(mps, units) ?? ''),
    top: (topM, groundM) => (reference === 'agl' ? `+${formatAltitude(Math.max(0, topM - groundM), units)}` : formatAltitude(topM, units)),
    windColour: mps => windBarbSpeedColor(mps * KNOTS_PER_MPS)
  };
}

/** A 3D alert's label: the hazard's short word. */
export const hazardWord = (reason: string): string => (HAZARD_WORD as Readonly<Record<string, string>>)[reason] ?? 'Hazard';

/** The colour a token or CSS colour has on the page, for the 3D scene, which reads no CSS variables. */
function resolved(colour: string): string {
  const name = /^var\((--[\w-]+)\)$/.exec(colour)?.[1];
  if (!name || typeof document === 'undefined') return colour;
  const root = document.getElementById('app') ?? document.documentElement;
  return getComputedStyle(root).getPropertyValue(name).trim() || colour;
}

/** Verdict colours, height and satellite tiles of v1's 3D view. */
export function v1Theme(online: boolean, basemap: Route3DBasemap, imagery: Route3DImagery | null): Route3DData['theme'] {
  return {
    ...DEFAULT_ROUTE3D_THEME,
    verdict: {
      ok: resolved(CONDITION_COLOUR.good),
      care: resolved(CONDITION_COLOUR.weak),
      no: resolved(CONDITION_COLOUR.hazard),
      nolift: resolved(CONDITION_COLOUR.nolift),
      unknown: resolved('var(--av-border)')
    },
    online,
    basemap,
    heightTiles: DEM_TILES[0]!,
    imagery
  };
}

/** Wind vector of a speed and direction, or null without both. */
export const windOf = (mps: number | null, fromDeg: number | null): readonly [number, number] | null =>
  mps !== null && fromDeg !== null ? windVectorFrom(mps, fromDeg) : null;

/** Low cover from which the condensation level stands in for a cloud base the forecast lacks. */
const LOW_COVER_PERCENT = 20;

/** The ceiling and cloud base the route strip draws (`pilotCeiling`, support-gated cloud base). */
export function liftOf(v: RouteSampleValues | null): Pick<Route3DSample, 'topM' | 'lclM' | 'lowBaseM' | 'climbMps'> {
  const lclM = v?.cloudBaseM ?? null;
  return {
    topM: v ? (pilotCeiling(v.liftMslM, v.cloudBaseM)?.m ?? null) : null,
    lclM,
    lowBaseM: lclM ?? ((v?.lowCloudPercent ?? 0) >= LOW_COVER_PERCENT ? (v?.lclM ?? null) : null),
    climbMps: v?.climbMps ?? null
  };
}

/** Fog where visibility falls in the map's lowest band without rain; v1 has no fog top, so it sits at the ground. */
const fogTopOf = (visibilityM: number | null, precipMmHr: number | null, groundM: number): number | null =>
  visibilityM !== null && visibilityM < SURFACE_VISIBILITY_BANDS_M.veryLow && !((precipMmHr ?? 0) > WEATHER_DISPLAY.rainMinMmH)
    ? groundM
    : null;

/** Notice where the forecast lacks cloud cover. */
export const NO_CLOUD = 'No cloud data';

export const fraction = (percent: number | null): number | null => (percent === null ? null : percent / 100);

function sampleFromPointFrame(
  at: GeoPoint,
  frame: PointFrame,
  build: PinnedBuild | null,
  elevationM: number | null,
  reference: AltitudeReference,
  metres: number
): Route3DSample {
  const v = routeSampleValues(frame, build);
  const groundM = elevationM ?? 0;
  const read = (id: LayerId): number | null => (frame.layers[id]?.status === 'valid' ? frame.layers[id].value : null);
  const lift = liftOf(v);
  // The card's 10 m wind and gust.
  const card = pointCardValues(frame, build ?? undefined);
  const wind = windOf(card.windMps, card.windFromDeg);
  const visibilityM = read('visibility');
  const profile = frame.profile?.status === 'valid' && frame.profile.levels.length > 0 ? frame.profile : null;
  const validMs = Date.parse(frame.validTime);

  return {
    lat: at.lat,
    lon: at.lon,
    metres,
    timeMs: Number.isFinite(validMs) ? validMs : Date.now(),
    groundM,
    altM: Math.max(groundM + 80, v.liftMslM ?? lift.topM ?? groundM),
    windProfile: profile ? [profile.modelTerrainM, ...profile.levels.flatMap(l => [l.heightM, l.uWindMps, l.vWindMps])] : [],
    windAtAlt: profile
      ? (targetAltM: number) => {
          const w = sampleFrameWindAtMsl(frame, targetAltM, elevationM);
          return w ? windOf(w.mps, w.fromDeg) : null;
        }
      : null,
    ...lift,
    topM: elevationM === null && reference === 'agl' ? null : lift.topM,
    windU: wind?.[0] ?? null,
    windV: wind?.[1] ?? null,
    gustMps: card.gustMps,
    waveW: 0,
    cloudLow: fraction(v.lowCloudPercent),
    cloudMid: fraction(read('cloud-cover-mid')),
    cloudHigh: fraction(read('cloud-cover-high')),
    cape: read('cape-jkg'),
    precipRate: v.precipMmHr,
    stormLevel: read('storm-level'),
    fogTopM: fogTopOf(visibilityM, v.precipMmHr, groundM),
    visibilityM,
    verdict: mapV1Condition(condition(v, elevationM ?? Number.NaN)),
    reason: v.hazard ?? v.weatherCap ?? null
  };
}

let reachPaints = 0;
const reachOverlays = new WeakMap<ImageData, Route3DGroundOverlay>();
/** The glide reach of the 2D map, draped over the terrain. */
function reachOverlay({ image, corners }: NonNullable<SnowglobeGlideState['reach']>): Route3DGroundOverlay {
  let overlay = reachOverlays.get(image);
  if (!overlay) {
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    canvas.getContext('2d')?.putImageData(image, 0, 0);
    const [[west, north], , [east, south]] = corners;
    overlay = { key: `reach:${++reachPaints}`, bounds: [west, south, east, north], canvas };
    reachOverlays.set(image, overlay);
  }
  return overlay;
}

export function buildV1Point3DData(opts: {
  readonly at: GeoPoint;
  readonly name: string;
  readonly elevationM: number | null;
  readonly series: PointSeries | null;
  readonly isLoading?: boolean;
  readonly build: PinnedBuild | null;
  readonly selectedFrameId: string | null;
  readonly validMs: number | null;
  readonly timeZone: string;
  readonly units: DisplayUnits;
  readonly reference: AltitudeReference;
  readonly basemap: Route3DBasemap;
  readonly isOnline: boolean;
  readonly imagery: Route3DImagery | null;
  readonly liftOn: boolean;
  readonly airspaceOn: boolean;
  readonly glide: SnowglobeGlideState | null;
  readonly landmarks: readonly Route3DLandmark[];
  readonly airspace: readonly Route3DAirspaceZone[];
}): BuiltV1PointData {
  const { at, name, series, build, selectedFrameId, timeZone, units, glide } = opts;
  const elevationM = glide?.groundM ?? opts.elevationM;
  const groundM = elevationM ?? 0; // Mesh placement only.
  const height = elevationM === null ? '' : formatAltitude(elevationM, units);

  const allFrames = series?.frames ?? [];
  // A partial series can contain yesterday's first hour before the requested one arrives.
  const selected = allFrames.find(f =>
    (selectedFrameId === null || f.id === selectedFrameId) &&
    (opts.validMs === null || Date.parse(f.validTime) === opts.validMs)
  );
  const anchorMs = opts.validMs ?? (selected ? Date.parse(selected.validTime) : Date.now());
  const windowFrames = selected ? daylightFrames(allFrames, selected, at, timeZone) : [];

  const samples: Route3DSample[] = [];
  const hours: PointHourEntry[] = [];

  windowFrames.forEach((frame, idx) => {
    const m = idx * HOUR_METRES;
    const sample = sampleFromPointFrame(at, frame, build, elevationM, opts.reference, m);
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
    samples.push(emptySample(at.lat, at.lon, groundM, anchorMs));
  }

  const totalMetres = Math.max(1, samples.length - 1) * HOUR_METRES;
  const matchedHour = hours.find(h => h.frameId === selected?.id);
  const selectedMetres = matchedHour?.metres ?? 0;

  const anchors: Route3DAnchor[] = [
    {
      id: 'overview',
      kind: 'overview',
      label: name || 'Launch',
      sub: height,
      metres: selectedMetres,
      tone: matchedHour?.verdict ?? samples[0]!.verdict
    }
  ];

  const stride = Math.max(1, Math.ceil(hours.length / 6));
  hours.forEach((h, idx) => {
    if (idx % stride !== 0) return;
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
    format: v1Format(units, opts.reference),
    turnpoints: [
      {
        id: 'point-center',
        name: name || 'Launch',
        lat: at.lat,
        lon: at.lon,
        metres: 0,
        timeMs: anchorMs,
        groundM,
        verdict: matchedHour?.verdict ?? samples[0]!.verdict,
        clockLabel: clockText(anchorMs, timeZone, anchorMs),
        distLabel: height
      }
    ],
    samples,
    ...(glidePath ? { glidePath } : {}),
    groundOverlay: glide?.reach ? reachOverlay(glide.reach) : null,
    airspace: opts.airspace,
    landmarks: opts.landmarks,
    anchors,
    lacks: !opts.isOnline ? 'Offline' : windowFrames.length === 0 ? (opts.isLoading ? 'Loading forecast' : 'No forecast') : (samples[selectedMetres / HOUR_METRES] ?? samples[0]!).cloudLow === null ? NO_CLOUD : null,
    theme: v1Theme(opts.isOnline, opts.basemap, opts.imagery),
    layers: {
      clouds: true,
      rain: true,
      wind: true,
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
        sub: s.altitude == null ? '' : formatAltitude(s.altitude, units),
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

/** Airspace drawn around each place, m. */
const AIRSPACE_AROUND_M = 25_000;

/** Airspace walls around the places `along` a route, or around one. `isComplete` is false when a tile failed. */
export async function loadV1AirspaceZones(
  along: readonly GeoPoint[],
  levels: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[] | undefined,
  signal: AbortSignal
): Promise<{ readonly zones: readonly Route3DAirspaceZone[]; readonly isComplete: boolean }> {
  const aq = await import('../airspace/airspace-query').catch(() => null);
  if (!aq || signal.aborted) return { zones: [], isComplete: false };
  const heightOf = (lim: AirspaceLimit, isCeiling: boolean): number => {
    if (lim.u === 'UNL') return Infinity;
    if (lim.u !== 'FL') return aq.limitMetres(lim);
    return (levels?.length ? aq.flightLevelM(levels, lim.v) : null) ?? (isCeiling ? aq.ceilingHighM(lim, 0) : aq.floorLowM(lim));
  };
  const isAgl = (lim: AirspaceLimit): boolean => lim.u !== 'UNL' && lim.u !== 'FL' && lim.d === 'GND';
  const byId = new Map<string, { zone: Omit<Route3DAirspaceZone, 'rings'>; rings: Array<Array<readonly [number, number]>> }>();
  const seen = new Set<unknown>();
  let isComplete = true;

  for (const at of along) {
    const mPerUnit = aq.metresPerTileUnit(at.lat);
    if (!(mPerUnit > 0)) continue;
    const around = await aq.tilesAround(at.lat, at.lon, AIRSPACE_AROUND_M);
    if (signal.aborted) return { zones: [], isComplete: false };
    const reach = AIRSPACE_AROUND_M / mPerUnit;
    const mPerDegLon = EQUATOR_M_PER_DEGREE * Math.max(0.2, Math.cos(at.lat * RAD));
    for (const { cx, cy, parts } of around) {
      if (!parts) isComplete = false;
      for (const part of parts ?? []) {
        const { props, rings, box } = part;
        if (props.k === 'notice' || seen.has(part)) continue;
        if (cx + reach < box[0] || cx - reach > box[2] || cy + reach < box[1] || cy - reach > box[3]) continue;
        seen.add(part);
        let entry = byId.get(props.id);
        if (!entry) {
          const { floor, ceiling } = aq.limits(props);
          const isSurface = aq.isSurface(floor);
          entry = {
            zone: {
              id: props.id,
              name: aq.tagText(props.s || props.n, props.c, floor, ceiling).trim() || props.n || props.c,
              kind: props.k,
              floorM: isSurface ? 0 : heightOf(floor, false),
              ceilingM: heightOf(ceiling, true),
              floorAgl: !isSurface && isAgl(floor),
              ceilingAgl: isAgl(ceiling)
            },
            rings: []
          };
          byId.set(props.id, entry);
        }
        for (const ring of rings) {
          if (ring.length < 3) continue;
          entry.rings.push(
            ring.map(pt => [at.lon + ((pt.x - cx) * mPerUnit) / mPerDegLon, at.lat + ((cy - pt.y) * mPerUnit) / EQUATOR_M_PER_DEGREE] as const)
          );
        }
      }
    }
  }
  return { zones: [...byId.values()].map(e => ({ ...e.zone, rings: e.rings })), isComplete };
}
