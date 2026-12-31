/** Maps Windmark v2's live Flight, Airspace, Relief, Launches, and Map Names into `@av/route3d`'s `Route3DData`. */
import { windAt } from '@av/air';
import { vector } from '@av/air/math';
import { bordersOf, HEIGHT_TILES, valueOf, type Airspace } from '@av/feed';
import { isSummit } from '@av/map';
import {
  distance,
  latLon,
  lengthOf,
  meanHeight,
  passingAt,
  REASONS,
  wayReason,
  xy,
  type Flight,
  type Pos,
  type Relief
} from '@av/pilot';
import { drawn } from '@av/tokens';
import type {
  Route3DAirspaceZone,
  Route3DAnchor,
  Route3DBasemap,
  Route3DData,
  Route3DLandmark,
  Route3DSample,
  Route3DTurnpoint
} from '@av/route3d/contract';
import { feed, format, msOf, S } from '@av/state';
import { isDarkPage } from '../paint/look.ts';
import { launchesInView } from '../map/launches.ts';
import { airspaceInks } from '../map/lines.ts';
import { mapStage } from '../map/MapView.tsx';
import { nameOfTurn } from '../map/near.ts';
import { photoTiles } from '../map/photo.ts';
import { reasonAt, reliefOf, routeNow, warningsOn, zonesOf } from '../route/flight.ts';

type Stretch = Flight['stretches'][number];

export function toAirspaceZones(zones: readonly Airspace[]): readonly Route3DAirspaceZone[] {
  return zones.map(zone => ({
    id: zone.id,
    name: zone.name,
    kind: zone.kind,
    floorM: zone.floor.metres,
    ceilingM: zone.ceiling.metres,
    floorAgl: zone.floor.overGround,
    rings: bordersOf(zone).map(border =>
      border.map(pt => {
        const ll = latLon(pt);
        return [ll.lon, ll.lat] as const;
      })
    )
  }));
}

function windComponents(st: Stretch): readonly [number, number] {
  if (st.wind) return vector(st.wind);
  const hr = st.air?.hour;
  return [hr?.u ?? 0, hr?.v ?? 0];
}

function cloudFractions(st: Stretch): { low: number; mid: number; high: number; total: number } {
  const cover = st.air?.hour.cover;
  const low = cover?.low ?? 0;
  const mid = cover?.mid ?? 0;
  const high = cover?.high ?? st.air?.highCloud ?? 0;
  const total = cover?.all ?? Math.max(low, mid, high);
  return { low, mid, high, total };
}

function altitudeMetrics(st: Stretch, groundM: number) {
  const hr = st.air?.hour;
  const altM = st.heights ? meanHeight(st.heights) : Math.max(groundM + 120, st.top ?? groundM + 400);
  const topM = st.top ?? hr?.lift.top ?? altM + 250;
  const lclM = st.air?.thermalCloud?.lo ?? hr?.lift.base ?? topM + 250;
  const climbMps = st.air?.lift?.climb ?? hr?.lift.climb ?? 0;
  return { altM, topM, lclM, climbMps };
}

function stormMetrics(st: Stretch, windU: number, windV: number) {
  const hr = st.air?.hour;
  return {
    gustMps: hr?.gust ?? Math.hypot(windU, windV),
    waveW: st.air?.wave?.reduce((best, b) => Math.max(best, b.value), 0) ?? 0,
    cape: hr?.cape ?? 0,
    precipRate: hr?.rain ?? 0,
    stormLevel: hr?.storm ?? 0
  };
}

function moistureMetrics(st: Stretch) {
  const hr = st.air?.hour;
  return {
    fogTopM: st.air?.fog ?? null,
    visibilityM: hr?.sight ?? null,
    tempC: hr?.temp ?? null,
    dewpointC: hr?.dew ?? null
  };
}

function sampleFromStretch(st: Stretch, fallbackGround: number): Route3DSample {
  const ll = latLon(st.middle);
  const groundM = st.ground ?? fallbackGround;
  const [windU, windV] = windComponents(st);
  const clouds = cloudFractions(st);
  const hr = st.air?.hour ?? null;
  const windAtAlt = hr
    ? (altM: number): readonly [number, number] => {
        const w = windAt(hr, altM);
        return w ? [w.u, w.v] : [windU, windV];
      }
    : null;
  return {
    lat: ll.lat,
    lon: ll.lon,
    metres: st.metres + st.length * 0.5,
    timeMs: msOf(st.t),
    groundM,
    speedMps: st.speed,
    windAtAlt,
    ...altitudeMetrics(st, groundM),
    windU,
    windV,
    surfaceWindU: hr?.u ?? windU,
    surfaceWindV: hr?.v ?? windV,
    cloudLow: clouds.low,
    cloudMid: clouds.mid,
    cloudHigh: clouds.high,
    cloudTotal: clouds.total,
    ...stormMetrics(st, windU, windV),
    ...moistureMetrics(st),
    verdict: st.verdict,
    reason: st.reason
  };
}

