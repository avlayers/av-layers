/** From here, with this wing and this wind: how far do I get, and with what in hand? The flying is @av/pilot's; this file gives it the ground, the wind and the wing. */
import { known, valueOf, type Airspace } from '@av/feed';
import {
  glideCall,
  glideMap,
  glideTo,
  latLon,
  margin,
  REASONS,
  squareAround,
  windOver,
  zoneOnWay,
  type Glide,
  type GlideMap,
  type Pos,
  type Shut,
  type Verdict,
  type WindAt
} from '@av/pilot';
import { leastBy, vector } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { S } from '../core/state.ts';
import { feed, feedVersion, look, weekOf } from '../core/world.ts';
import { fieldsAround, glideStart, ownLanding, reliefAround, type Start } from './start.ts';

/* ---- the wind on the way ---- */
/** The wind counts, and it is there; undefined while it is on its way. */
export function hasWind(at: Pos, t: number): boolean | undefined {
  if (S.glide.still) return true;
  const week = known(weekOf(latLon(at)));
  const hour = week && week.at(t);
  return hour === undefined ? undefined : hour !== null;
}
const STILL_AIR = [0, 0] as const;
/** The wind of one level holds this far up and down, m. */
const LEVEL = 25;
/** The column of air over the start, for the whole glide. Without a forecast the air stands still, and the call says that nobody knows. */
export function windOf(at: Pos, t: number): WindAt {
  const hour = S.glide.still ? null : (valueOf(weekOf(latLon(at)))?.at(t) ?? null);
  if (!hour) return () => STILL_AIR;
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
  const { spare, still } = S.glide;
  const way = [...at.map(v => v.toFixed(1)), Math.round(alt), still ? 'still' : S.t, spare, isDragged];
  const key = [...way, ratio, speed.toFixed(2), sink, S.model, feedVersion()].join();
  const held = maps.get(key);
  if (held) return held;
  const relief = valueOf(reliefAround(at));
  const made = relief && glideMap(relief, at, alt, S.wing, windOf(at, S.t), spare, isDragged);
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

/** The goal: what was tapped, else the launch's own landing, else the field you reach with most in hand. */
export function glideGoal(): Pos | null {
  if (S.glide.goal) return S.glide.goal;
  const start = glideStart();
  const own = start && ownLanding(start);
  if (own) return own;
  const map = reachNow();
  if (!map) return null;
  const fields = (valueOf(fieldsAround()) ?? []).flatMap(({ at }) => {
    const line = lineTo(map, at);
    return line?.ok ? [{ at, arrive: line.arrive }] : [];
  });
  return leastBy(fields, ({ arrive }) => -arrive)?.at ?? null;
}

/* ---- the call ---- */
/** Airspace the line may fly into; a notice changes nothing. */
function zonesAround(map: GlideMap): readonly Airspace[] {
  const box = squareAround(map.at, map.side * map.cell);
  return (valueOf(feed().airspace(box)) ?? []).filter(({ kind }) => kind !== 'notice');
}
export const shutBy = (zone: Airspace | null): Shut | null => zone && { name: zone.name, closed: zone.kind === 'nogo' };
export interface GlideNow {
  readonly start: Start;
  readonly map: GlideMap;
  readonly goal: Pos | null;
  readonly line: Glide | null;
  readonly zone: Airspace | null;
  /** null where nothing is judged yet: nowhere to land, and no launch to ask. */
  readonly verdict: Verdict | null;
  /** Something about the launch could not be checked. */
  readonly soft: boolean;
  readonly sign: IconName | null;
  readonly why: string;
  /** Wind at the start, m/s. null where the forecast does not know it. */
  readonly wind: number | null;
}
type Said = ReturnType<typeof glideCall>;
/** Sign and name of what a glide is judged by, when it is more than its height. */
export function reasonOf({ verdict, reason }: Said): { readonly icon: IconName; readonly name: string } | null {
  if (!reason || verdict === 'ok' || reason === 'too-low' || reason === 'just') return null;
  return REASONS[reason];
}
function whyOf(said: Said, zone: Airspace | null): string {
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
  const zone = line?.ok ? zoneOnWay(line, zonesAround(map)) : null;
  const own = start.spot && look(start.spot, S.t).call;
  const isWindKnown = hasWind(start.at, S.t) === true;
  const wind = isWindKnown ? Math.hypot(...windOf(start.at, S.t)(0, 0, start.alt)) : null;
  const now = { start, map, goal, line, zone, wind, soft: own?.soft ?? false };
  const said: Said | null = goal ? glideCall(line, S.glide.spare, shutBy(zone), own) : own;
  if (said?.verdict !== 'no' && (said?.verdict === 'unknown' || !isWindKnown))
    return { ...now, verdict: 'unknown', sign: 'gust', why: 'The wind here is not known' };
  if (!said) return { ...now, verdict: null, sign: null, why: '' };
  return { ...now, verdict: said.verdict, sign: reasonOf(said)?.icon ?? null, why: whyOf(said, zone) };
}
