/** Checks for the launch itself, daylight, storms, rain and climb rates. */
import { isWet, type Hour } from '@av/sky';
import type { Spot } from '../facts.ts';
import type { Limits } from '../limits.ts';
import { care, FINE, isOver, no, settle, unchecked, unknown, type Judgement, type Settled } from './judge.ts';

/** Null for an open launch. */
export function siteCheck({ closed }: Pick<Spot, 'closed'>): Judgement | null {
  if (closed === null) return unknown('unlisted');
  return closed ? no('closed') : null;
}
export const lightCheck = (dark: boolean): Judgement => (dark ? no('dark') : FINE);

/** Rain is a no from this rate on, mm/h. Both are compared with one decimal, as on the screen. */
const RAIN = 1;
const tenths = (rate: number): number => Math.round(rate * 10);
/** Storms here and nearby. */
export function stormCheck({ storm, risks }: Pick<Hour, 'storm' | 'risks'>): Judgement {
  if (storm) return no('storm');
  if (risks?.storm === 2) return no('storm-near');
  if (risks?.storm) return care('storm-near');
  if (risks?.grows) return care('storm-grow');
  return storm === null || (risks?.storm ?? null) === null ? unchecked('storm-unchecked') : FINE;
}
/** Rain here, and showers from unstable air nearby. */
export function rainCheck({ rain, risks }: Pick<Hour, 'rain' | 'risks'>): Judgement {
  if (risks?.showers) return no('showers');
  if (rain === null) return unknown('missing');
  if (tenths(rain) >= tenths(RAIN)) return no('rain');
  return isWet(rain) ? care('showers') : FINE;
}
/** Storms and rain alone, for a driver on the ground. */
export const rainCall = (hour: Pick<Hour, 'rain' | 'storm' | 'risks' | 'rough'>): Settled =>
  settle([stormCheck(hour), rainCheck(hour)], hour.rough);
/** Climb rates over the limit of the pilot. */
export function climbCheck(climb: number | null, limits: Limits): Judgement {
  if (climb === null) return unchecked('climb-unchecked');
  return isOver(climb, limits.climb, limits, 'climb') ? care('strong') : FINE;
}
