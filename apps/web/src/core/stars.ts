/** Lift, height and wind in one: 0 to 4 stars. */
import type { Spot } from '@av/pilot';
import { isStormy } from '@av/sky';
import { clamp } from '@av/sky/math';
import type { Look } from './world.ts';

/** A climb and a height above launch that make a perfect day, m/s and m, and how much each counts. */
const PERFECT = { climb: 3.3, room: 1900 };
const WEIGHT = { climb: 0.55, room: 0.45 };
const STARS = 4.5;
/** Taken off for wind up there from 32 km/h, for rain, and for an hour that is a no. */
const WINDY = { from: 8.9, less: 1.6 };
const WET = { from: 0.3, less: 2 };
const NOT_ON = 0.4;
export function starsOf({ call, facts }: Look, { alt }: Spot): number {
  if (!facts || facts.dark || isStormy(facts.storm)) return 0;
  const climb = Math.min(1, (facts.climb ?? 0) / PERFECT.climb);
  const room = clamp(((facts.top ?? alt) - alt) / PERFECT.room);
  const less =
    ((facts.aloft?.speed ?? 0) > WINDY.from ? WINDY.less : 0) +
    ((facts.rain ?? 0) > WET.from ? WET.less : 0) +
    (call.verdict === 'no' ? NOT_ON : 0);
  return clamp(Math.round((climb * WEIGHT.climb + room * WEIGHT.room) * STARS - less), 0, 4);
}
