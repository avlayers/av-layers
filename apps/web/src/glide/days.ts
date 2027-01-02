/** The hours of a glide on the time bar: its verdict, and the lift at its start. */
import { LOADING, missing } from '@av/feed';
import { latLon } from '@av/pilot';
import { barOf, dayOf, factsAt, flightBars, NO_BAR, provideBars, S, type Bar } from '@av/state';
import { glideAt, glideKey, glideNow } from './model.ts';
import { isDialing, isDragged } from './search.ts';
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
  isDragged: () => isDragged() || isDialing()
});
provideBars('glide', {
  bars: days.on,
  name: () => glideStart()?.spot?.name || 'Glide',
  place: () => {
    const start = glideStart();
    return start && latLon(start.at);
  },
  now: () => barOfGlide(glideNow(), S.t),
  has: () => glideStart() !== null
});
