/** The route, flown in time: every kilometre is checked at the hour you get there. The flying is @av/pilot's; this file gives it the air, the ground and the airspace. */
import { missing, valueOf, type Airspace, type Along, type Reading } from '@av/feed';
import { boxOf, flyRoute, latLon, range, windOver, type Flight, type Pos, type Relief, type RouteAir } from '@av/pilot';
import type { Hour } from '@av/sky';
import { vector } from '@av/sky/math';
import { solarPosition } from '@av/solar';
import { S } from '../core/state.ts';
import { chosen, feed, feedVersion, limitsKey } from '../core/world.ts';

/** How much around a line is loaded, units, and how fine the ground is, m. */
const MARGIN = 60;
const GRID = 90;
export const reliefOf = (points: readonly Pos[]): Reading<Relief> => feed().relief(boxOf(points, MARGIN), GRID);
export const airOf = (points: readonly Pos[]): Reading<Along> => feed().along(points, chosen());
/** What a line waits for before it can be flown. */
export const awaited = (points: readonly Pos[]): Reading<never> | null => missing(reliefOf(points), airOf(points));
/** What a pilot flies through; a notice changes nothing. */
export const zonesOf = (points: readonly Pos[]): readonly Airspace[] =>
  (valueOf(feed().airspace(boxOf(points, MARGIN))) ?? []).filter(({ kind }) => kind !== 'notice');

/** Legal light ends this far under the horizon, degrees. */
const TWILIGHT = -6;
type Air = Omit<RouteAir, 'ground' | 'floor'>;
const airs = new WeakMap<Hour, Air>();
function airIn(hour: Hour, at: Pos): Air {
  const held = airs.get(hour);
  if (held) return held;
  const { lat, lon } = latLon(at);
  const { rain, storm, risks, lift } = hour;
  const made: Air = {
    top: lift.top,
    climb: lift.climb,
    base: lift.base,
    rain,
    storm,
    risks,
    dark: !solarPosition(lat, lon, hour.at, TWILIGHT).isDaylight,
    wind(z) {
      const blow = windOver(hour, z);
      return blow && vector(blow);
    }
  };
  airs.set(hour, made);
  return made;
}

/** The valley floor is looked for this far around a place, m, and kept for squares of this many units. */
const FLOOR_M = 2500;
const FLOOR_SQUARE = 8;
const MOST_FLOORS = 4000;
const floors = new Map<string, number>();
function floorAt(relief: Relief, at: Pos, ground: number): number {
  const key = at.map(v => Math.round(v / FLOOR_SQUARE)).join();
  const held = floors.get(key);
  if (held !== undefined) return held;
  const low = range(relief, at, FLOOR_M)?.low;
  if (low === undefined) return ground;
  if (floors.size > MOST_FLOORS) floors.clear();
  floors.set(key, low);
  return low;
}

/** A line as a part of a key: a tenth of a unit is 7 m. */
export const lineKey = (points: readonly Pos[]): string => points.map(at => at.map(v => v.toFixed(1)).join()).join(';');
const MOST_FLIGHTS = 500;
const flights = new Map<string, Flight>();
/** A line flown from an hour on. null while the ground or the forecast is on its way, or where there is none. */
export function flight(points: readonly Pos[], start: number, speed = S.route.speed): Flight | null {
  if (points.length < 2) return null;
  const { overGround } = S.route;
  const way = [lineKey(points), start.toFixed(2), speed.toFixed(2), overGround];
  const key = [...way, S.model, limitsKey(), feedVersion()].join('|');
  const held = flights.get(key);
  if (held) return held;
  const relief = valueOf(reliefOf(points));
  const air = valueOf(airOf(points));
  if (!relief || !air) return null;
  const airAt = (at: Pos, t: number): RouteAir | null => {
    const hour = air.near(at)?.at(t);
    const ground = relief.at(...at);
    return hour && ground !== null ? { ...airIn(hour, at), ground, floor: floorAt(relief, at, ground) } : null;
  };
  const made = flyRoute(points, start, { speed, overGround, limits: S.limits, zones: zonesOf(points) }, airAt);
  if (flights.size > MOST_FLIGHTS) flights.clear();
  flights.set(key, made);
  return made;
}
/** The route on the screen from the hour on the screen. */
export const routeNow = (): Flight | null => flight(S.route.points, S.t);
/** Hour of the landing. */
export const landsAt = ({ times }: Flight): number => times.at(-1)!;
