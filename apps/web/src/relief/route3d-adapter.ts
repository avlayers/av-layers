/** Maps Windmark v2's live Flight, Airspace, Relief, Launches, and Map Names into `@av/route3d`'s `Route3DData`. */
import { windAt, type Air, type Hour } from '@av/air';
import { perObject } from '@av/air/cache';
import { vector } from '@av/air/math';
import { bordersOf, HEIGHT_TILES, valueOf, type Airspace, type Reading } from '@av/feed';
import { isSummit } from '@av/map';
import {
  distance,
  isOnlyNamed,
  latLon,
  lengthOf,
  meanHeight,
  passingAt,
  REASONS,
  signed,
  sinkOf,
  wayReason,
  xy,
  type Flight,
  type Pos,
  type Relief
} from '@av/pilot';
import { drawn, stepOf } from '@av/tokens';
import {
  routeGround,
  type Route3DAirspaceZone,
  type Route3DAnchor,
  type Route3DBasemap,
  type Route3DData,
  type Route3DFormat,
  type Route3DLandmark,
  type Route3DSample,
  type Route3DTurnpoint
} from '@av/route3d/contract';
import { feed, format, msOf, S, TURNPOINT_M } from '@av/state';
import { LAYERS } from '../map/layers.ts';
import { launchesInView } from '../map/launches.ts';
import { airspaceInks } from '../map/lines.ts';
import { mapStage } from '../map/MapView.tsx';
import { nameOfTurn } from '../map/near.ts';
import { photoTiles } from '../map/photo.ts';
import { airspaceOf, reasonAt, reliefOf, routeNow, timeAt, turnTime, warningsOn } from '../route/flight.ts';

type Stretch = Flight['stretches'][number];

const zoneOf = perObject((zone: Airspace): Route3DAirspaceZone => ({
  id: zone.id,
  name: zone.name,
  kind: zone.kind,
  floorM: zone.floor.metres,
  ceilingM: zone.ceiling.metres,
  floorAgl: zone.floor.overGround,
  ceilingAgl: zone.ceiling.overGround,
  rings: bordersOf(zone).map(border =>
    border.map(pt => {
      const ll = latLon(pt);
      return [ll.lon, ll.lat] as const;
    })
  )
}));

/** Partial coverage draws its known borders and keeps the gap visible alongside weather gaps. */
export function sceneAirspace(reading: Reading<readonly Airspace[]>, weather: string | null, visible = S.map.airspace) {
  const airspace = (valueOf(reading) ?? []).map(zoneOf);
  let gap: string | null = null;
  if (visible) {
    if (reading.state === 'loading') gap = 'Loading airspace';
    else if (reading.state === 'blank') gap = REASONS['air-unchecked'].name;
    else if (reading.rest) gap = 'Partial airspace';
  }
  return { airspace, lacks: gap && weather ? `${weather} · ${gap}` : (gap ?? weather) };
}

function windComponents(st: Stretch): readonly [number, number] | null {
  if (st.wind) return vector(st.wind);
  const hr = st.air?.hour;
  return hr && hr.u !== null && hr.v !== null ? [hr.u, hr.v] : null;
}

/** Wind of an hour at a height, or null where it has none there. */
const profileOf = perObject((hr: Hour): Pick<Route3DSample, 'windProfile' | 'windAtAlt'> => ({
  windProfile: [hr.ground, hr.u, hr.v, ...hr.levels.flatMap(({ z, u, v }) => [z, u, v])],
  windAtAlt: altM => {
    const w = windAt(hr, altM);
    return w ? [w.u, w.v] : null;
  }
}));

export function windAtOf(hr: Hour | null | undefined) {
  return hr ? profileOf(hr) : {};
}

/** Low cover, 0..1, from which the condensation level stands in for a cloud base the forecast lacks. */
const LOW_COVER = 0.2;
/** Base of the lowest cloud, m MSL. */
const lowBaseOf = (air: Air | null, hr: Hour | null | undefined): number | null =>
  air?.cloudBase ?? ((hr?.cover.low ?? 0) >= LOW_COVER ? (hr?.lift.base ?? null) : null);
/** Thermal top (the planner's `top` where it has one), cloud bases and climb of an hour; null where it lacks them. */
export function liftOf(air: Air | null, hr: Hour | null | undefined, top: number | null = null) {
  return {
    topM: top ?? air?.lift?.top ?? hr?.lift.top ?? null,
    lclM: air?.thermalCloud?.lo ?? air?.cumulus ?? null,
    lowBaseM: lowBaseOf(air, hr),
    climbMps: air?.lift?.climb ?? hr?.lift.climb ?? null
  };
}

