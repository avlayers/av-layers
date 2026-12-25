/** Can one fly here in this hour, and does its lift reach into the airspace? And the same question for every hour on the bar. */
import { mapReading, type Reading } from '@av/feed';
import { binds, isClosed, latLon, meetsGround, NO_CALL, roomOver, settle, type Reason, type Settled } from '@av/pilot';
import { read, rises, type Hour } from '@av/sky';
import { barFrom, skyIn, tallFor, type Bar, type Bars } from '../core/bar.ts';
import { ownHours } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { airCallAt, hourAt } from '../core/world.ts';
import { cutNow, zoneIn, type Cut } from './cut.ts';

const hourHere = (t: number): Hour | null => (S.zone && hourAt(latLon(S.zone.at), t)) ?? null;
export interface Lift {
  /** Where it ends, m above the sea: at its top, or under the cloud that closes the sky. null where nothing rises. */
  readonly top: number | null;
  readonly climb: number;
}
/** The lift over the middle of the cut; null where nobody knows it. */
export function liftAt(t: number): Lift | null {
  const hour = hourHere(t);
  const { climb = null, top = null } = hour?.lift ?? {};
  if (!hour || climb === null) return null;
  if (!rises(climb)) return { top: null, climb };
  return top === null ? null : { top: read(hour).lift?.top ?? null, climb };
}
const say = (verdict: Settled['verdict'], reason: Reason | null = null): Settled => ({ verdict, reason, soft: false });
/** Lift this near below a zone carries into it, m. */
const NEAR = 100;
/** Fine: the lift stays below it. Care: the lift reaches it, or it starts at the ground. No: it is closed. */
function zoneCall(cut: Cut, lift: Lift | null): Settled {
  const one = zoneIn(cut);
  if (!one || !binds(one.zone)) return say('ok');
  const { zone, pieces } = one;
  if (isClosed(zone)) return say('no', 'airspace');
  const places = pieces.flat();
  if (places.some(({ ground }) => meetsGround(zone, ground))) return say('care', 'airspace');
  if (!lift) return NO_CALL;
  const floor = Math.min(...places.map(({ ground }) => roomOver(zone, ground)[0]));
  return lift.top !== null && lift.top > floor - NEAR ? say('care', 'airspace') : say('ok');
}
/** Height over the ground that has to be free of cloud, m. */
const LOW = 200;
/** What the air says, and what the airspace says. */
export function callAt(cut: Cut, t: number): Settled {
  const { at, ground } = cut.middle;
  return settle([airCallAt(at, ground + LOW, t), zoneCall(cut, liftAt(t))]);
}

function barAt(cut: Cut, t: number): Bar {
  const { ground } = cut.middle;
  return barFrom(callAt(cut, t), tallFor((liftAt(t)?.top ?? ground) - ground), skyIn(hourHere(t)));
}
function barsOn(day: number): Reading<Bars> {
  return mapReading(cutNow(), cut => HOURS.map(hour => barAt(cut, day * 24 + hour)));
}
ownHours('zone', barsOn);
