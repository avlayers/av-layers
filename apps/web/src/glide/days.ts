/** The hours of a glide on the time bar: the same path in the wind of every hour. The height at the goal is the height of the bar. */
import { LOADING, ready, type Reading } from '@av/feed';
import { glideInWind, latLon } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { clamp, mix } from '@av/sky/math';
import { assess } from '../core/assessment.ts';
import { barFrom, barOf, GLIDE_DOWN, skyIn, SOON_BAR, type Bar, type Bars } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { hourAt } from '../core/forecast.ts';
import { limitsKey } from '../core/limits.ts';
import { dayHours } from '../core/time.ts';
import { glideNow, judgeLine, startCall, windOn, type GlideNow } from './model.ts';
import { glideStart, type Start } from './start.ts';

/** Height at the goal of a full bar, m. */
const FULL = 900;
const heightOf = (arrive: number): number => mix(GLIDE_DOWN, 1, Math.sqrt(clamp(arrive / FULL)));

/** Without a goal the bars are those of the start, at a launch with its lift. */
function startBar(start: Start, t: number): Bar {
  const { at, spot } = start;
  const call = startCall(start, t);
  if (spot) return barOf(call, assess(spot, t).facts, spot.alt);
  return barFrom(call, GLIDE_DOWN, skyIn(hourAt(latLon(at), t) ?? null));
}
function barAt(now: GlideNow, t: number): Bar {
  const { start, map, goal, line } = now;
  if (!goal) return startBar(start, t);
  const wind = windOn(start, t);
  if (wind === undefined) return SOON_BAR;
  const flown = line && glideInWind(map, line, wind ?? map.wind);
  const call = judgeLine(flown, goal, t, now);
  return barFrom(call, flown ? heightOf(flown.arrivalHeight) : GLIDE_DOWN, skyIn(hourAt(latLon(start.at), t) ?? null));
}
const days = new Cache<string, Bars>(14);
function barsOn(day: number): Reading<Bars> {
  const now = glideNow();
  if (!now) return LOADING;
  const { goal, map } = now;
  /* the reach is a new object after every change of the start, the wing, the hour or the forecast */
  const make = (): Bars => dayHours().map(hour => barAt(now, day * 24 + hour));
  return ready(days.of([day, goal?.join(), limitsKey()].join('|'), make, [map]));
}
provideBars('glide', { bars: barsOn, has: () => glideStart() !== null });
