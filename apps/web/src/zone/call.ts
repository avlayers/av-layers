/** Does the lift of an hour reach into the airspace? And the same question for every hour on the bar. */
import { mapReading, valueOf, type Reading } from '@av/feed';
import { binds, closedDeck, isClosed, latLon, roomOver, type Verdict } from '@av/pilot';
import { read, RULES, type Hour } from '@av/sky';
import { NO_BAR, skyOf, tallFor, type Bar, type Bars } from '../core/bar.ts';
import { ownHours } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { weekOf } from '../core/world.ts';
import { cutNow, zoneIn, type Cut } from './cut.ts';

const hourAt = (t: number): Hour | null => (S.zone && valueOf(weekOf(latLon(S.zone.at)))?.at(t)) ?? null;
export interface Lift {
  /** Top of the lift, or of the cloud that ends it, m above the sea; null where nothing rises. */
  readonly top: number | null;
  readonly climb: number;
}
/** The lift over the middle of the cut; null where nobody knows it. */
export function liftAt(t: number): Lift | null {
  const { climb = null, top = null, base = null } = hourAt(t)?.lift ?? {};
  if (climb === null) return null;
  if (climb < RULES.climbMin) return { top: null, climb };
  return top === null ? null : { top: Math.min(top, base ?? Infinity), climb };
}
/** A zone that starts this near the ground is entered at take-off, and lift this near below one carries into it, m. */
const AT_GROUND = 150;
const NEAR = 100;
/** Green: this hour's lift stays below it. Amber: lift reaches it, or it starts at the ground. Red: closed. Grey: nobody knows the lift. */
export function verdictAt(cut: Cut, t: number): Verdict {
  const one = zoneIn(cut);
  if (!one) return 'ok';
  const { zone, pieces } = one;
  if (!binds(zone)) return 'ok';
  if (isClosed(zone)) return 'no';
  const places = pieces.flat();
  const floors = places.map(({ ground }) => roomOver(zone, ground)[0]);
  if (places.some(({ ground }, i) => floors[i]! <= ground + AT_GROUND)) return 'care';
  const lift = liftAt(t);
  if (!lift) return 'unknown';
  return lift.top !== null && lift.top > Math.min(...floors) - NEAR ? 'care' : 'ok';
}

function barAt(cut: Cut, t: number): Bar {
  const hour = hourAt(t);
  if (!hour) return NO_BAR;
  const verdict = verdictAt(cut, t);
  if (verdict === 'unknown') return NO_BAR;
  const { ground } = cut.middle;
  const isFree = verdict === 'ok';
  return {
    verdict,
    soft: hour.outlook,
    height: verdict === 'no' ? 0 : tallFor((liftAt(t)?.top ?? ground) - ground),
    sky: skyOf({ storm: hour.storm, rain: hour.rain, deck: closedDeck(read(hour)) }),
    sign: isFree ? null : 'air',
    name: isFree ? '' : 'Airspace'
  };
}
function barsOn(day: number): Reading<Bars> {
  return mapReading(cutNow(), cut => HOURS.map(hour => barAt(cut, day * 24 + hour)));
}
ownHours('zone', barsOn);
