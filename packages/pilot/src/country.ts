/** The country below a flight, and the air over it. */
import type { AirAt } from './facts.ts';
import type { Pos } from './geo.ts';

/** Longest stretch represented by one weather sample on a route or glide. */
export const WEATHER_STEP_M = 900;

export interface Country {
  /** m above the sea; null if it is not known. */
  readonly groundAt: (at: Pos) => number | null;
  /** Air at the place, hour and distance from the start of the route. Null if unknown. */
  readonly airAt: (at: Pos, t: number, metres: number) => AirAt | null;
}
