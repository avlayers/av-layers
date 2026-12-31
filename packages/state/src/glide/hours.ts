/** The hours of a glide on the time bar: its verdict, and the lift at its start. */
import { LOADING, missing } from '@av/feed';
import { barOf, NO_BAR, type Bar } from '../bar.ts';
import { dayOf } from '../time.ts';
import { factsAt } from '../assessment.ts';
import { flightBars } from '../flightbars.ts';
import { S } from '../state.ts';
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
export const glideBars = days.on;
export const glideBarNow = (): Bar => barOfGlide(glideNow(), S.t);