function buildSamples(flown: Flight): readonly Route3DSample[] {
  const fallbackGround = flown.ends[0] ?? 500;
  const mid = flown.stretches.map(st => sampleFromStretch(st, fallbackGround));
  if (mid.length === 0) return mid;
  const first = mid[0]!;
  const last = mid.at(-1)!;
  const startLl = latLon(flown.stretches[0]!.from);
  const endLl = latLon(flown.stretches.at(-1)!.to);
  return [
    { ...first, lat: startLl.lat, lon: startLl.lon, metres: 0, timeMs: msOf(flown.times[0]!) },
    ...mid,
    { ...last, lat: endLl.lat, lon: endLl.lon, metres: flown.metres, timeMs: msOf(flown.times.at(-1)!) }
  ];
}

function fallbackTurnName(idx: number, total: number): string {
  if (idx === 0) return 'Launch';
  if (idx === total - 1) return 'Goal';
  return `TP ${idx}`;
}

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
    const groundM = relief?.at(...pt) ?? flown.ends[idx === 0 ? 0 : 1] ?? 500;
    const pass = passingAt(flown, metres);
    const rawName = nameOfTurn(pt);
    const shortName = rawName.length > 22 ? `${rawName.slice(0, 21)}…` : rawName;
    return {
      id: `tp-${idx}`,
      index: idx,
      name: shortName || fallbackTurnName(idx, points.length),
      lat: ll.lat,
      lon: ll.lon,
      metres,
      timeMs: msOf(t),
      groundM,
      verdict: pass.stretch.verdict,
      clockLabel: fmt.clock(t),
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
    const t = passingAt(flown, m).t;
    anchors.push({
      id: `warn-${part.reason ?? 'x'}-${Math.round(m)}`,
      kind: 'hazard',
      label: wayReason(part),
      sub: fmt.clock(t),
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

export function buildLaunchLandmarks(mid: Pos, maxSpanM: number): readonly Route3DLandmark[] {
  if (!S.map.launches) return [];
  const fmt = format();
  const out: Route3DLandmark[] = [];
  for (const { spot, assessment } of launchesInView().slice(0, 14)) {
    if (distance(spot.at, mid) > maxSpanM) continue;
    const ll = latLon(spot.at);
    out.push({
      id: `launch-${spot.id}`,
      name: spot.name,
      sub: `${fmt.height(spot.alt)} ${fmt.units.height}`,
      kind: 'launch',
      lat: ll.lat,
      lon: ll.lon,
      elevM: spot.alt,
      topM: assessment.facts?.top ?? null,
      climbMps: assessment.facts?.climb ?? null,
      verdict: assessment.call.verdict,
      priority: 72
    });
  }
  return out;
}

function resolveLackMessage(flown: Flight): string | null {
  if (!feed().online) return REASONS.offline.name;
  const missingCloud = flown.stretches.some(st => st.air?.missing.has('cloud'));
  return missingCloud ? REASONS['cloud-unchecked'].name : null;
}

export function buildV2Theme(basemapOverride: Route3DBasemap | null, relief: Relief | null): Route3DData['theme'] {
  const inks = airspaceInks();
  const photo = photoTiles();
  const online = feed().online && !feed().invented;
  const basemap: Route3DBasemap = basemapOverride ?? (online ? 'satellite' : 'topo');
  return {
    isDark: isDarkPage(),
    verdict: drawn.verdict,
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

export function buildV2Route3DData(basemapOverride: Route3DBasemap | null, showLift = true): Route3DData | null {
  const points = S.route.points;
  const flown = routeNow();
  if (points.length < 2 || !flown || flown.stretches.length === 0) return null;

  const relief = valueOf(reliefOf(points)) ?? null;
  const { zones } = zonesOf(points);
  const turnpoints = buildTurnpoints(points, flown, relief);
  const samples = buildSamples(flown);
  const anchors = buildAnchors(turnpoints, flown);
  const mid = points[Math.floor(points.length / 2)]!;
  const maxSpanM = Math.max(40_000, lengthOf(points) * 1.15);
  const landmarks = [...buildPeakLandmarks(mid, maxSpanM, relief), ...buildLaunchLandmarks(mid, maxSpanM)];

  return {
    mode: 'route',
    routeKey: points.map(p => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(';'),
    totalMetres: flown.metres,
    startMs: msOf(flown.times[0]!),
    endMs: msOf(flown.times.at(-1)!),
    launchDwellS: S.route.launchDwellS || 0,
    way: flown.way,
    airspeedMps: S.wing.speed,
    windUnit: format().units.wind,
    heightUnit: format().units.height === 'ft' ? 'ft' : 'm',
    heightRef: S.above ? 'agl' : 'msl',
    turnpoints,
    samples,
    airspace: toAirspaceZones(zones),
    landmarks,
    anchors,
    lacks: resolveLackMessage(flown),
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
