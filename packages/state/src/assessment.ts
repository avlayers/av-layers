/** The assessment of a launch: the values of one hour, and the call for the limits of the pilot. */
import { choiceKey, known, lackOf, LOADING, type Choice, type Reading, type Week } from '@av/feed';
import {
  airCall,
  airOver,
  call,
  facts,
  isOnlyNamed,
  latLon,
  NO_CALL,
  RANK,
  standAt,
  WAITING,
  type Call,
  type Facts,
  type Heights,
  type Pos,
  type Settled,
  type Spot,
  type Verdict,
  isBare
} from '@av/pilot';
import type { Hour } from '@av/air';
import { Cache } from '@av/air/cache';
import { by } from '@av/air/math';
import { airspaceAt, airspaceBetween, zonesOver } from './airspace.ts';
import { fullHour } from './clock.ts';
import { chosen, dataVersion, feed, isOnline } from './feed.ts';
import { hasWeek, hourAt, hourAtMs, loadedHourAt, weekOf } from './forecast.ts';
import { callWithout, isOffline } from './lack.ts';
import { launchHour } from './launchhours.ts';
import { limitsKey, limitsNow } from './limits.ts';
import { S } from './state.ts';
import { dayHours, dayOf } from './time.ts';

export interface Assessment {
  readonly call: Call;
  readonly facts: Facts | null;
  /** Re-register a pending tile when this result is reused in a later draw. */
  readonly keepPending?: () => void;
}
/** Of a launch whose height is not known. */
const NO_LAUNCH: Assessment = { call: { ...NO_CALL, reason: 'start-unchecked' }, facts: null };
const CLOSED: Assessment = { call: { ...NO_CALL, reason: 'closed', verdict: 'no', soft: false }, facts: null };
const isClosed = (spot: Spot): boolean => spot.aloft === undefined && spot.closed === true;
const IS_LOADING: Assessment = { call: WAITING, facts: null };
export const markOf = ({ verdict, waiting }: Settled): Verdict | 'wait' => (waiting ? 'wait' : verdict);
/** Order of launches by what their marks show: the verdict, a complete one first, the climb rate, the top of the lift. Those without a forecast are last. */
export const bestFirst = by<{ readonly assessment: Assessment }>(
  ({ assessment }) => Number(assessment.facts === null),
  ({ assessment }) => RANK[assessment.call.verdict],
  ({ assessment }) => Number(assessment.call.soft),
  ({ assessment }) => -(assessment.facts?.climb ?? 0),
  ({ assessment }) => -(assessment.facts?.top ?? 0)
);

const assessments = new Cache<string, Assessment>(4000);
/** A launch whose ground has loaded is another one than before. */
const idOf = (spot: Spot): string => [spot.id, spot.alt, spot.aloft ?? '', isBare(spot) ? 'bare' : ''].join('|');
function assessmentOf(spot: Spot, hour: Hour): Assessment {
  const values = facts(hour, spot);
  const zones = zonesOver(spot.at);
  const airspace =
    spot.aloft === undefined
      ? airspaceAt(spot, zones)
      : airspaceBetween(spot.at, spot.alt, [spot.aloft, spot.aloft], zones);
  const assessment = { facts: values, call: call(values, spot, limitsNow(), { airspace }) };
  return lackOf(zones)?.state === 'loading' ? { ...assessment, keepPending: () => zonesOver(spot.at) } : assessment;
}
/** The assessment without an hour. While the hour is loading, the airspace of the launch loads too, not after it. */
function withoutHour(spot: Spot, hour: null | undefined, hasSignal: boolean): Assessment {
  if (isClosed(spot)) return CLOSED;
  if (hour === null) return { call: callWithout(hasSignal), facts: null };
  zonesOver(spot.at);
  return IS_LOADING;
}
/** The assessment from the forecast of the launch. */
export function assessAt(spot: Spot, ms: number, choice: Choice = chosen()): Assessment {
  if (isOnlyNamed(spot)) return isClosed(spot) ? CLOSED : NO_LAUNCH;
  const key = [idOf(spot), ms, choiceKey(choice), limitsKey(), dataVersion()].join('|');
  const cached = assessments.get(key);
  if (cached) {
    cached.keepPending?.();
    return cached;
  }
  const hour = hourAtMs(spot, ms, choice);
  if (!hour) return withoutHour(spot, hour, !isOffline(weekOf(spot, choice, ms)));
  return assessments.put(key, assessmentOf(spot, hour));
}
export const assess = (spot: Spot, t: number, choice: Choice = chosen()): Assessment =>
  assessAt(spot, fullHour(t), choice);
