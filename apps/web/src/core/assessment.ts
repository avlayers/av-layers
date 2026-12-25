/** The assessment of a launch: the values of one hour, and the call for the limits of the pilot. */
import { known, LOADING, type Choice, type Reading, type Week } from '@av/feed';
import {
  airCall,
  airOver,
  call,
  facts,
  isBare,
  latLon,
  NO_CALL,
  WAITING,
  type Call,
  type Facts,
  type Pos,
  type Settled,
  type Spot
} from '@av/pilot';
import type { Hour } from '@av/sky';
import type { MarkKind } from '@av/ui';
import { airspaceAt } from './airspace.ts';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, feed } from './feed.ts';
import { hourAt, hourAtMs, landingWindAtMs, weekOf } from './forecast.ts';
import { limitsKey, limitsNow } from './limits.ts';
import { S } from './state.ts';
import { dayOf, HOURS } from './time.ts';
import { launchHour } from './view.ts';

export interface Assessment {
  readonly call: Call;
  readonly facts: Facts | null;
}
const NO_DATA: Assessment = { call: NO_CALL, facts: null };
const IS_LOADING: Assessment = { call: WAITING, facts: null };
export const markOf = ({ verdict, waiting }: Settled): MarkKind => (waiting ? 'wait' : verdict);

/** Greatest number of cached assessments. */
const MAX = 6000;
let version = -1;
let byMoment = new Map<string, Assessment>();
let byHour = new WeakMap<Hour, Map<string, Assessment>>();
function clearIfOutdated(): void {
  if (version === dataVersion()) return;
  version = dataVersion();
  byMoment = new Map();
  byHour = new WeakMap();
}

/** The assessment from the forecast of the launch. */
export function assessAt(spot: Spot, ms: number, choice: Choice = chosen()): Assessment {
  if (isBare(spot)) return NO_DATA;
  clearIfOutdated();
  const key = [spot.id, ms, choice.model, choice.before ?? 0, limitsKey()].join('|');
  const cached = byMoment.get(key);
  if (cached) return cached;
  const hour = hourAtMs(spot, ms, choice);
  if (!hour) return hour === undefined ? IS_LOADING : NO_DATA;
  const values = facts(hour, spot);
  const landing = landingWindAtMs(spot, ms, choice);
  const made: Assessment = {
    facts: values,
    call: call(values, spot, limitsNow(), {
      airspace: airspaceAt(spot),
      ...(landing === undefined ? {} : { landing: landing?.speed ?? null })
    })
  };
  if (byMoment.size > MAX) byMoment.clear();
  byMoment.set(key, made);
  return made;
}
export const assess = (spot: Spot, t: number, choice: Choice = chosen()): Assessment =>
  assessAt(spot, fullHour(t), choice);
/** The assessment of an hour from map data, which has no wind at the landing. */
export function assessHour(spot: Spot, hour: Hour | null | undefined): Assessment {
  if (hour === undefined) return IS_LOADING;
  if (!hour || isBare(spot)) return NO_DATA;
  clearIfOutdated();
  const ofHour = byHour.get(hour) ?? new Map<string, Assessment>();
  const key = `${spot.id}|${limitsKey()}`;
  const cached = ofHour.get(key);
  if (cached) return cached;
  const values = facts(hour, spot);
  const made: Assessment = { facts: values, call: call(values, spot, limitsNow(), { airspace: airspaceAt(spot) }) };
  byHour.set(hour, ofHour.set(key, made));
  return made;
}
/** The assessment at the current time. It comes from map data while the forecast of the launch is loading. */
export function assessNow(spot: Spot): Assessment {
  const own = assess(spot, S.t);
  return own.call.waiting ? assessHour(spot, launchHour(spot, S.t)) : own;
}
/** The assessments of a list at the current time, from map data where possible: a list must not load the forecast of every launch. */
export function assessAll(spots: readonly Spot[]): readonly Assessment[] {
  const hours = known(feed().hoursAt(spots, fullHour(S.t), chosen()));
  return spots.map((spot, i) =>
    hours === null || spot.id === S.site?.id ? assessNow(spot) : assessHour(spot, hours?.[i])
  );
}
export const assessDay = (spot: Spot, day: number, choice: Choice = chosen()): readonly Assessment[] =>
  HOURS.map(hour => assess(spot, day * 24 + hour, choice));
/** The call for a pilot in the air, `z` m above the sea. */
export function airCallAt(at: Pos, z: number, t: number): Settled {
  const place = latLon(at);
  const hour = hourAt(place, t);
  if (!hour) return hour === undefined ? WAITING : NO_CALL;
  return airCall(airOver(hour, place), z, limitsNow());
}
/** The data that a picture of the current hour, or of the whole day, still waits for. */
export function stillLoading(spot: Spot, wholeDay: boolean): Reading<Week> | null {
  const week = weekOf(spot);
  if (week.state !== 'ready') return week;
  const midnight = dayOf(S.t) * 24;
  const hours = wholeDay ? HOURS.map(hour => midnight + hour) : [S.t];
  return hours.some(t => hourAt(spot, t) === undefined) ? LOADING : null;
}
