/** The searches from the start of the open glide: the range over the map, and the best path to a goal at any time. */
import { valueOf, type Along } from '@av/feed';
import {
  bestGlide,
  boxAround,
  distance,
  glideMap,
  isInRange,
  latLon,
  windFromColumns,
  type AreaWind,
  type Glide,
  type GlideMap,
  type GlideStart,
  type Pos
} from '@av/pilot';
import { Cache } from '@av/air/cache';
import { fullHour } from '../core/clock.ts';
import { hourOver } from '../core/country.ts';
import { chosen, feed } from '../core/feed.ts';
import { hourAt } from '../core/forecast.ts';
import { glideWing, S } from '../core/state.ts';
import { AROUND, glideStart, reliefAround } from './start.ts';

/** The end of the glide that is dragged. */
type End = 'start' | 'goal';
let dragged: End | null = null;
export const setDragged = (end: End | null): void => {
  dragged = end;
};
export const isDragged = (): boolean => dragged !== null;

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
    at[0].toFixed(1),
    at[1].toFixed(1),
    Math.round(alt),
    goalHeight,
    ratio,
    speed.toFixed(2),
    sink,
    wind !== null,
    isRough
  ].join();
  return maps.of(key, () => glideMap(start), [relief, wind]);
}
const overStart = new Cache<'hour', AreaWind>(1);
/** The wind of the open hour over the whole area, or the one over the start while that is loading or missing. */
function windNow({ at, alt }: GlideStart): AreaWind | null {
  if (S.glide.still) return null;
  const has = (w: AreaWind | null | undefined): w is AreaWind => !!w?.at(at[0], at[1], alt);
  const area = valueOf(feed().winds(fullHour(S.t), boxAround(at, AROUND), chosen()));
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
export const hasRangeWind = (map: GlideMap | null): map is GlideMap => !!map && (S.glide.still || !!map.wind);
/** The range at the open time. Null while the ground is loading. The search is rough while the time is dragged. */
export function reachNow(): GlideMap | null {
  const start = startNow();
  if (!start) return null;
  const wind = windNow(start);
  return searched(wind ? { ...start, wind, isRough: start.isRough || S.scrub } : start);
}

/* ---- the paths ---- */
const keyOf = (goal: Pos): string => goal.map(v => v.toFixed(1)).join();
const lines = new Cache<string, Glide>(200);
/** The best path to a goal in the wind over the area. */
export function lineTo(goal: Pos): Glide | null {
  const calm = calmNow();
  const map = reachNow();
  const line = calm && map && lines.of(keyOf(goal), () => bestGlide(calm, goal, map.wind, () => map), [calm, map]);
  return line && !hasRangeWind(map) ? { ...line, hasWind: false } : line;
}
const paths = new Cache<string, Glide>(200);
/** The best path to a goal at any time, in the forecast along the line to it. */
export function lineAt(goal: Pos, t: number, air: Along): Glide | null {
  const calm = calmNow();
  if (!calm) return null;
  const isRough = calm.isRough || S.scrub;
  const make = (): Glide | null => {
    const wind = S.glide.still ? null : windFromColumns(at => hourOver(air, at, t));
    /* this wind is that on the straight line, so no way around it is better */
    const isWorthwhile = (): boolean => wind !== null && isInRange(calm, goal, wind);
    return bestGlide(calm, goal, wind, () => (isWorthwhile() ? glideMap({ ...calm, wind, isRough }) : null));
  };
  return paths.of([keyOf(goal), t, S.glide.still, isRough].join('|'), make, [calm, air]);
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
