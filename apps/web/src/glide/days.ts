/** The bar of time over a glide: this line, flown again with the wind of every hour. Height in hand is the height of the hill. */
import { LOADING, ready, type Reading } from '@av/feed';
import { glideAgain, glideCall, latLon, type Glide } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { GLIDE_DOWN, NO_BAR, skyOf, SOON_BAR, type Bar, type Bars } from '../core/bar.ts';
import { launchBars, ownHours } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { look, weekOf } from '../core/world.ts';
import { glideGoal, glideNow, hasWind, reasonOf, shutBy, windOf, type GlideNow } from './model.ts';
import { glideStart } from './start.ts';

/** Arriving with this much makes a full hill, m. */
const FULL = 900;
const heightOf = (arrive: number): number => mix(GLIDE_DOWN, 1, Math.sqrt(clamp(arrive / FULL)));

/** The same line in the wind of another hour. */
function flyAgain({ start, map, line }: GlideNow, t: number): Glide | null {
  const flown = line && glideAgain(map, line, windOf(start.at, t));
  return flown && { ...line, ok: line.ok && flown.ok, arrive: flown.arrive };
}
function barAt(now: GlideNow, t: number): Bar {
  const { spot, at } = now.start;
  const launch = spot && look(spot, t);
  const isWindKnown = hasWind(at, t);
  if (launch?.call.waiting || isWindKnown === undefined) return SOON_BAR;
  if (!isWindKnown) return NO_BAR;
  const line = flyAgain(now, t);
  const said = glideCall(line, S.glide.spare, shutBy(now.zone), launch?.call ?? null);
  const { verdict } = said;
  if (verdict === 'unknown') return NO_BAR;
  const { icon = verdict === 'ok' ? null : 'sink', name = '' } = reasonOf(said) ?? {};
  return {
    verdict,
    soft: launch?.call.soft ?? false,
    height: verdict === 'no' || !line ? 0 : heightOf(line.arrive),
    sky: skyOf(launch?.facts ?? null),
    sign: icon,
    name
  };
}
function barsOn(day: number): Reading<Bars> {
  const now = glideNow();
  if (!now) return LOADING;
  const { spot, at } = now.start;
  const week = weekOf(latLon(at));
  if (week.state !== 'ready' && !S.glide.still) return week;
  /* nowhere to land yet: the launch speaks */
  if (!now.goal && spot) return ready(launchBars(spot, day));
  return ready(HOURS.map(hour => barAt(now, day * 24 + hour)));
}
ownHours('glide', barsOn, () => glideGoal() !== null || glideStart()?.spot != null);
