/** Maps Windmark v2 Launch, Glide (with full 3D draped reach shading & contours!) & Map views into `@av/route3d`. */
import { read, windAt, type Air, type Hour } from '@av/air';
import { SURFACE_M, valueOf } from '@av/feed';
import { strokeOn } from '@av/map';
import {
  boxAround,
  GROUND_CELL,
  latLon,
  REASONS,
  type GlideMap,
  type Pos,
  type Relief,
  type Spot,
  type Verdict
} from '@av/pilot';
import { drawn, type Stroke } from '@av/tokens';
import type {
  Route3DAnchor,
  Route3DBasemap,
  Route3DData,
  Route3DGlideSample,
  Route3DGroundOverlay,
  Route3DLandmark,
  Route3DSample
} from '@av/route3d/contract';
import { knownZones } from '../core/airspace.ts';
import { assess } from '../core/assessment.ts';
import { msOf } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { hourAt } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayHours, dayOf, wholeHour } from '../core/time.ts';
import { glideNow, lowPlace } from '../glide/model.ts';
import { linesOf, pictureOf } from '../glide/reach/picture.ts';
import { reachNow } from '../glide/search.ts';
import { AROUND, glideStart } from '../glide/start.ts';
import type { OpenView } from './open.ts';
import { buildLaunchLandmarks, buildPeakLandmarks, buildV2Theme, toAirspaceZones } from './route3d-adapter.ts';

interface V2Point3DBuilt {
  readonly data: Route3DData;
  readonly hours: readonly { readonly t: number; readonly metres: number }[];
  readonly selectedMetres: number;
}

interface HourSampleInput {
  readonly lat: number;
  readonly lon: number;
  readonly groundM: number;
  readonly t: number;
  readonly metres: number;
  readonly hr: Hour | null | undefined;
  readonly verdict: Verdict;
}

let cachedReachMap: GlideMap | null = null;
let cachedReachUnit = '';
let cachedReachOverlay: Route3DGroundOverlay | null = null;

function scaleStroke(look: Stroke, cellPx: number): Stroke {
  return { ...look, width: look.width / cellPx, haloWidth: look.haloWidth / cellPx };
}

/** Paints V2's exact glide reach shading, outer shadow, perimeter edge & AGL height contours for 3D terrain draping. */
function buildGlideGroundOverlay(open: OpenView): Route3DGroundOverlay | null {
  if (open.kind !== 'glide') return null;
  const map = reachNow();
  if (!map) return null;
  const unit = S.units.height;
  if (cachedReachMap === map && cachedReachUnit === unit && cachedReachOverlay) return cachedReachOverlay;

  const size = 1024;
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pen = canvas.getContext('2d')!;
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(pictureOf(map, false), 0, 0, size, size);

  const n = map.reach.ground.n;
  const cellPx = size / n;
  const { edge, heights } = linesOf(map);
  pen.save();
  pen.translate(cellPx * 0.5, cellPx * 0.5);
  pen.scale(cellPx, cellPx);
  pen.lineCap = 'round';
  strokeOn(pen, scaleStroke(drawn.glide.edge, cellPx), edge);
  const hStroke = scaleStroke(drawn.reach.line, cellPx);
  for (const { path } of heights) strokeOn(pen, hStroke, path);
  pen.restore();

  const half = (map.side + 0.5) * map.cell;
  const sw = latLon([map.at[0] - half, map.at[1] + half]);
  const ne = latLon([map.at[0] + half, map.at[1] - half]);
  cachedReachMap = map;
  cachedReachUnit = unit;
  cachedReachOverlay = {
    key: `reach:${map.at[0].toFixed(2)},${map.at[1].toFixed(2)}:${n}:${unit}:${Math.round(map.reach.ground.cell)}:${S.t.toFixed(1)}:${S.glide.startHeight}`,
    bounds: [sw.lon, sw.lat, ne.lon, ne.lat],
    canvas
  };
  return cachedReachOverlay;
}

function pointClouds(hr: Hour | null | undefined, air: Air | null) {
  const cloudLow = hr?.cover.low ?? 0;
  const cloudMid = hr?.cover.mid ?? 0;
  const cloudHigh = hr?.cover.high ?? air?.highCloud ?? 0;
  const cloudTotal = hr?.cover.all ?? Math.max(cloudLow, cloudMid, cloudHigh);
  return { cloudLow, cloudMid, cloudHigh, cloudTotal };
}

