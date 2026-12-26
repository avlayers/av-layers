/** The searches from the start of the open glide: the range over the map, and the best path to a goal at any time. */
import { valueOf, type Along } from '@av/feed';
import {
  bestGlide,
  boxAround,
  distance,
  glideMap,
  latLon,
  windFromColumns,
  type AreaWind,
  type Glide,
  type GlideMap,
  type GlideStart,
  type Pos
} from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { minBy } from '@av/sky/math';
import { fullHour } from '../core/clock.ts';
import { hourOver } from '../core/country.ts';
import { chosen, feed } from '../core/feed.ts';
import { hourAt } from '../core/forecast.ts';
import { glideWing, S } from '../core/state.ts';
import { AROUND, fieldsAround, glideStart, ownLanding, reliefAround, type Start } from './start.ts';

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
  const { goalHeight } = S.glide;
  return { relief, at, alt, goalHeight, wing: glideWing(S), wind: null, isRough: dragged === 'start' };
}
const maps = new Cache<string, GlideMap>(15);
function searched(start: GlideStart): GlideMap | null {
  const { relief, at, alt, goalHeight, wing, wind, isRough } = start;
  const { ratio, speed, sink } = wing;
  const place = [...at.map(v => v.toFixed(1)), Math.round(alt), goalHeight];
  const key = [...place, ratio, speed.toFixed(2), sink, wind !== null, isRough].join();
  return maps.of(key, () => glideMap(start), [relief, wind]);
}
const overStart = new Cache<'hour', AreaWind>(1);
/** The wind of the open hour over the whole area, or the one over the start while that is loading or missing. */
function windNow({ at }: GlideStart): AreaWind | null {
  if (S.glide.still) return null;
  const area = valueOf(feed().winds(fullHour(S.t), boxAround(at, AROUND), chosen()));
  if (area) return area;
  const hour = hourAt(latLon(at), S.t);
  return hour ? overStart.of('hour', () => windFromColumns(() => hour), [hour]) : null;
}
function calmNow(): GlideMap | null {
  const start = startNow();
  return start && searched(start);
}
/** The range at the open time. Null while the ground is loading. The search is rough while the time is dragged. */
export function reachNow(): GlideMap | null {
  const start = startNow();
  const wind = start && windNow(start);
  if (!start || !wind) return start && searched(start);
  return searched({ ...start, wind, isRough: start.isRough || S.scrub });
}

/* ---- the paths ---- */
const keyOf = (goal: Pos): string => goal.map(v => v.toFixed(1)).join();
const lines = new Cache<string, Glide>(200);
/** The best path to a landing field in the wind over the area. */
export function lineTo(goal: Pos): Glide | null {
  const calm = calmNow();
  const map = reachNow();
  return calm && map && lines.of(keyOf(goal), () => bestGlide(calm, goal, map.wind, () => map), [calm, map]);
}
const paths = new Cache<string, Glide>(200);
/** The best path to a goal at any time, in the forecast along the line to it. */
export function lineAt(goal: Pos, t: number, air: Along): Glide | null {
  const calm = calmNow();
  if (!calm) return null;
  const isRough = calm.isRough || S.scrub;
  const make = (): Glide | null => {
    const wind = S.glide.still ? null : windFromColumns(at => hourOver(air, at, t));
    return bestGlide(calm, goal, wind, () => glideMap({ ...calm, wind, isRough }));
  };
  return paths.of([keyOf(goal), t, S.glide.still, isRough].join('|'), make, [calm, air]);
}

/* ---- the goal ---- */
/** A place this close to the start is not a goal, m. */
const AT_START_M = 100;
const isAway = (start: Start | null, at: Pos): boolean => !start || distance(at, start.at) > AT_START_M;
/** The goal: the tapped place, else the landing of the launch, else the field with the greatest arrival height. */
export function glideGoal(): Pos | null {
  const start = glideStart();
  const goal = [S.glide.goal, start && ownLanding(start)].find(at => at && isAway(start, at));
  if (goal) return goal;
  const fields = (valueOf(fieldsAround()) ?? []).flatMap(({ at }) => {
    const line = isAway(start, at) ? lineTo(at) : null;
    return line?.ok ? [{ at, height: line.arrivalHeight }] : [];
  });
  return minBy(fields, ({ height }) => -height)?.at ?? null;
}
