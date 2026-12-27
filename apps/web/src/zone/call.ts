/** The verdict of the airspace page: the air at the place, and whether its lift reaches into the zone. */
import { mapReading, type Reading } from '@av/feed';
import { latLon, LOW, reachCheck, settle, type Settled } from '@av/pilot';
import { read, rises, type Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { airCallAt, factsAt } from '../core/assessment.ts';
import { barOf, type Bar, type Bars } from '../core/bar.ts';
import { provideBars } from '../core/bars.ts';
import { hourAt } from '../core/forecast.ts';
import { limitsKey } from '../core/limits.ts';
import { S } from '../core/state.ts';
import { dayHours, DAYS } from '../core/time.ts';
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
/** The call for a pilot who takes off and lands here, and for one in the lift below the selected zone. */
export function callAt(cut: Cut, t: number): Settled {
  const { at, ground } = cut.middle;
  const one = zoneIn(cut);
  const grounds = one?.pieces.flatMap(piece => piece.map(place => place.ground)) ?? [];
  const reach = one ? [reachCheck(one.zone, grounds, liftAt(t)?.top)] : [];
  return settle([airCallAt(at, ground, [ground, ground + LOW], t), ...reach]);
}

function barAt(cut: Cut, t: number): Bar {
  const { at, ground } = cut.middle;
  return barOf(callAt(cut, t), factsAt(at, ground, t), ground);
}
const days = new Cache<number, Bars>(DAYS);
function barsOn(day: number): Reading<Bars> {
  return mapReading(cutNow(), cut => {
    const make = (): Bars => dayHours().map(hour => barAt(cut, day * 24 + hour));
    return days.of(day, make, [cut, S.zone?.id, S.model, limitsKey(), dayHours()]);
  });
}
provideBars('zone', { bars: barsOn, name: () => 'Airspace', place: () => S.zone && latLon(S.zone.at) });