function pointWindMetrics(hr: Hour | null | undefined, groundM: number) {
  const windU = hr?.u ?? 0;
  const windV = hr?.v ?? 0;
  const sfc = hr ? windAt(hr, groundM + SURFACE_M) : null;
  const windAtAlt = hr
    ? (altM: number): readonly [number, number] => {
        const w = windAt(hr, altM);
        return w ? [w.u, w.v] : [windU, windV];
      }
    : null;
  return {
    windU,
    windV,
    surfaceWindU: sfc?.u ?? windU,
    surfaceWindV: sfc?.v ?? windV,
    windAtAlt,
    gustMps: hr?.gust ?? Math.hypot(windU, windV)
  };
}

function pointAirMetrics(hr: Hour | null | undefined, air: Air | null, groundM: number) {
  const topM = air?.lift?.top ?? hr?.lift.top ?? groundM + 600;
  const lclM = air?.thermalCloud?.lo ?? hr?.lift.base ?? topM + 260;
  return {
    altM: Math.max(groundM + 100, topM),
    topM,
    lclM,
    climbMps: air?.lift?.climb ?? hr?.lift.climb ?? 0,
    ...pointWindMetrics(hr, groundM)
  };
}

function pointHazardMetrics(hr: Hour | null | undefined, air: Air | null) {
  return {
    waveW: air?.wave?.reduce((best, b) => Math.max(best, b.value), 0) ?? 0,
    cape: hr?.cape ?? 0,
    precipRate: hr?.rain ?? 0,
    stormLevel: hr?.storm ?? 0,
    fogTopM: air?.fog ?? null,
    visibilityM: hr?.sight ?? null,
    tempC: hr?.temp ?? null,
    dewpointC: hr?.dew ?? null
  };
}

function sampleForHour({ lat, lon, groundM, t, metres, hr, verdict }: HourSampleInput): Route3DSample {
  const air = hr ? read(hr) : null;
  return {
    lat,
    lon,
    metres,
    timeMs: msOf(t),
    groundM,
    ...pointAirMetrics(hr, air, groundM),
    ...pointClouds(hr, air),
    ...pointHazardMetrics(hr, air),
    verdict
  };
}

function resolveAnchorCenter(open: OpenView): {
  readonly at: Pos;
  readonly name: string;
  readonly elevM: number;
  readonly spot: Spot | null;
} {
  if (open.kind === 'glide') {
    const start = glideStart();
    if (start) {
      return { at: start.at, name: start.spot?.name || 'Glide start', elevM: start.ground, spot: start.spot };
    }
    if (open.points.length > 0) {
      return { at: open.points[0]!, name: open.spot?.name || 'Glide', elevM: open.spot?.alt ?? 600, spot: open.spot };
    }
  }
  if (open.spot) {
    return { at: open.spot.at, name: open.spot.name || 'Launch', elevM: open.spot.alt, spot: open.spot };
  }
  const mapAt: Pos = S.looksAt ?? [S.map.x, S.map.y];
  return { at: mapAt, name: 'Map view', elevM: 600, spot: null };
}

function buildDayAnchors(
  samples: readonly Route3DSample[],
  hours: readonly { readonly t: number; readonly metres: number }[],
  label: string
): readonly Route3DAnchor[] {
  const fmt = format();
  const anchors: Route3DAnchor[] = [
    { id: 'overview', kind: 'overview', label, sub: '', metres: hours[0]?.metres ?? 0, tone: 'ok' }
  ];
  const stride = Math.max(1, Math.ceil(hours.length / 6));
  for (let i = 0; i < hours.length; i += stride) {
    const h = hours[i]!;
    const s = samples[i]!;
    anchors.push({
      id: `hr-${h.t}`,
      kind: 'turnpoint',
      label: fmt.clock(h.t),
      sub: '',
      metres: h.metres,
      tone: s.verdict
    });
  }
  return anchors;
}

function buildGlideMeta(
  open: OpenView,
  relief: Relief | null,
  groundM: number
): {
  readonly glidePath?: readonly Route3DGlideSample[];
  readonly glideColor?: string;
  readonly cruxMark: Route3DLandmark | null;
} {
  if (open.kind !== 'glide') return { cruxMark: null };
  const glidePath =
    open.path.length >= 2
      ? open.path.map(pt => {
          const ll = latLon(pt.at);
          return { lat: ll.lat, lon: ll.lon, altM: pt.z, groundM: pt.ground };
        })
      : undefined;
  const line = glideNow()?.line ?? null;
  const glideColor = line && !line.ok ? drawn.glide.short : drawn.glide.way.color;
  const low = line ? lowPlace(line) : null;
  const fmt = format();
  const cruxMark: Route3DLandmark | null = low
    ? {
        id: 'glide-low',
        name: 'Lowest clearance',
        sub: `+${fmt.height(Math.max(0, low.height))} ${fmt.units.height} AGL`,
        kind: 'peak',
        lat: latLon(low.at).lat,
        lon: latLon(low.at).lon,
        elevM: (relief?.at(...low.at) ?? groundM) + Math.max(0, low.height),
        priority: 92
      }
    : null;
  return { glidePath, glideColor, cruxMark };
}

