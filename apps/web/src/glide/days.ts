/** The hours of a glide on the time bar: the same path in the wind of every hour. The height at the goal is the height of the bar. */
import { LOADING, ready, type Reading } from '@av/feed';
import { glideInWind, latLon, type GlideMap } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { barFrom, GLIDE_DOWN, skyIn, SOON_BAR, type Bar, type Bars } from '../core/bar.ts';
import { launchBars, provideBars } from '../core/bars.ts';
import { hourAt } from '../core/forecast.ts';
import { limitsKey } from '../core/limits.ts';
import { HOURS } from '../core/time.ts';
import { glideNow, judgeLine, startCall, windOn, type GlideNow } from './model.ts';
import { glideStart } from './start.ts';

/** Height at the goal of a full bar, m. */
const FULL = 900;
const heightOf = (arrive: number): number => mix(GLIDE_DOWN, 1, Math.sqrt(clamp(arrive / FULL)));

function barAt(now: GlideNow, t: number): Bar {
  const { start, map, goal, line } = now;
  const wind = windOn(start, t);
  if (wind === undefined) return SOON_BAR;
  const flown = line && glideInWind(map, line, wind ?? map.wind);
  const call = startCall(start, t);
  const said = goal ? judgeLine(flown, now, wind !== null, call).call : call;
  return barFrom(said, flown ? heightOf(flown.arrivalHeight) : GLIDE_DOWN, skyIn(hourAt(latLon(start.at), t) ?? null));
}
/** The reach is a new object after every change of the start, the wing, the hour or the forecast. */
const made = new WeakMap<GlideMap, Map<string, Bars>>();
function barsOn(day: number): Reading<Bars> {
  const now = glideNow();
  if (!now) return LOADING;
  const { goal, map, start } = now;
  /* without a goal the hours are those of the launch */
  if (!goal && start.spot) return ready(launchBars(start.spot, day));
  const own = made.get(map) ?? new Map<string, Bars>();
  made.set(map, own);
  const key = [day, goal?.join(), limitsKey()].join('|');
  const bars = own.get(key) ?? HOURS.map(hour => barAt(now, day * 24 + hour));
  own.set(key, bars);
  return ready(bars);
}
provideBars('glide', barsOn, () => glideStart() !== null);
