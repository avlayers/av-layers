/** The route, flown in time: every kilometre is checked at the hour you get there. The flying is @av/pilot's; this file gives it the air, the ground and the airspace. */
import { missing, valueOf, type Airspace, type Along, type Reading } from '@av/feed';
import { boxOf, flyRoute, isDark, latLon, type Flight, type Pos, type Relief, type RouteAir } from '@av/pilot';
import { read } from '@av/sky';
import { S } from '../core/state.ts';
import { chosen, clockNow, feed, feedVersion, limitsKey } from '../core/world.ts';

/** How much around a line is loaded, units, and how fine the ground is, m. */
const MARGIN = 60;
const GRID = 90;
export const reliefOf = (points: readonly Pos[]): Reading<Relief> => feed().relief(boxOf(points, MARGIN), GRID);
export const airOf = (points: readonly Pos[]): Reading<Along> => feed().along(points, chosen());
/** What a line waits for before it can be flown. */
export const awaited = (points: readonly Pos[]): Reading<never> | null => missing(reliefOf(points), airOf(points));
/** Airspace around a line; null while nobody knows it. */
export const zonesOf = (points: readonly Pos[]): readonly Airspace[] | null =>
  valueOf(feed().airspace(boxOf(points, MARGIN)));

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
  const { ms } = clockNow();
  const airAt = (at: Pos, t: number): RouteAir | null => {
    const hour = air.near(at)?.at(ms(t));
    const ground = relief.at(...at);
    return hour && ground !== null ? { air: read(hour), ground, dark: isDark(latLon(at), hour.at) } : null;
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
