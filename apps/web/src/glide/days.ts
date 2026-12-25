/** The bar of time over a glide: this line, flown again with the wind of every hour. Height in hand is the height of the hill. */
import { LOADING, ready, type Reading } from '@av/feed';
import { glideAgain, latLon } from '@av/pilot';
import { clamp, mix } from '@av/sky/math';
import { GLIDE_DOWN, NO_BAR, skyOf, SOON_BAR, type Bar, type Bars } from '../core/bar.ts';
import { launchBars, ownHours } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { look, weekOf } from '../core/world.ts';
import { glideGoal, glideNow, isSoft, judgeLine, reasonOf, windOn, type GlideNow, type Judged } from './model.ts';
import { glideStart } from './start.ts';

/** Arriving with this much makes a full hill, m. */
const FULL = 900;
const heightOf = (arrive: number): number => mix(GLIDE_DOWN, 1, Math.sqrt(clamp(arrive / FULL)));

/** Sign and name of what a glide is judged by: its height, unless there is more. */
function signOf(said: Judged['said']): Pick<Bar, 'sign' | 'name'> {
  const { icon, name } = reasonOf(said) ?? { icon: said.verdict === 'ok' ? null : 'sink', name: '' };
  return { sign: icon, name };
}
/** The same line in the wind of another hour, through the airspace it meets there. */
function barAt({ start, map, line, zones, hasAllZones }: GlideNow, t: number): Bar {
  const launch = start.spot && look(start.spot, t);
  const call = launch?.call ?? null;
  const wind = windOn(start, t);
  if (call?.waiting || wind === undefined) return SOON_BAR;
  const flown = line && glideAgain(map, line, wind ?? map.wind);
  const { said } = judgeLine(flown, zones, wind !== null, call);
  const { verdict } = said;
  if (verdict === 'unknown') return NO_BAR;
  return {
    verdict,
    soft: isSoft(start, t, hasAllZones),
    height: verdict === 'no' || !flown ? 0 : heightOf(flown.arrive),
    sky: skyOf(launch && launch.facts),
    ...signOf(said)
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
