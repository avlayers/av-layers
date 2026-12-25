/** From here, with this wing and this wind: how far do I get, and with what in hand? The flying is @av/pilot's; this file gives it the ground, the wind and the wing. */
import { valueOf, type Airspace } from '@av/feed';
import {
  distance,
  glideCall,
  glideMap,
  glideTo,
  latLon,
  margin,
  NO_CALL,
  REASONS,
  settle,
  squareAround,
  windOver,
  zoneOnWay,
  type Glide,
  type GlideMap,
  type Pos,
  type Settled,
  type Verdict,
  type WindAt
} from '@av/pilot';
import type { Hour } from '@av/sky';
import { leastBy, vector } from '@av/sky/math';
import { S } from '../core/state.ts';
import { airCallAt, feed, feedVersion, hourAt, knownZones, look, type KnownZones } from '../core/world.ts';
import { fieldsAround, glideStart, ownLanding, reliefAround, type Start } from './start.ts';

/* ---- the wind on the way ---- */
const STILL_AIR = [0, 0] as const;
const still: WindAt = () => STILL_AIR;
/** The wind of one level holds this far up and down, m. */
const LEVEL = 25;
const winds = new WeakMap<Hour, WindAt>();
/** The column of air over the start, for the whole glide. The same function for the same hour, so one line is flown in it only once. */
function windIn(hour: Hour): WindAt {
  const held = winds.get(hour);
  if (held) return held;
  const levels = new Map<number, readonly [east: number, north: number]>();
  const made: WindAt = (_east, _north, z) => {
    const level = Math.round(z / LEVEL);
    const known = levels.get(level);
    if (known) return known;
    const wind = windOver(hour, level * LEVEL);
    const vectored = wind ? vector(wind) : STILL_AIR;
    levels.set(level, vectored);
    return vectored;
  };
  winds.set(hour, made);
  return made;
}
/** null where nobody knows the wind, undefined while it is on its way. */
export function windOn({ at, alt }: Pick<Start, 'at' | 'alt'>, t: number): WindAt | null | undefined {
  if (S.glide.still) return still;
  const hour = hourAt(latLon(at), t);
  if (!hour) return hour;
  return windOver(hour, alt) ? windIn(hour) : null;
}

/* ---- everything within reach ---- */
let isDragged = false;
export const setDragged = (is: boolean): void => {
  isDragged = is;
};
/** A finger moves the start or the hour: a coarser map keeps up with it. */
const isRough = (): boolean => isDragged || S.scrub;
const MOST_MAPS = 30;
const maps = new Map<string, GlideMap>();
/** null while the ground is not known yet. */
export function reachNow(): GlideMap | null {
  const start = glideStart();
  if (!start) return null;
  const { at, alt } = start;
  const { ratio, speed, sink } = S.wing;
  const { spare } = S.glide;
  const rough = isRough();
  const way = [...at.map(v => v.toFixed(1)), Math.round(alt), S.glide.still ? 'still' : S.t, spare, rough];
  const key = [...way, ratio, speed.toFixed(2), sink, S.model, feedVersion()].join();
  const held = maps.get(key);
  if (held) return held;
  const relief = valueOf(reliefAround(at));
  const wind = windOn(start, S.t) ?? still;
  const made = relief && glideMap(relief, at, alt, S.wing, wind, spare, rough);
  if (!made) return null;
  if (maps.size > MOST_MAPS) maps.delete(maps.keys().next().value!);
  maps.set(key, made);
  return made;
}
const lines = new WeakMap<GlideMap, Map<string, Glide | null>>();
/** The best way to a goal; null when it lies outside of what was looked at. */
export function lineTo(map: GlideMap, goal: Pos): Glide | null {
  const own = lines.get(map) ?? new Map<string, Glide | null>();
  lines.set(map, own);
  const key = goal.map(v => v.toFixed(1)).join();
  const held = own.get(key);
  if (held !== undefined) return held;
  const made = glideTo(map, goal);
  own.set(key, made);
  return made;
}
export const lineTone = (line: Glide | null): Exclude<Verdict, 'unknown'> => margin(line, S.glide.spare);

/** A place this close to the start is no way to go, m. */
const AT_START_M = 100;
/** The goal: what was tapped, else the launch's own landing, else the field you reach with most in hand. */
export function glideGoal(): Pos | null {
  const start = glideStart();
  const wished = [S.glide.goal, start && ownLanding(start)];
  const goal = wished.find(at => at && (!start || distance(at, start.at) > AT_START_M));
  if (goal) return goal;
  const map = reachNow();
  if (!map) return null;
  const fields = (valueOf(fieldsAround()) ?? []).flatMap(({ at }) => {
    const line = lineTo(map, at);
    return line?.ok ? [{ at, arrive: line.arrive }] : [];
  });
  return leastBy(fields, ({ arrive }) => -arrive)?.at ?? null;
}

/* ---- the call ---- */
/** What the launch says, or over any other start the air. */
export const startCall = ({ at, alt, spot }: Start, t: number): Settled =>
  spot ? look(spot, t).call : airCallAt(at, alt, t);
/** Airspace the line may fly into. */
const zonesAround = ({ at, side, cell }: GlideMap) => knownZones(feed().airspace(squareAround(at, side * cell)));
interface Judged {
  /** The zone the line flies into. */
  readonly zone: Airspace | null;
  readonly said: Settled;
}
/** What is said about a line in one hour. One that was flown in still air, because nobody knows the wind, says nothing itself. */
export function judgeLine(
  line: Glide | null,
  { zones, hasAllZones }: KnownZones,
  hasWind: boolean,
  start: Settled
): Judged {
  const zone = line?.ok ? zoneOnWay(line, zones) : null;
  if (!hasWind) return { zone, said: settle([start, NO_CALL]) };
  return { zone, said: glideCall(line, S.glide.spare, zone ?? (hasAllZones ? null : undefined), start) };
}
export interface GlideNow extends Settled, KnownZones {
  readonly start: Start;
  readonly map: GlideMap;
  readonly goal: Pos | null;
  readonly line: Glide | null;
  readonly zone: Airspace | null;
  /** Wind at the start, m/s. null where nobody knows it. */
  readonly wind: number | null;
}
/** The glide on the screen with its call. With nowhere to land yet it is what the start says. */
export function glideNow(): GlideNow | null {
  const start = glideStart();
  const map = reachNow();
  if (!start || !map) return null;
  const goal = glideGoal();
  const line = goal && lineTo(map, goal);
  const around = zonesAround(map);
  const flow = windOn(start, S.t) ?? null;
  const wind = flow && Math.hypot(...flow(0, 0, start.alt));
  const call = startCall(start, S.t);
  const { zone, said } = goal ? judgeLine(line, around, flow !== null, call) : { zone: null, said: call };
  return { ...said, ...around, start, map, goal, line, zone, wind };
}
/** Why it is not green, by the name of the airspace where that is the reason. */
export function whyOf({ reason, zone }: Pick<GlideNow, 'reason' | 'zone'>): string {
  if (zone && reason === 'airspace') return `Through ${zone.name}`;
  return reason ? REASONS[reason].name : '';
}