/** The assessment of an hour from map data. The hour is null without a forecast, undefined while it is loading. */
export function assessHour(spot: Spot, hour: Hour | null | undefined): Assessment {
  if (isOnlyNamed(spot)) return isClosed(spot) ? CLOSED : NO_LAUNCH;
  if (!hour) return withoutHour(spot, hour, isOnline());
  const key = ['map', idOf(spot), hour.at, limitsKey()].join('|');
  const result = assessments.of(key, () => assessmentOf(spot, hour), [hour, dataVersion()]);
  result.keepPending?.();
  return result;
}
/** The assessment of a launch in view from map data. */
export const assessSeen = (spot: Spot, t: number): Assessment => assessHour(spot, launchHour(spot, t));
/** The assessment at a time, or the current one. It is from map data while the forecast of the launch is loading, or if it is missing. */
export function assessNow(spot: Spot, t = S.t): Assessment {
  const own = assess(spot, t);
  const seen = own.facts ? own : assessSeen(spot, t);
  return seen.facts ? seen : own;
}
/**
 * The assessment of one launch of many. `seen` is its hour from the data that are loaded for all of them at once, null without one. Reuses
 * an already resolved point hour for the same launch and selection without starting a new forecast read.
 */
function assessOne(spot: Spot, t: number, seen: Hour | null | undefined): Assessment {
  if (spot.id === S.site?.id || (seen === null && hasWeek(spot))) return assessNow(spot, t);
  if (seen) {
    const loaded = loadedHourAt(spot, fullHour(t));
    if (loaded) return assessHour(spot, loaded);
  }
  return assessHour(spot, seen);
}
/** An absent map entry can be waiting for terrain. A lost height has an explicit null. */
export function assessPin(
  spot: Spot,
  t: number,
  hours: ReadonlyMap<string, Hour | null> | null | undefined
): Assessment {
  const seen = hours && hours.get(spot.id);
  if (seen === undefined && isOnlyNamed(spot) && !isClosed(spot) && spot.id !== S.site?.id) return IS_LOADING;
  return assessOne(spot, t, seen);
}
/** The assessments of a list. */
export function assessAll(spots: readonly Spot[], t = S.t): readonly Assessment[] {
  const hours = known(feed().hoursAt(spots, fullHour(t), chosen()));
  return spots.map((spot, i) => assessOne(spot, t, hours && hours[i]));
}
export const assessDay = (spot: Spot, day: number, choice: Choice = chosen()): readonly Assessment[] =>
  dayHours().map(hour => assess(spot, day * 24 + hour, choice));
/** The values at any place; null without a forecast, or while it is loading. */
export function factsAt(at: Pos, ground: number, t: number): Facts | null {
  const place = latLon(at);
  const hour = hourAt(place, t);
  return hour ? facts(hour, standAt(place, ground)) : null;
}
/** The call for a pilot in the air between two heights above the sea, over ground of a given height. */
export function airCallAt(at: Pos, ground: number, heights: Heights, t: number): Settled {
  const place = latLon(at);
  const hour = hourAt(place, t);
  if (!hour) return hour === undefined ? WAITING : callWithout(!isOffline(weekOf(place)));
  return airCall(airOver(hour, place), heights[1], limitsNow(), airspaceBetween(at, ground, heights));
}
/** The data that a picture of the current hour, or of the whole day, still waits for. */
export function stillLoading(spot: Spot, wholeDay: boolean): Reading<Week> | null {
  const week = weekOf(spot);
  if (week.state === 'blank') return week;
  const midnight = dayOf(S.t) * 24;
  const hours = wholeDay ? dayHours().map(hour => midnight + hour) : [S.t];
  return hours.some(t => hourAt(spot, t) === undefined) ? LOADING : null;
}
