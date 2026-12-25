/** The bar of time over a glide: this line, flown again with the wind of every hour. Height in hand is the height of the hill. */
import { LOADING, ready, type Reading } from '@av/feed';
import { glideAgain, latLon, type GlideMap } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { barFrom, GLIDE_DOWN, skyIn, SOON_BAR, type Bar, type Bars } from '../core/bar.ts';
import { launchBars, ownHours } from '../core/bars.ts';
import { HOURS } from '../core/time.ts';
import { hourAt, limitsKey } from '../core/world.ts';
import { glideNow, judgeLine, startCall, windOn, type GlideNow } from './model.ts';
import { glideStart } from './start.ts';

/** Arriving with this much makes a full hill, m. */
const FULL = 900;
const heightOf = (arrive: number): number => mix(GLIDE_DOWN, 1, Math.sqrt(clamp(arrive / FULL)));

/** The same line in the wind of another hour, through the airspace it meets there. */
function barAt(now: GlideNow, t: number): Bar {
  const { start, map, goal, line } = now;
  const wind = windOn(start, t);
  if (wind === undefined) return SOON_BAR;
  const flown = line && glideAgain(map, line, wind ?? map.wind);
  const call = startCall(start, t);
  const said = goal ? judgeLine(flown, now, wind !== null, call).said : call;
  return barFrom(said, flown ? heightOf(flown.arrive) : GLIDE_DOWN, skyIn(hourAt(latLon(start.at), t) ?? null));
}
/** A new map of the reach comes with every change of the start, the wing, the hour or the forecast. */
const made = new WeakMap<GlideMap, Map<string, Bars>>();
function barsOn(day: number): Reading<Bars> {
  const now = glideNow();
  if (!now) return LOADING;
  const { goal, map, start } = now;
  /* nowhere to land yet: the launch speaks */
  if (!goal && start.spot) return ready(launchBars(start.spot, day));
  const own = made.get(map) ?? new Map<string, Bars>();
  made.set(map, own);
  const key = [day, goal?.join(), limitsKey()].join('|');
  const bars = own.get(key) ?? HOURS.map(hour => barAt(now, day * 24 + hour));
  own.set(key, bars);
  return ready(bars);
}
ownHours('glide', barsOn, () => glideStart() !== null);