function buildDaySeries(
  place: { readonly lat: number; readonly lon: number; readonly id?: string },
  spot: Spot | null,
  groundM: number
) {
  const day = dayOf(S.t);
  const allHours = dayHours();
  const totalMetres = Math.max(1000, (allHours.length - 1) * 1000);
  const samples: Route3DSample[] = [];
  const hours: { readonly t: number; readonly metres: number }[] = [];
  let selectedMetres = 0;
  let bestDiff = Infinity;
  const nowHour = wholeHour(S.t);

  for (let i = 0; i < allHours.length; i++) {
    const t = day * 24 + allHours[i]!;
    const metres = i * 1000;
    const hr = hourAt(place, t);
    const verdict: Verdict = spot ? assess(spot, t).call.verdict : 'unknown';
    samples.push(sampleForHour({ lat: place.lat, lon: place.lon, groundM, t, metres, hr, verdict }));
    hours.push({ t, metres });
    const diff = Math.abs(t - nowHour);
    if (diff < bestDiff) {
      bestDiff = diff;
      selectedMetres = metres;
    }
  }
  return { samples, hours, totalMetres, selectedMetres };
}

export function buildV2Point3DData(open: OpenView, basemapOverride: Route3DBasemap | null): V2Point3DBuilt {
  const center = resolveAnchorCenter(open);
  const ll = latLon(center.at);
  const relief: Relief | null = valueOf(feed().relief(boxAround(center.at, AROUND), GROUND_CELL)) ?? null;
  const groundM = relief?.at(...center.at) ?? center.elevM;
  const { zones } = knownZones(feed().airspace(boxAround(center.at, AROUND)));
  const place = center.spot ? { lat: ll.lat, lon: ll.lon, id: center.spot.id } : ll;
  const { samples, hours, totalMetres, selectedMetres } = buildDaySeries(place, center.spot, groundM);
  const fmt = format();
  const { glidePath, glideColor, cruxMark } = buildGlideMeta(open, relief, groundM);
  const groundOverlay = buildGlideGroundOverlay(open);
  const landmarks = [
    ...(cruxMark ? [cruxMark] : []),
    ...buildPeakLandmarks(center.at, 32_000, relief),
    ...buildLaunchLandmarks(center.at, 32_000)
  ].filter(lm => lm.id !== `launch-${center.spot?.id ?? ''}`);
  const day = dayOf(S.t);

  return {
    hours,
    selectedMetres,
    data: {
      mode: 'point',
      routeKey: `${open.kind}:${center.at[0].toFixed(2)},${center.at[1].toFixed(2)}:d${day}:g${glidePath?.length ?? 0}`,
      totalMetres,
      startMs: samples[0]?.timeMs ?? msOf(S.t),
      endMs: samples.at(-1)?.timeMs ?? msOf(S.t) + 3_600_000,
      windUnit: fmt.units.wind,
      heightUnit: fmt.units.height === 'ft' ? 'ft' : 'm',
      heightRef: S.above ? 'agl' : 'msl',
      turnpoints: [
        {
          id: 'launch-0',
          index: 0,
          name: center.name,
          lat: ll.lat,
          lon: ll.lon,
          metres: 0,
          timeMs: msOf(S.t),
          groundM,
          verdict: samples[0]?.verdict ?? 'unknown',
          clockLabel: fmt.clock(S.t),
          distLabel: `${fmt.height(groundM)} ${fmt.units.height}`
        }
      ],
      samples,
      glidePath,
      glideColor,
      groundOverlay,
      airspace: toAirspaceZones(zones),
      landmarks,
      anchors: buildDayAnchors(samples, hours, open.kind === 'glide' ? 'Glide' : 'Orbit'),
      lacks: !feed().online ? REASONS.offline.name : null,
      theme: buildV2Theme(basemapOverride, relief),
      layers: {
        clouds: true,
        rain: true,
        wind: S.map.wind,
        airspace: S.map.airspace,
        ribbon: true,
        labels: true
      }
    }
  };
}
