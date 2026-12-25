/** Does the lift of an hour reach into the airspace? And the same question for every hour on the bar. */
import { LOADING, ready, valueOf, type Reading } from '@av/feed';
import { closedDeck, latLon, type Verdict } from '@av/pilot';
import { read, RULES, type Hour } from '@av/sky';
import { NO_BAR, skyOf, tallFor, type Bar, type Bars } from '../core/bar.ts';
import { ownHours } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { weekOf } from '../core/world.ts';
import { cutNow, zoneIn, type Cut } from './cut.ts';

const hourAt = (t: number): Hour | null => (S.zone && valueOf(weekOf(latLon(S.zone.at)))?.at(t)) ?? null;
/** Top of the lift over the middle of the cut, or of the cloud that ends it; null where nothing rises. */
export function liftAt(t: number): { readonly top: number | null; readonly climb: number } {
  const { climb = null, top = null, base = null } = hourAt(t)?.lift ?? {};
  if (climb === null || climb < RULES.climbMin) return { top: null, climb: climb ?? 0 };
  return { top: top === null ? null : Math.min(top, base ?? Infinity), climb };
}
/** A zone that starts this near the ground is entered at take-off, and lift this near below one carries into it, m. */
const AT_GROUND = 150;
const NEAR = 100;
/** Green: this hour's lift stays below it. Amber: lift reaches it, or it starts at the ground. Red: closed. */
export function verdictAt(cut: Cut, t: number): Verdict {
  const one = zoneIn(cut);
  if (!one) return 'ok';
  const { zone, spans } = one;
  if (zone.kind === 'nogo') return 'no';
  const under = cut.points.filter(({ metres }) => spans.some(([from, to]) => metres >= from && metres <= to));
  const lowest = Math.min(...under.map(({ ground }) => ground));
  if (zone.low <= lowest + AT_GROUND) return 'care';
  const { top } = liftAt(t);
  return top !== null && top > zone.low - NEAR ? 'care' : 'ok';
}

function barAt(cut: Cut, t: number): Bar {
  const hour = hourAt(t);
  if (!hour) return NO_BAR;
  const verdict = verdictAt(cut, t);
  const { ground } = cut.middle;
  const isFree = verdict === 'ok';
  return {
    verdict,
    soft: hour.outlook,
    height: verdict === 'no' ? 0 : tallFor((liftAt(t).top ?? ground) - ground),
    sky: skyOf({ storm: hour.storm, rain: hour.rain, deck: closedDeck(read(hour)) }),
    sign: isFree ? null : 'air',
    name: isFree ? '' : 'Airspace'
  };
}
function barsOn(day: number): Reading<Bars> {
  const cut = cutNow();
  return cut ? ready(HOURS.map(hour => barAt(cut, day * 24 + hour))) : LOADING;
}
ownHours('zone', barsOn);
