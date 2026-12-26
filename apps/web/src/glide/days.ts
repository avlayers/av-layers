/** The hours of a glide on the time bar. The height at the goal is the height of the bar, or without a goal the lift at the launch. */
import { LOADING } from '@av/feed';
import { latLon } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { assess } from '../core/assessment.ts';
import { barFrom, barOf, GLIDE_DOWN, NO_BAR, skyIn, type Bar } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { flightBars } from '../core/flightbars.ts';
import { hourAt } from '../core/forecast.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { glideAt, glideKey, glideNow } from './model.ts';
import { isDragged } from './search.ts';
import { glideStart } from './start.ts';

/** Height at the goal of a full bar, m. */
const FULL = 900;
const heightOf = (arrive: number): number => mix(GLIDE_DOWN, 1, Math.sqrt(clamp(arrive / FULL)));

function barOfGlide(glide: ReturnType<typeof glideAt>, t: number): Bar {
  const start = glideStart();
  if (!start || !glide) return NO_BAR;
  const { goal, line, ...call } = glide;
  if (!goal && start.spot) return barOf(call, assess(start.spot, t).facts, start.spot.alt);
  return barFrom(call, line ? heightOf(line.arrivalHeight) : GLIDE_DOWN, skyIn(hourAt(latLon(start.at), t) ?? null));
}
const days = flightBars({
  /* the forecast along a line has all details on the open day only */
  keyOf: () => [glideKey(), dayOf(S.t)].join('|'),
  barAt: t => barOfGlide(glideAt(t), t),
  awaited: () => (glideNow() ? null : LOADING),
  isDragged
});
provideBars('glide', { bars: days.on, now: () => barOfGlide(glideNow(), S.t), has: () => glideStart() !== null });
