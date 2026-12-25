/** Rain, storms and climbs: the same on a launch and anywhere in the air. */
import type { Hour } from '@av/sky';
import type { Limits } from '../limits.ts';
import { care, FINE, isOver, no, settle, unchecked, unknown, type Judgement, type Settled } from './judge.ts';

/** mm/h: from when rain counts as showers, and as rain. */
const SHOWERS = 0.15;
const RAIN = 1;

/** Storms, here or around. */
export function stormCheck({ storm, risks }: Pick<Hour, 'storm' | 'risks'>): Judgement {
  if (storm) return no('storm');
  if (risks?.storm === 2) return no('storm-near');
  if (risks?.storm) return care('storm-near');
  if (risks?.grows) return care('storm-grow');
  return storm === null || risks === null ? unchecked('storm-unchecked') : FINE;
}
/** Rain here, and showers that fall out of unstable air close by. */
export function rainCheck({ rain, risks }: Pick<Hour, 'rain' | 'risks'>): Judgement {
  if (risks?.showers) return no('showers');
  if (rain === null) return unknown('missing');
  if (rain >= RAIN) return no('rain');
  return rain > SHOWERS ? care('showers') : FINE;
}
/** Both of them alone, for whoever waits on the ground. */
export const rainCall = (hour: Pick<Hour, 'rain' | 'storm' | 'risks' | 'rough'>): Settled =>
  settle([stormCheck(hour), rainCheck(hour)], hour.rough);
/** Climbs that are more than this pilot wants. */
export function climbCheck(climb: number | null, limits: Limits): Judgement {
  if (climb === null) return unchecked('climb-unchecked');
  return isOver(climb, limits.climb, limits, 'climb') ? care('strong') : FINE;
}
