/** What the screen asks of the outside, answered for the state it is in: the open place, its hours, the call, the runs behind them. */
import { dayName, valueOf, type Airspace, type Box, type Choice, type Clock, type Feed, type Landing, type Reading, type Run, type Week } from '@av/feed';
import type { Hour } from '@av/sky';
import { call, facts, formatter, inRing, isBare, latLon, NO_CALL, windOver, type Blow, type Call, type Facts, type Format, type LatLon, type Pos, type Shut, type Spot } from '@av/pilot';
import { dayOf, heldToDay, hourOf, HOURS } from './time.ts';
import { render } from './run.ts';
import { S } from './state.ts';

let door: Feed | null = null, leave = (): void => {};
export function connect(feed: Feed): void {
  leave();
  door = feed;
  forget();
  leave = feed.subscribe(() => { forget(); render(); });
}
export const feed = (): Feed => { if (!door) throw new Error('No feed is connected'); return door; };

/* ---- numbers and time ---- */
let format: Format = formatter(S.units);
export const U = (): Format => format.units === S.units ? format : (format = formatter(S.units));
export const middle = (): LatLon => S.site ?? latLon([S.map.x, S.map.y]);
let clock: { readonly key: string; readonly value: Clock; fresh: boolean } | null = null;
/** The clock of the open place, else of the middle of the map. */
export function clockNow(): Clock {
  const at = middle(), key = `${at.lat.toFixed(1)},${at.lon.toFixed(1)}`;
  if (clock?.key === key && clock.fresh) return clock.value;
  const before = clock?.key === key ? clock.value : null, value = feed().clock(at);
  clock = { key, value, fresh: true };
  /* the place turned out to lie in another time zone: the screen keeps the moment it shows */
  if (before && before.zone !== value.zone) { const t = value.t(before.ms(S.t)); S.t = dayOf(t) * 24 + heldToDay(Math.floor(hourOf(t))); }
  return value;
}
export const nowT = (): number => clockNow().now;
export const dayLabel = (day: number) => dayName(clockNow().date(day));
/** Today, at the hour on the screen or within an hour of it. */
export const isNow = (): boolean => dayOf(S.t) === dayOf(nowT()) && Math.abs(S.t - nowT()) < 0.9;

/* ---- one place ---- */
export const chosen = (): Choice => ({ model: S.model });
export const weekOf = (place: LatLon, choice: Choice = chosen()): Reading<Week> => feed().week(place, choice);
export function runOn(day: number, place: LatLon): Run | null { return valueOf(weekOf(place))?.run(day) ?? null; }

/** One hour at one spot: its numbers and what they mean for this pilot. */
export interface Look {
  readonly call: Call;
  readonly facts: Facts | null;
}
const NOTHING: Look = { call: NO_CALL, facts: null };
let judged = new WeakMap<Hour, Map<string, Look>>();
let looks = new Map<string, Look>(), version = 0;
/** Answers change when the feed learns something, and with the pilot's limits. */
export function forget(): void { looks = new Map(); judged = new WeakMap(); if (clock) clock.fresh = false; version++; }
/** Counts what the feed has learned, for drawings that keep their own copies. */
export const feedVersion = (): number => version;

export const landingAt = (spot: Spot): Reading<Landing | null> => feed().landing(spot);
/** Wind on the landing field, 40 m up, m/s. undefined where no landing is known. */
export function landingWind(spot: Spot, t: number, choice: Choice = chosen()): Blow | null | undefined {
  const landing = valueOf(landingAt(spot));
  if (!landing) return undefined;
  const hour = valueOf(weekOf(latLon(landing.at), choice))?.at(t);
  return hour ? windOver(hour, landing.alt + 40) : null;
}
const near = (at: Pos): Box => [at[0] - 1, at[1] - 1, at[0] + 1, at[1] + 1];
export const zonesAt = (at: Pos): readonly Airspace[] => (valueOf(feed().airspace(near(at))) ?? []).filter(zone => zone.rings.some(ring => inRing(at, ring)));
/** Airspace that starts at the ground over a spot. */
export const shutAt = (spot: Spot): (Airspace & Shut) | null => {
  const zone = zonesAt(spot.at).find(item => item.kind !== 'notice' && item.low <= spot.alt && item.high > spot.alt);
  return zone ? { ...zone, closed: zone.kind === 'nogo' } : null;
};

/** The call for an hour somebody else holds: a mark on the map, a row of a list. The wind at the landing is not known there. */
export function judge(spot: Spot, hour: Hour | null): Look {
  if (!hour || isBare(spot)) return NOTHING;
  const { wind, gust, land, climb, gap } = S.limits, key = `${spot.id}|${wind},${gust},${land},${climb},${gap}`, own = judged.get(hour) ?? new Map<string, Look>(), held = own.get(key);
  if (held) return held;
  const known = facts(hour, spot), made: Look = { facts: known, call: call(known, spot, S.limits, { shut: shutAt(spot) }) };
  judged.set(hour, own.set(key, made));
  return made;
}
/** The hour at a launch in view, as far as the maps tell. */
export function launchHour(spot: Spot, t: number): Hour | null {
  const view = viewBox(), key = `${view.join()}|${Math.round(t)}|${S.model}|${version}`;
  if (marks?.key !== key || !marks.hours) marks = { key, hours: valueOf(feed().launchHours(view, Math.round(t), chosen())) };
  return marks.hours?.get(spot.id) ?? null;
}
let marks: { readonly key: string; readonly hours: ReadonlyMap<string, Hour> | null } | null = null;

export function look(spot: Spot, t: number, choice: Choice = chosen()): Look {
  if (isBare(spot)) return NOTHING;
  const { wind, gust, land, climb, gap } = S.limits, key = `${spot.id}|${t}|${choice.model}|${choice.before ?? 0}|${wind},${gust},${land},${climb},${gap}`, held = looks.get(key);
  if (held) return held;
  const hour = valueOf(weekOf(spot, choice))?.at(t);
  if (!hour) return NOTHING;
  const known = facts(hour, spot), landing = landingWind(spot, t, choice);
  const made: Look = { facts: known, call: call(known, spot, S.limits, { shut: shutAt(spot), ...(landing === undefined ? {} : { landing: landing?.speed ?? null }) }) };
  if (looks.size > 6000) looks.clear();
  looks.set(key, made);
  return made;
}
/** Every hour of a day that a strip shows. */
export const dayLooks = (spot: Spot, day: number, choice: Choice = chosen()): readonly Look[] => HOURS.map(hour => look(spot, day * 24 + hour, choice));

/** What the map shows, as a box of world positions. The map keeps it up to date; before that it is a box around the middle. */
let box: Box | null = null;
export const setView = (view: Box): void => { box = view; };
export const viewBox = (): Box => box ?? [S.map.x - 200, S.map.y - 300, S.map.x + 200, S.map.y + 300];

/** Heights above the sea, or above launch when the pilot asked for that. */
export const heightText = (z: number, spot: Spot | null): string => S.above && spot ? `${z >= spot.alt - 4 ? '+' : '−'}${U().height(Math.abs(z - spot.alt))}` : U().height(z);
/** Whether this app can keep a forecast on the phone. */
export const keepsAreas = (): boolean => feed().areas().state !== 'blank';
