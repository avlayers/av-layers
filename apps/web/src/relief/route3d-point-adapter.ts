/** Maps Windmark v2 Launch, Glide (its reach draped on the ground in v1's colours) & Map views into `@av/route3d`. */
import { read, type Hour } from '@av/air';
import { vector } from '@av/air/math';
import { valueOf } from '@av/feed';
import {
  boxAround,
  GROUND_CELL,
  isOnlyNamed,
  latLon,
  REASONS,
  type GlideMap,
  type Pos,
  type Relief,
  type Spot
} from '@av/pilot';
import { drawn } from '@av/tokens';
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
  readonly elevationM: number | null;
  readonly t: number;
  readonly metres: number;
  readonly hr: Hour | null | undefined;
  /** The launch's assessment at the hour; null away from a launch. */
  readonly call: ReturnType<typeof assess> | null;
}

let cachedReachMap: GlideMap | null = null;
let cachedReachOverlay: Route3DGroundOverlay | null = null;
/** Numbers each painted picture, so the terrain takes every new one. */
let reachPaints = 0;

/** Frees the 1024 px glide-reach canvas when glide closes or the 3D view closes. */
export function clearReachOverlayCache(): void {
  if (cachedReachOverlay) Object.assign(cachedReachOverlay.canvas, { width: 0, height: 0 });
  cachedReachMap = null;
  cachedReachOverlay = null;
}

/** Paints the glide reach in v1's colours, with its shadow and a thin edge, for 3D terrain draping. */
function buildGlideGroundOverlay(open: OpenView): Route3DGroundOverlay | null {
  if (open.kind !== 'glide') {
    clearReachOverlayCache();
    return null;
  }
  const painted = reachPaint();
  if (!painted) return null;
  const map = painted.key;
  if (cachedReachMap === map && cachedReachOverlay) return cachedReachOverlay;

  const size = 1024;
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const pen = canvas.getContext('2d')!;
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(pictureOf(map), 0, 0, size, size);

  const cellPx = size / map.reach.ground.n;
  pen.translate(cellPx * 0.5, cellPx * 0.5);
  pen.scale(cellPx, cellPx);
  pen.lineCap = 'round';
  pen.strokeStyle = drawn.glide.edge.color;
  /* thin, as a halo or a wide line smears over slopes */
  pen.lineWidth = drawn.glide.edge.width / cellPx;
  pen.stroke(linesOf(map).edge);

  const half = (map.side + 0.5) * map.cell;
  const sw = latLon([map.at[0] - half, map.at[1] + half]);
  const ne = latLon([map.at[0] + half, map.at[1] - half]);
  cachedReachMap = map;
  cachedReachOverlay = {
    key: `reach:${++reachPaints}`,
    bounds: [sw.lon, sw.lat, ne.lon, ne.lat],
    canvas
  };
  return cachedReachOverlay;
}

function sampleForHour({ lat, lon, elevationM, t, metres, hr, call }: HourSampleInput): Route3DSample {
  const air = hr ? read(hr) : null;
  const lift = liftOf(air, hr);
  const groundM = elevationM ?? 0;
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
    topM: elevationM === null && S.above ? null : lift.topM,
    windU,
    windV,
    gustMps: facts ? facts.gust : (hr?.gust ?? null),
    ...windAtOf(hr),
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
  readonly elevM: number | null;
  readonly spot: Spot | null;
} {
  if (open.kind === 'glide') {
    const start = glideStart();
    if (start) {
      return { at: start.at, name: start.spot?.name || 'Glide start', elevM: start.ground, spot: start.spot };
    }
  }
  if (open.spot) {
    return {
      at: open.spot.at,
      name: open.spot.name || 'Launch',
      elevM: isOnlyNamed(open.spot) ? null : open.spot.alt,
      spot: open.spot
    };
  }
  const mapAt: Pos = S.looksAt ?? [S.map.x, S.map.y];
  return { at: mapAt, name: 'Map view', elevM: null, spot: null };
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
  elevationM: number | null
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
      sampleForHour({ lat: place.lat, lon: place.lon, elevationM, t, metres, hr, call: spot ? assess(spot, t) : null })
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

function pinHeight(elevationM: number | null): string {
  const fmt = format();
  return elevationM === null ? '' : `${fmt.height(elevationM)} ${fmt.units.height}`;
}

export function buildV2Point3DData(
  open: OpenView,
  basemapOverride: Route3DBasemap | null,
  isDrawn = true
): V2Point3DBuilt {
  const center = resolveAnchorCenter(open);
  const ll = latLon(center.at);
  const radius = radiusOf(center.at);
  const box = boxAround(center.at, radius);
  // A launch with a known height can defer the ground until after the first frame.
  const needsRelief = isDrawn || open.kind === 'glide' || center.elevM === null;
  const relief = needsRelief ? valueOf(feed().relief(box, GROUND_CELL)) : null;
  const elevationM = relief?.at(...center.at) ?? center.elevM;
  const groundM = elevationM ?? 0; // Mesh placement only.
  const { zones } = knownZones(feed().airspace(box));
  const place = center.spot ? { lat: ll.lat, lon: ll.lon, id: center.spot.id } : ll;
  const { samples, hours, totalMetres, selectedMetres } = buildDaySeries(place, center.spot, elevationM);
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
          distLabel: pinHeight(elevationM)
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