const coverOf = (hr: Hour | null | undefined, air: Air | null) => ({
  cloudLow: hr?.cover.low ?? null,
  cloudMid: hr?.cover.mid ?? null,
  cloudHigh: hr?.cover.high ?? air?.highCloud ?? null
});

/** Forecast fields of an hour that the 3D sky draws; null where the hour lacks them. */
export function skyOf(hr: Hour | null | undefined, air: Air | null) {
  return {
    ...coverOf(hr, air),
    waveW: air?.wave?.reduce((best, b) => Math.max(best, b.value), 0) ?? 0,
    cape: hr?.cape ?? null,
    precipRate: hr?.rain ?? null,
    stormLevel: hr?.storm ?? null,
    fogTopM: air?.fog ?? null,
    visibilityM: hr?.sight ?? null
  };
}

function sampleFromStretch(flown: Flight, st: Stretch, fallbackGround: number): Route3DSample {
  const ll = latLon(st.middle);
  const groundM = st.ground ?? fallbackGround;
  const wind = windComponents(st);
  const air = st.air ?? null;
  const hr = air?.hour;
  return {
    lat: ll.lat,
    lon: ll.lon,
    metres: st.metres + st.length * 0.5,
    timeMs: msOf(passingAt(flown, st.metres + st.length * 0.5).t),
    groundM,
    speedMps: st.speed,
    ...windAtOf(hr),
    groundWind: hr && hr.u !== null && hr.v !== null ? [hr.u, hr.v] : null,
    gustMps: hr?.gust ?? null,
    altM: st.heights ? meanHeight(st.heights) : Math.max(groundM + 120, st.top ?? groundM + 400),
    ...liftOf(air, hr, st.top ?? null),
    windU: wind?.[0] ?? null,
    windV: wind?.[1] ?? null,
    ...skyOf(hr, air),
    verdict: st.verdict,
    reason: st.reason
  };
}

/** The middle of every stretch, and the turnpoints between them, so the wing flies over each corner. */
function buildSamples(flown: Flight, turnpoints: readonly Route3DTurnpoint[]): readonly Route3DSample[] {
  const fallbackGround = flown.ends[0] ?? 500;
  const mid = flown.stretches.map(st => sampleFromStretch(flown, st, fallbackGround));
  if (mid.length === 0) return mid;
  const first = mid[0]!;
  const last = mid.at(-1)!;
  const startLl = latLon(flown.stretches[0]!.from);
  const endLl = latLon(flown.stretches.at(-1)!.to);
  const corners = turnpoints.slice(1, -1).map(({ lat, lon, metres, timeMs, groundM }) => {
    const before = mid.findLast(s => s.metres <= metres) ?? first;
    return { ...before, lat, lon, metres, timeMs, groundM };
  });
  return [
    // Setting off after the launch dwell.
    { ...first, lat: startLl.lat, lon: startLl.lon, metres: 0, timeMs: msOf(flown.stretches[0]!.t) },
    ...[...mid, ...corners].sort((x, y) => x.metres - y.metres),
    { ...last, lat: endLl.lat, lon: endLl.lon, metres: flown.metres, timeMs: msOf(flown.times.at(-1)!) }
  ];
}

function fallbackTurnName(idx: number, total: number): string {
  if (idx === 0) return 'Launch';
  if (idx === total - 1) return 'Goal';
  return `TP ${idx}`;
}

