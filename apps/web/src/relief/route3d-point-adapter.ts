/** Maps Windmark v2 Launch, Glide (with full 3D draped reach shading & contours!) & Map views into `@av/route3d`. */
import { read, type Hour } from '@av/air';
import { vector } from '@av/air/math';
import { valueOf } from '@av/feed';
import { strokeOn } from '@av/map';
import { boxAround, GROUND_CELL, latLon, REASONS, type GlideMap, type Pos, type Relief, type Spot } from '@av/pilot';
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
import { HOUR_METRES } from '@av/route3d/contract';
import { assess, dayHours, dayOf, feed, format, hourAt, knownZones, msOf, S, wholeHour } from '@av/state';
import { glideNow, lowPlace } from '../glide/model.ts';
import { reachPaint } from '../glide/reach/index.ts';
import { linesOf, pictureOf } from '../glide/reach/picture.ts';
import { glideStart, radiusOf } from '../glide/start.ts';
import type { OpenView } from './open.ts';
import {
  buildLaunchLandmarks,
  buildPeakLandmarks,
  buildV2Theme,
  lacksCloud,
  liftOf,
  skyOf,
  toAirspaceZones,
  v2Format,
  windAtOf
} from './route3d-adapter.ts';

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
  /** The launch's assessment at the hour; null away from a launch. */
  readonly call: ReturnType<typeof assess> | null;
}

let cachedReachMap: GlideMap | null = null;
let cachedReachUnit = '';
let cachedReachOverlay: Route3DGroundOverlay | null = null;
/** Numbers each painted picture, so the terrain takes every new one. */
let reachPaints = 0;

/** Frees the 1024 px glide-reach canvas when glide closes or the 3D view closes. */
export function clearReachOverlayCache(): void {
  if (cachedReachOverlay) Object.assign(cachedReachOverlay.canvas, { width: 0, height: 0 });
  cachedReachMap = null;
  cachedReachUnit = '';
  cachedReachOverlay = null;
}

function scaleStroke(look: Stroke, cellPx: number): Stroke {
  return { ...look, width: look.width / cellPx, haloWidth: look.haloWidth / cellPx };
}

/** Paints V2's exact glide reach shading, outer shadow, perimeter edge & AGL height contours for 3D terrain draping. */
function buildGlideGroundOverlay(open: OpenView): Route3DGroundOverlay | null {
  if (open.kind !== 'glide') {
    clearReachOverlayCache();
    return null;
  }
  const painted = reachPaint();
  if (!painted) return null;
  const map = painted.key;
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
    key: `reach:${++reachPaints}`,
    bounds: [sw.lon, sw.lat, ne.lon, ne.lat],
    canvas
  };
  return cachedReachOverlay;
}

function sampleForHour({ lat, lon, groundM, t, metres, hr, call }: HourSampleInput): Route3DSample {
  const air = hr ? read(hr) : null;
  const lift = liftOf(air, hr);
  // The wind at launch, as its pane shows it, and elsewhere the wind at 10 m.
  const facts = call?.facts ?? null;
  const [windU, windV] = facts?.wind ? vector(facts.wind) : [hr?.u ?? null, hr?.v ?? null];
  return {
    lat,
    lon,
    metres,
    timeMs: msOf(t),
    groundM,
    altM: Math.max(groundM + 100, lift.topM ?? groundM),
    ...lift,
    windU,
    windV,
    gustMps: facts ? facts.gust : (hr?.gust ?? null),
    windAtAlt: windAtOf(hr),
    ...skyOf(hr, air),
    verdict: call?.call.verdict ?? 'unknown'
  };
}

/** The current hour's gap, as the retired 3D sky reported it. */
function lackAt(place: { readonly lat: number; readonly lon: number; readonly id?: string }): string | null {
  if (!feed().online) return REASONS.offline.name;
  const hr = hourAt(place, wholeHour(S.t));
  if (!hr) return REASONS.missing.name;
  return lacksCloud(read(hr)) ? REASONS['cloud-unchecked'].name : null;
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
  const totalMetres = Math.max(1, allHours.length - 1) * HOUR_METRES;
  const samples: Route3DSample[] = [];
  const hours: { readonly t: number; readonly metres: number }[] = [];
  let selectedMetres = 0;
  let bestDiff = Infinity;
  const nowHour = wholeHour(S.t);

  for (let i = 0; i < allHours.length; i++) {
    const t = day * 24 + allHours[i]!;
    const metres = i * HOUR_METRES;
    const hr = hourAt(place, t);
    samples.push(
      sampleForHour({ lat: place.lat, lon: place.lon, groundM, t, metres, hr, call: spot ? assess(spot, t) : null })
    );
    hours.push({ t, metres });
    const diff = Math.abs(t - nowHour);
    if (diff < bestDiff) {
      bestDiff = diff;
      selectedMetres = metres;
    }
  }
  return { samples, hours, totalMetres, selectedMetres };
}

export function buildV2Point3DData(
  open: OpenView,
  basemapOverride: Route3DBasemap | null,
  isDrawn = true
): V2Point3DBuilt {
  const center = resolveAnchorCenter(open);
  const ll = latLon(center.at);
  const radius = radiusOf(center.at);
  // A launch knows its own height, so its ground loads after the first frame, which needs the network more.
  const needsRelief = isDrawn || open.kind === 'glide' || !center.spot;
  const relief: Relief | null = needsRelief
    ? (valueOf(feed().relief(boxAround(center.at, radius), GROUND_CELL)) ?? null)
    : null;
  const groundM = relief?.at(...center.at) ?? center.elevM;
  const { zones } = knownZones(feed().airspace(boxAround(center.at, radius)));
  const place = center.spot ? { lat: ll.lat, lon: ll.lon, id: center.spot.id } : ll;
  const { samples, hours, totalMetres, selectedMetres } = buildDaySeries(place, center.spot, groundM);
  const fmt = format();
  const { glidePath, glideColor, cruxMark } = buildGlideMeta(open, relief, groundM);
  const groundOverlay = buildGlideGroundOverlay(open);
  const landmarks = [
    ...(cruxMark ? [cruxMark] : []),
    ...buildPeakLandmarks(center.at, 32_000, relief),
    ...buildLaunchLandmarks(center.at, 32_000, true)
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
      format: v2Format(),
      turnpoints: [
        {
          id: 'launch-0',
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
      lacks: lackAt(place),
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
