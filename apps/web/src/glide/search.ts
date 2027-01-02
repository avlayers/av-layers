/** The searches from the start of the open glide: the range over the map, and the best path to a goal at any time. */
import { valueOf, type Along } from '@av/feed';
import {
  bestGlide,
  boxAround,
  distance,
  glideMap,
  isInRange,
  isPastGround,
  latLon,
  leavesGround,
  windFromColumns,
  type AreaWind,
  type Glide,
  type GlideMap,
  type GlideStart,
  type Pos
} from '@av/pilot';
import { Cache } from '@av/air/cache';
import { chosen, feed, fullHour, glideWing, hourAt, hourOver, positionKey, S } from '@av/state';
import { glideStart, goFar, radiusOf, reachesOut, reliefAround } from './start.ts';

/** The end of the glide that is dragged. */
type End = 'start' | 'goal';
let dragged: End | null = null;
export const setDragged = (end: End | null): void => {
  dragged = end;
};
export const isDragged = (): boolean => dragged !== null;
/** A setting of the glide is held: it changes at every step, so the hours of the time bar wait for the last one. */
let dialing = false;
export const setDialing = (is: boolean): void => {
  dialing = is;
};
export const isDialing = (): boolean => dialing;

/* ---- the searches ---- */
/** The start, in still air. Null while it or its ground is loading. A start that is dragged has rough searches. */
function startNow(): GlideStart | null {
  const start = glideStart();
  const relief = start && valueOf(reliefAround(start.at));
  if (!start || !relief) return null;
  const { at, alt } = start;
  const wing = glideWing(S);
  return { relief, at, alt, goalHeight: wing.goalHeight, wing, wind: null, isRough: dragged === 'start' };
}
const maps = new Cache<string, GlideMap>(15);
function searched(start: GlideStart): GlideMap | null {
  const {
    relief,
    at,
    alt,
    goalHeight,
    wing: { ratio, speed, sink },
    wind,
    isRough
  } = start;
  const key = [
    positionKey(at),
    Math.round(alt),
    goalHeight,
    ratio,
    speed.toFixed(2),
    sink,
    wind !== null,
    isRough
  ].join();
  return farther(
    maps.of(key, () => glideMap(start), [relief, wind]),
    start,
    searched
  );
}
/** A search that ended at the edge of the ground around its start, made again over the ground beyond. Null while that loads. */
function farther(
  map: GlideMap | null,
  start: GlideStart,
  search: (start: GlideStart) => GlideMap | null
): GlideMap | null {
  if (!map || !reachesOut(map)) return map;
  goFar(start.at);
  const relief = valueOf(reliefAround(start.at));
  /* without the ground beyond, the edge stays a wall */
  return relief && (relief === start.relief ? map : search({ ...start, relief }));
}
const overStart = new Cache<'hour', AreaWind>(1);
/** The wind of the open hour over the whole area, or the one over the start while that is loading or missing. */
function windNow({ at, alt }: GlideStart): AreaWind | null {
  if (S.glide.isWindless) return null;
  const has = (w: AreaWind | null | undefined): w is AreaWind => !!w?.at(at[0], at[1], alt);
  const area = valueOf(feed().winds(fullHour(S.t), boxAround(at, radiusOf(at)), chosen()));
  if (has(area)) return area;
  const hour = hourAt(latLon(at), S.t);
  const start = hour && overStart.of('hour', () => windFromColumns(() => hour), [hour]);
  return has(start) ? start : null;
}
function calmNow(): GlideMap | null {
  const start = startNow();
  return start && searched(start);
}
/** Whether the range has wind to compute with: either forecast wind or chosen still air. */
export const hasRangeWind = (map: GlideMap | null): map is GlideMap => !!map && (S.glide.isWindless || !!map.wind);
/** The range at the open time. Null while the ground is loading. The search is rough while the time is dragged. */
export function reachNow(): GlideMap | null {
  const start = startNow();
  if (!start) return null;
  const wind = windNow(start);
  return searched(wind ? { ...start, wind, isRough: start.isRough || S.scrub } : start);
}

/* ---- the paths ---- */
const lines = new Cache<string, Glide>(200);
/** The best path to a goal in the wind over the area. */
export function lineTo(goal: Pos): Glide | null {
  const calm = calmNow();
  const map = reachNow();
  const line =
    calm && map && lines.of(positionKey(goal), () => bestGlide(calm, goal, map.wind, () => map), [calm, map]);
  // A launch column can sketch the range, but cannot time a pickup along the path.
  return line && (!hasRangeWind(map) || map.wind === overStart.get('hour')) ? { ...line, hasWind: false } : line;
}
/** The wind along the line at a time; null in still air. */
const windAlong = (air: Along, t: number): AreaWind | null =>
  S.glide.isWindless ? null : windFromColumns(at => hourOver(air, at, t));
const paths = new Cache<string, Glide>(200);
/** The best path to a goal at any time, in the forecast along the line to it. */
export function lineAt(goal: Pos, t: number, air: Along): Glide | null {
  const calm = calmNow();
  if (!calm) return null;
  const isRough = calm.isRough || S.scrub;
  const make = (): Glide | null => {
    const wind = windAlong(air, t);
    /* this wind is that on the straight line, so no way around it is better */
    const isWorthwhile = (): boolean => wind !== null && isInRange(calm, goal, wind);
    const search = (start: GlideStart): GlideMap | null => farther(glideMap(start), start, search);
    return bestGlide(calm, goal, wind, () => (isWorthwhile() ? search({ ...calm, wind, isRough }) : null));
  };
  return paths.of([positionKey(goal), t, S.glide.isWindless, isRough].join('|'), make, [calm, air]);
}

/**
 * Whether the range reaches the edge of its ground and the goal lies past it: the still-air range at every hour, or, with the forecast
 * along the line, the straight line in the wind at `t`, which a tailwind takes farther.
 */
export function isBeyond(goal: Pos, inAir?: { readonly t: number; readonly air: Along }): boolean {
  const calm = calmNow();
  if (!calm) return false;
  if (isPastGround(calm, goal)) return true;
  /* a goal past the largest search is so far that the range was searched over the ground beyond */
  const wind = inAir && windAlong(inAir.air, inAir.t);
  return !!wind && leavesGround({ ...calm, wind }, goal);
}

/* ---- the goal ---- */
/** A place this close to the start is not a goal, m. */
const AT_START_M = 100;
/** The tapped place. */
export function glideGoal(): Pos | null {
  const start = glideStart();
  const { goal } = S.glide;
  return goal && (!start || distance(goal, start.at) > AT_START_M) ? goal : null;
}
