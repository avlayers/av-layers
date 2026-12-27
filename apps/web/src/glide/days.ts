/** The hours of a glide on the time bar: its verdict, and the lift at its start. */
import { LOADING, missing } from '@av/feed';
import { latLon } from '@av/pilot';
import { factsAt } from '../core/assessment.ts';
import { barOf, NO_BAR, type Bar } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { flightBars } from '../core/flightbars.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { glideAt, glideKey, glideNow } from './model.ts';
import { isDragged } from './search.ts';
import { glideGround, glideStart } from './start.ts';

function barOfGlide(glide: ReturnType<typeof glideAt>, t: number): Bar {
  const start = glideStart();
  return start && glide ? barOf(glide, factsAt(start.at, start.ground, t), start.ground) : NO_BAR;
}
const days = flightBars({
  /* the forecast along a line has all details on the open day only */
  keyOf: () => [glideKey(), dayOf(S.t)].join('|'),
  barAt: t => barOfGlide(glideAt(t), t),
  awaited: () => (glideNow() ? null : (missing(glideGround() ?? LOADING) ?? LOADING)),
  isDragged
});
provideBars('glide', {
  bars: days.on,
  name: () => glideStart()?.spot?.name ?? 'Glide',
  place: () => {
    const start = glideStart();
    return start && latLon(start.at);
  },
  now: () => barOfGlide(glideNow(), S.t),
  has: () => glideStart() !== null
});
