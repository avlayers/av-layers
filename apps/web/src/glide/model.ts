/** From here, with this wing and this wind: how far do I get, and with what in hand? The flying is @av/pilot's; this file gives it the ground, the wind and the wing. */
import { valueOf, type Airspace } from '@av/feed';
import {
  distance,
  glideCall,
  glideMap,
  glideTo,
  latLon,
  margin,
  REASONS,
  squareAround,
  windOver,
  zoneOnWay,
  type Call,
  type Glide,
  type GlideMap,
  type Pos,
  type Verdict,
  type WindAt
} from '@av/pilot';
import { leastBy, vector } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { S } from '../core/state.ts';
import { feed, feedVersion, hourAt, knownZones, look } from '../core/world.ts';
import { fieldsAround, glideStart, ownLanding, reliefAround, type Start } from './start.ts';

/* ---- the wind on the way ---- */
const STILL_AIR = [0, 0] as const;
const still: WindAt = () => STILL_AIR;
/** The wind of one level holds this far up and down, m. */
const LEVEL = 25;
/** The column of air over the start, for the whole glide: null where nobody knows its wind, undefined while it is on its way. */
export function windOn({ at, alt }: Pick<Start, 'at' | 'alt'>, t: number): WindAt | null | undefined {
  if (S.glide.still) return still;
  const hour = hourAt(latLon(at), t);
  if (!hour) return hour;
  if (!windOver(hour, alt)) return null;
  const levels = new Map<number, readonly [east: number, north: number]>();
  return (_east, _north, z) => {
    const level = Math.round(z / LEVEL);
    const held = levels.get(level);
    if (held) return held;
    const wind = windOver(hour, level * LEVEL);
    const made = wind ? vector(wind) : STILL_AIR;
    levels.set(level, made);
    return made;
  };
}

/* ---- everything within reach ---- */
let isDragged = false;
/** While a finger drags the start a coarser map has to do. */
export const setDragged = (is: boolean): void => {
  isDragged = is;
};
const MOST_MAPS = 30;
const maps = new Map<string, GlideMap>();
/** null while the ground is not known yet. */
export function reachNow(): GlideMap | null {
  const start = glideStart();
  if (!start) return null;
  const { at, alt } = start;
  const { ratio, speed, sink } = S.wing;
  const { spare } = S.glide;
  const way = [...at.map(v => v.toFixed(1)), Math.round(alt), S.glide.still ? 'still' : S.t, spare, isDragged];
  const key = [...way, ratio, speed.toFixed(2), sink, S.model, feedVersion()].join();
  const held = maps.get(key);
  if (held) return held;
  const relief = valueOf(reliefAround(at));
  const wind = windOn(start, S.t) ?? still;
  const made = relief && glideMap(relief, at, alt, S.wing, wind, spare, isDragged);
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
/** Airspace the line may fly into. */
const zonesAround = ({ at, side, cell }: GlideMap) => knownZones(feed().airspace(squareAround(at, side * cell)));
type Said = ReturnType<typeof glideCall>;
export interface Judged {
  /** The zone the line flies into. */
  readonly zone: Airspace | null;
  readonly said: Said;
}
const WINDLESS = { verdict: 'unknown', reason: null } as const;
/** What is said about a line in one hour. In a wind nobody knows only the launch can speak, and only against it. */
export function judgeLine(
  line: Glide | null,
  zones: readonly Airspace[],
  hasWind: boolean,
  launch: Call | null
): Judged {
  const zone = line?.ok ? zoneOnWay(line, zones) : null;
  if (!hasWind && launch?.verdict !== 'no') return { zone, said: WINDLESS };
  return { zone, said: glideCall(line, S.glide.spare, zone, launch) };
}
/** Something about that hour was not checked, or its forecast is only a rough one. */
export function isSoft({ at, spot }: Start, t: number, hasAllZones: boolean): boolean {
  if (!hasAllZones) return true;
  if (spot) return look(spot, t).call.soft;
  return !S.glide.still && (hourAt(latLon(at), t)?.rough ?? false);
}
export interface GlideNow {
  readonly start: Start;
  readonly map: GlideMap;
  readonly goal: Pos | null;
  readonly line: Glide | null;
  /** Airspace within reach, and the zone the line flies into. */
  readonly zones: readonly Airspace[];
  readonly hasAllZones: boolean;
  readonly zone: Airspace | null;
  /** null where nothing is judged yet: nowhere to land, and no launch to ask. */
  readonly verdict: Verdict | null;
  readonly soft: boolean;
  readonly sign: IconName | null;
  readonly why: string;
  /** Wind at the start, m/s. null where nobody knows it. */
  readonly wind: number | null;
}
/** Sign and name of what a glide is judged by, when it is more than its height. */
export function reasonOf({ verdict, reason }: Said): { readonly icon: IconName; readonly name: string } | null {
  if (!reason || verdict === 'ok' || reason === 'too-low' || reason === 'just') return null;
  return REASONS[reason];
}
function whyOf({ said, zone }: Judged): string {
  if (zone && said.reason === 'airspace') return `Through ${zone.name}`;
  if (said.reason === 'too-low') return 'Too low';
  if (said.reason === 'just') return 'Only just';
  return reasonOf(said)?.name ?? '';
}
/** The glide on the screen with its call. With nowhere to land yet it is what the launch says. */
export function glideNow(): GlideNow | null {
  const start = glideStart();
  const map = reachNow();
  if (!start || !map) return null;
  const goal = glideGoal();
  const line = goal && lineTo(map, goal);
  const { zones, hasAllZones } = zonesAround(map);
  const launch = start.spot && look(start.spot, S.t).call;
  const flow = windOn(start, S.t) ?? null;
  const wind = flow && Math.hypot(...flow(0, 0, start.alt));
  const soft = isSoft(start, S.t, hasAllZones);
  const now = { start, map, goal, line, zones, hasAllZones, zone: null, wind, soft };
  if (!flow && launch?.verdict !== 'no')
    return { ...now, verdict: 'unknown', sign: 'gust', why: 'The wind here is not known' };
  if (!goal && !launch) return { ...now, verdict: null, sign: null, why: '' };
  const judged = goal ? judgeLine(line, zones, true, launch) : { zone: null, said: launch! };
  const { zone, said } = judged;
  return { ...now, zone, verdict: said.verdict, sign: reasonOf(said)?.icon ?? null, why: whyOf(judged) };
}
