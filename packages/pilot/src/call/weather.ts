/** Rain and storms: the same for a launch and for a stretch of a route. */
import type { Hour } from '@av/sky';
import { care, FINE, no, unknown, type Judgement } from './judge.ts';

/** mm/h: from when rain counts as showers, and as rain. */
const SHOWERS = 0.15;
const RAIN = 1;

/** Storms, here or around. */
export function stormCheck({ storm, risks }: Pick<Hour, 'storm' | 'risks'>): Judgement {
  if (storm) return no('storm');
  if (risks?.storm === 2) return no('storm-near');
  if (risks?.storm) return care('storm-near');
  if (risks?.grows) return care('storm-grow');
  return storm === null || risks === null ? unknown('storm-unchecked') : FINE;
}
/** Rain here, and showers that fall out of unstable air close by. */
export function rainCheck({ rain, risks }: Pick<Hour, 'rain' | 'risks'>): Judgement {
  if (risks?.showers) return no('showers');
  if (rain === null) return unknown('missing');
  if (rain >= RAIN) return no('rain');
  return rain > SHOWERS ? care('showers') : FINE;
}
