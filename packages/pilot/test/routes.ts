/** Routes over level ground: one in the Stubai valley and back, and one to the east. */
import { read, type Hour } from '@av/air';
import type { Settled } from '../src/call/index.ts';
import type { Country } from '../src/country.ts';
import type { AirAt } from '../src/facts.ts';
import { step, type Pos } from '../src/geo.ts';
import { DEFAULT_LIMITS, DEFAULT_WING, kmh } from '../src/limits.ts';
import { flyRoute, type Flight, type RouteOptions } from '../src/route/index.ts';
import { inWords, noon } from './noon.ts';
import { KREUZJOCH, NEDER } from './zones.ts';

export const GROUND = 1200;
export const over = (hour: Hour = noon({ speed: 0 }), change: Partial<AirAt> = {}): AirAt => ({
  air: read(hour),
  light: 'day',
  ...change
});
/** An hour with different lift, m above the sea and m/s. */
export const lift = (top: number | null, climb: number | null): Hour =>
  noon({ speed: 0, lift: { ...noon().lift, top, climb } });

export type Weather = AirAt | null | Country['airAt'];
/** The same air everywhere, or the air of a function, over level ground unless a test has its own. */
export const country = (weather: Weather, groundAt: Country['groundAt'] = () => GROUND): Country => ({
  groundAt,
  airAt: typeof weather === 'function' ? weather : () => weather
});
export const FIRM: Settled = { verdict: 'ok', reason: null, soft: false };
export const options: RouteOptions = {
  speed: kmh(24),
  overGround: false,
  wing: DEFAULT_WING,
  limits: DEFAULT_LIMITS,
  zones: [],
  hasAllZones: true,
  launch: FIRM
};
/** There and back. */
const LINE = [KREUZJOCH, NEDER, KREUZJOCH] as const;
type Changes = Partial<RouteOptions>;
export const fly = (weather: Weather, change: Changes = {}, groundAt?: Country['groundAt']): Flight =>
  flyRoute(LINE, 11, { ...options, ...change }, country(weather, groundAt));
export const say = (weather: Weather, change?: Changes, groundAt?: Country['groundAt']): string =>
  inWords(fly(weather, change, groundAt));

/** The greatest height of a climb in the lift of `noon`, 100 m below its top, m above the sea. */
export const HIGHEST = noon().lift.top! - 100;
/** With legs of these lengths, km. */
export function routeEast(legs: readonly number[]): { readonly flown: Flight; readonly points: readonly Pos[] } {
  const points = legs.reduce<Pos[]>((all, km) => [...all, step(all.at(-1)!, 90, km * 1000)], [KREUZJOCH]);
  return { points, flown: flyRoute(points, 13, { ...options, overGround: true }, country(over())) };
}
