/** The verdict of the airspace page: the air at the place, and whether its lift reaches into the zone. */
import { mapReading, type Reading } from '@av/feed';
import {
  isClosed,
  isRestrictive,
  latLon,
  limitsOver,
  meetsGround,
  NO_CALL,
  settle,
  type Reason,
  type Settled
} from '@av/pilot';
import { read, rises, type Hour } from '@av/sky';
import { airCallAt } from '../core/assessment.ts';
import { barFrom, skyIn, tallFor, type Bar, type Bars } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { hourAt } from '../core/forecast.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { cutNow, zoneIn, type Cut } from './cut.ts';

const hourHere = (t: number): Hour | null => (S.zone && hourAt(latLon(S.zone.at), t)) ?? null;
export interface Lift {
  /** Its top, or the base of closed cloud, m above the sea. Null without lift. */
  readonly top: number | null;
  readonly climb: number;
}
/** The lift over the middle of the cut; null if it is not known. */
export function liftAt(t: number): Lift | null {
  const hour = hourHere(t);
  const { climb = null, top = null } = hour?.lift ?? {};
  if (!hour || climb === null) return null;
  if (!rises(climb)) return { top: null, climb };
  return top === null ? null : { top: read(hour).lift?.top ?? null, climb };
}
const callOf = (verdict: Settled['verdict'], reason: Reason | null = null): Settled => ({
  verdict,
  reason,
  soft: false
});
/** Lift that ends this close below a zone counts as reaching it, m. */
const NEAR = 100;
/** OK if the lift stays below the zone, care if it reaches it or the zone starts at the ground, no if the zone is closed. */
function zoneCall(cut: Cut, lift: Lift | null): Settled {
  const one = zoneIn(cut);
  if (!one || !isRestrictive(one.zone)) return callOf('ok');
  const { zone, pieces } = one;
  if (isClosed(zone)) return callOf('no', 'airspace');
  const places = pieces.flat();
  if (places.some(({ ground }) => meetsGround(zone, ground))) return callOf('care', 'airspace');
  if (!lift) return NO_CALL;
  const floor = Math.min(...places.map(({ ground }) => limitsOver(zone, ground)[0]));
  return lift.top !== null && lift.top > floor - NEAR ? callOf('care', 'airspace') : callOf('ok');
}
/** The air is checked at this height above the ground, m. */
const LOW = 200;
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
provideBars('zone', barsOn);