const routeKeyOf = (points: readonly Pos[]): string =>
  points.map(p => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(';');

function anchorKindFor(idx: number, total: number): Route3DAnchor['kind'] {
  if (idx === 0) return 'start';
  if (idx === total - 1) return 'goal';
  return 'turnpoint';
}

function buildTurnpoints(points: readonly Pos[], flown: Flight, relief: Relief | null): readonly Route3DTurnpoint[] {
  const fmt = format();
  return points.map((pt, idx) => {
    const ll = latLon(pt);
    const metres = idx === 0 ? 0 : lengthOf(points.slice(0, idx + 1));
    const t = flown.times[idx] ?? passingAt(flown, metres).t;
    const arrival = turnTime(flown, idx);
    const groundM = relief?.at(...pt) ?? flown.ends[idx === 0 ? 0 : 1] ?? 500;
    const pass = passingAt(flown, metres);
    const rawName = nameOfTurn(pt);
    const shortName = rawName.length > 22 ? `${rawName.slice(0, 21)}…` : rawName;
    return {
      id: `tp-${idx}`,
      name: shortName || fallbackTurnName(idx, points.length),
      lat: ll.lat,
      lon: ll.lon,
      metres,
      timeMs: msOf(t),
      groundM,
      verdict: pass.stretch.verdict,
      clockLabel: arrival === null ? '–' : fmt.clock(arrival),
      distLabel: idx === 0 ? 'Launch' : fmt.distance(metres)
    };
  });
}

function buildAnchors(turnpoints: readonly Route3DTurnpoint[], flown: Flight): readonly Route3DAnchor[] {
  const fmt = format();
  const anchors: Route3DAnchor[] = [
    {
      id: 'overview',
      kind: 'overview',
      label: 'Overview',
      sub: fmt.distance(flown.metres),
      metres: 0,
      tone: flown.verdict
    }
  ];

  turnpoints.forEach((tp, idx) => {
    anchors.push({
      id: tp.id,
      kind: anchorKindFor(idx, turnpoints.length),
      label: fallbackTurnName(idx, turnpoints.length),
      sub: tp.clockLabel,
      metres: tp.metres,
      tone: tp.verdict
    });
  });

  for (const part of warningsOn(flown).slice(0, 3)) {
    const m = reasonAt(flown, part);
    const t = timeAt(flown, m);
    anchors.push({
      id: `warn-${part.reason ?? 'x'}-${Math.round(m)}`,
      kind: 'hazard',
      label: wayReason(part),
      sub: t === null ? '–' : fmt.clock(t),
      metres: m,
      tone: part.verdict
    });
  }

  return anchors;
}

export function buildPeakLandmarks(mid: Pos, maxSpanM: number, relief: Relief | null): readonly Route3DLandmark[] {
  if (!S.map.peaks) return [];
  const fmt = format();
  const out: Route3DLandmark[] = [];
  for (const item of mapStage()?.land?.names() ?? []) {
    if (out.length >= 24) break;
    if (distance(item.at, mid) > maxSpanM) continue;
    const isPeak = isSummit(item);
    if (!isPeak && item.rank > 1) continue;
    const ll = latLon(item.at);
    const elevM = Math.max(item.height ?? 0, relief?.at(...item.at) ?? 0);
    out.push({
      id: `nm-${item.text}-${out.length}`,
      name: item.text,
      sub: isPeak && elevM > 0 ? `▲ ${fmt.height(elevM)} ${fmt.units.height}` : '',
      kind: isPeak ? 'peak' : 'town',
      lat: ll.lat,
      lon: ll.lon,
      elevM: elevM || 600,
      priority: isPeak ? 60 : 38
    });
  }
  return out;
}

/** Launches near `mid`, with the map hour's top of lift; without it on a route, whose own tops are at arrival time. */
export function buildLaunchLandmarks(mid: Pos, maxSpanM: number, hasTops: boolean): readonly Route3DLandmark[] {
  if (!S.map.launches) return [];
  const fmt = format();
  const out: Route3DLandmark[] = [];
  for (const { spot, assessment } of launchesInView().slice(0, 14)) {
    if (distance(spot.at, mid) > maxSpanM) continue;
    const ll = latLon(spot.at);
    out.push({
      id: `launch-${spot.id}`,
      name: spot.name,
      sub: isOnlyNamed(spot) ? '' : `${fmt.height(spot.alt)} ${fmt.units.height}`,
      kind: 'launch',
      lat: ll.lat,
      lon: ll.lon,
      elevM: spot.alt,
      topM: hasTops && !(S.above && isOnlyNamed(spot)) ? (assessment.facts?.top ?? null) : null,
      climbMps: assessment.facts?.climb ?? null,
      verdict: assessment.call.verdict,
      priority: 72
    });
  }
  return out;
}

function resolveLackMessage(flown: Flight): string | null {
  if (!feed().online) return REASONS.offline.name;
  if (flown.stretches.every(st => !st.air)) return REASONS.missing.name;
  return flown.stretches.some(st => lacksCloud(st.air ?? null)) ? REASONS['cloud-unchecked'].name : null;
}

/** As the retired 3D sky: cloud is unchecked when the hour misses cloud or holds cloud it could not place. */
export const lacksCloud = (air: Air | null): boolean => !!air && (air.missing.has('cloud') || air.unplaced.length > 0);

/** v2 wind text and colours (the map's wind scale), and top of lift over the ground or the sea as the pilot chose. */
export function v2Format(): Route3DFormat {
  const fmt = format();
  const scale = LAYERS.speed.scale(1);
  const above = S.above;
  return {
    key: `${fmt.units.wind}|${fmt.units.height}|${above}|${scale.steps.join(',')}`,
    wind: fmt.wind,
    gust: fmt.gust,
    top: (topM, groundM) => (above ? `${signed(topM - groundM, fmt.height)} ${fmt.units.height}` : fmt.altitude(topM)),
    windColour: mps => scale.colors[Math.max(0, stepOf(scale, mps) - 1)]!
  };
}

export function buildV2Theme(basemapOverride: Route3DBasemap | null, relief: Relief | null): Route3DData['theme'] {
  const inks = airspaceInks();
  const online = feed().online && !feed().invented;
  const photo = online ? photoTiles() : null;
  const basemap: Route3DBasemap = basemapOverride ?? 'satellite';
  return {
    verdict: { ...drawn.verdict, nolift: drawn.verdict.unknown },
    airspace: {
      ctl: inks.ctl.color,
      radio: inks.radio.color,
      nogo: inks.nogo.color,
      danger: inks.danger.color,
      notice: inks.notice.color
    },
    heightTiles: HEIGHT_TILES,
    imagery: photo && { url: photo.tiles, size: photo.size === 512 ? 512 : 256, deepest: photo.deepest },
    fallbackElevationAt: relief ? (lat, lon) => relief.at(...xy(lat, lon)) : null,
    online,
    basemap
  };
}

/** A route before its forecast, or without one: its ground and turnpoints. */
function groundOf(
  points: readonly Pos[],
  relief: Relief | null,
  airspace: Reading<readonly Airspace[]>,
  basemapOverride: Route3DBasemap | null
): Route3DData {
  const fmt = format();
  return routeGround({
    routeKey: routeKeyOf(points),
    totalMetres: lengthOf(points),
    startMs: msOf(S.t),
    format: v2Format(),
    turnpoints: points.map((pt, idx) => {
      const ll = latLon(pt);
      const metres = lengthOf(points.slice(0, idx + 1));
      return {
        id: `tp-${idx}`,
        name: nameOfTurn(pt) || fallbackTurnName(idx, points.length),
        lat: ll.lat,
        lon: ll.lon,
        metres,
        timeMs: msOf(S.t),
        groundM: relief?.at(...pt) ?? 0,
        verdict: 'unknown',
        clockLabel: '',
        distLabel: idx === 0 ? 'Launch' : fmt.distance(metres)
      };
    }),
    ...sceneAirspace(airspace, (feed().online ? REASONS.missing : REASONS.offline).name, true),
    landmarks: [],
    theme: buildV2Theme(basemapOverride, relief)
  });
}

export function buildV2Route3DData(basemapOverride: Route3DBasemap | null, showLift = true): Route3DData | null {
  const points = S.route.points;
  const flown = routeNow();
  if (points.length < 2) return null;

  const relief = valueOf(reliefOf(points)) ?? null;
  const airspace = airspaceOf(points);
  if (!flown || flown.stretches.length === 0) return groundOf(points, relief, airspace, basemapOverride);
  const turnpoints = buildTurnpoints(points, flown, relief);
  const samples = buildSamples(flown, turnpoints);
  const anchors = buildAnchors(turnpoints, flown);
  const mid = points[Math.floor(points.length / 2)]!;
  const maxSpanM = Math.max(40_000, lengthOf(points) * 1.15);
  // A turnpoint's own label names the place it stands on.
  const landmarks = [
    ...buildPeakLandmarks(mid, maxSpanM, relief),
    ...buildLaunchLandmarks(mid, maxSpanM, false)
  ].filter(lm => points.every(at => distance(xy(lm.lat, lm.lon), at) > TURNPOINT_M));

  return {
    mode: 'route',
    routeKey: routeKeyOf(points),
    totalMetres: flown.metres,
    startMs: msOf(flown.times[0]!),
    endMs: msOf(flown.times.at(-1)!),
    // The dwell the planner flew: none once its schedule has lapsed.
    launchDwellS: (flown.stretches[0]!.t - flown.times[0]!) * 3600,
    way: flown.way,
    airspeedMps: S.wing.speed,
    sinkMps: sinkOf(S.wing),
    reachM: flown.stalledAt,
    format: v2Format(),
    turnpoints,
    samples,
    ...sceneAirspace(airspace, resolveLackMessage(flown)),
    landmarks,
    anchors,
    theme: buildV2Theme(basemapOverride, relief),
    layers: {
      clouds: true,
      rain: true,
      wind: S.map.wind,
      lift: showLift,
      airspace: S.map.airspace,
      ribbon: true,
      labels: true
    }
  };
}
