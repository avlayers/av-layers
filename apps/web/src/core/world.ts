/** What the screen asks of the outside, answered for the state it is in: the open place, its hours, the call, the runs behind them. */
import {
  dayName,
  known,
  lackOf,
  LOADING,
  mapReading,
  valueOf,
  type Airspace,
  type Choice,
  type Clock,
  type Feed,
  type Landing,
  type Reading,
  type Run,
  type Week
} from '@av/feed';
import {
  airCall,
  airOver,
  binds,
  call,
  facts,
  formatter,
  isBare,
  isClosed,
  isUnder,
  latLon,
  meetsGround,
  NO_CALL,
  signed,
  squareAround,
  WAITING,
  windOnLanding,
  type Blow,
  type Box,
  type Call,
  type Facts,
  type Format,
  type LatLon,
  type Limits,
  type Pos,
  type Settled,
  type Spot
} from '@av/pilot';
import type { Hour } from '@av/sky';
import type { MarkKind } from '@av/ui';
import { render } from './frames.ts';
import { beforeDraw } from './run.ts';
import { S } from './state.ts';
import { dayOf, DAYS, heldToDay, hourOf, HOURS, nearestHour, shownHour } from './time.ts';

let door: Feed | null = null;
let leave = (): void => {};
/** From now on this feed answers, and every change of an answer is drawn. */
export function connect(feed: Feed): void {
  leave();
  door = feed;
  const redraw = (): void => {
    forget();
    render();
  };
  leave = feed.subscribe(redraw);
  redraw();
}
export const feed = (): Feed => {
  if (!door) throw new Error('No feed is connected');
  return door;
};

/* ---- numbers and time ---- */
let format: Format = formatter(S.units);
/** Writes numbers in the units of the pilot. */
export function U(): Format {
  if (format.units !== S.units) format = formatter(S.units);
  return format;
}
/** The open place, else the middle of the map. */
export const middle = (): LatLon => S.site ?? latLon([S.map.x, S.map.y]);

let clock: { readonly key: string; readonly value: Clock; fresh: boolean } | null = null;
/** The clock of the open place, else of the middle of the map. */
export function clockNow(): Clock {
  const at = middle();
  const key = `${at.lat.toFixed(1)},${at.lon.toFixed(1)}`;
  if (clock?.key === key && clock.fresh) return clock.value;
  const before = clock?.key === key ? clock.value : null;
  const value = feed().clock(at);
  clock = { key, value, fresh: true };
  const isCorrected = correctHour();
  const isOther = before && (before.zone !== value.zone || before.date(0) !== value.date(0));
  if (isOther && !isCorrected) keepMoment(before, value);
  if (isOther || isCorrected) {
    forget();
    clock.fresh = true;
  }
  return value;
}
/** A moment that somebody asked for: where it was meant, the hour it is shown at, and the time zone of that hour. */
interface Meant {
  readonly ms: number;
  readonly place: LatLon;
  readonly t: number;
  readonly zone: string;
}
let meant: Meant | null = null;
/**
 * Shows a moment at a place. Until time zones are loaded the hour follows the clock of the device. Returns false and changes nothing when the
 * day is over or not on the time bar yet.
 */
export function showMoment(ms: number, place: LatLon): boolean {
  const there = feed().clock(place);
  const day = dayOf(there.t(ms));
  if (day < 0 || day >= DAYS) return false;
  S.t = shownHour(there, ms);
  meant = { ms, place, t: S.t, zone: there.zone };
  return true;
}
/** Puts the hour right once the place turned out to lie in another time zone, unless the pilot has gone to another one. */
function correctHour(): boolean {
  if (meant?.t !== S.t || feed().clock(meant.place).zone === meant.zone) return false;
  return showMoment(meant.ms, meant.place);
}
/** Midnight, or the open place lies in another time zone: the screen keeps the moment it shows. A day that is over makes way for today. */
function keepMoment(before: Clock, after: Clock): void {
  const t = after.t(before.ms(S.t));
  const day = S.t >= 0 ? Math.max(0, dayOf(t)) : dayOf(t);
  S.t = day * 24 + heldToDay(Math.floor(hourOf(t)));
}
/** Time went by without anything new: the next look at the clock reads it again. */
export const tick = (): void => {
  if (clock) clock.fresh = false;
};
export const nowT = (): number => clockNow().now;
/** An hour on the screen as the moment the feed knows it by, epoch ms. */
export const msOf = (t: number): number => clockNow().ms(t);
export const dayLabel = (day: number) => dayName(clockNow().date(day));
/** `Thu 13` */
export function dayText(ms: number): string {
  const { short, number } = dayLabel(dayOf(clockNow().t(ms)));
  return `${short} ${number}`;
}
/** Why the day of a moment cannot be shown. */
export const missedText = (ms: number): string =>
  `${dayText(ms)} ${clockNow().t(ms) < 0 ? 'is over' : 'is not in the forecast yet'}`;
/** When something was: the hour, with its day unless that is today. */
export function momentText(ms: number): string {
  const t = clockNow().t(ms);
  const hour = U().clock(hourOf(t));
  return dayOf(t) === dayOf(nowT()) ? hour : `${dayLabel(dayOf(t)).short} ${hour}`;
}
/** Today, at the hour on the screen or within an hour of it. */
export const isNow = (): boolean => dayOf(S.t) === dayOf(nowT()) && Math.abs(S.t - nowT()) < 0.9;

/** A position older than this is where the pilot was, ms. */
const OLD_FIX_MS = 10 * 60_000;
export const isHere = (): boolean => S.me !== null && Date.now() - S.me.ms < OLD_FIX_MS;

/* ---- one place ---- */
export const chosen = (): Choice => ({ model: S.model });
/** The forecast of a place. The hour on the screen loads first. */
export const weekOf = (place: LatLon, choice: Choice = chosen()): Reading<Week> =>
  feed().week(place, choice, msOf(S.t));
/** The moment of the full hour next to `t`: a forecast has nothing in between. */
export const fullHour = (t: number): number => msOf(nearestHour(t));
/** The full hours of a day on the screen by the clock of a place: far away they come at other moments. */
export function hoursThere(place: LatLon, day: number): readonly number[] {
  const there = feed().clock(place);
  const midnight = there.day(clockNow().date(day)) * 24;
  return HOURS.map(hour => there.ms(midnight + hour));
}
/** The air over a place at a moment: null where no forecast has it, undefined while it is on its way. */
function airAt(place: LatLon, ms: number, choice: Choice): Hour | null | undefined {
  const week = known(weekOf(place, choice));
  return week && week.at(ms);
}
/** The same at an hour on the screen. */
export const hourAt = (place: LatLon, t: number, choice: Choice = chosen()): Hour | null | undefined =>
  airAt(place, fullHour(t), choice);
/** The run behind that hour. */
export const runAt = (place: LatLon, t: number, choice: Choice = chosen()): Run | null =>
  valueOf(weekOf(place, choice))?.run(fullHour(t)) ?? null;

export const landingAt = (spot: Spot): Reading<Landing | null> => feed().landing(spot);
/** Wind on the landing field of a launch at a moment. undefined where no landing is known. */
export function landingWindAt(spot: Spot, ms: number, choice: Choice = chosen()): Blow | null | undefined {
  const landing = valueOf(landingAt(spot));
  if (!landing) return undefined;
  const hour = airAt(latLon(landing.at), ms, choice);
  return hour ? windOnLanding(hour, landing.alt) : null;
}
export const landingWind = (spot: Spot, t: number): Blow | null | undefined => landingWindAt(spot, fullHour(t));
/** The call for somebody in the air over a place, `z` m above the sea. */
export function airCallAt(at: Pos, z: number, t: number): Settled {
  const place = latLon(at);
  const hour = hourAt(place, t);
  if (!hour) return hour === undefined ? WAITING : NO_CALL;
  return airCall(airOver(hour, place), z, limitsNow());
}
/** Airspace over a place. */
export const zonesOver = (at: Pos): Reading<readonly Airspace[]> =>
  mapReading(feed().airspace(squareAround(at, 1)), zones => zones.filter(zone => isUnder(zone, at)));
/** The airspace that is here for a judgement, and whether that is all there is. */
export interface KnownZones {
  readonly zones: readonly Airspace[];
  readonly hasAllZones: boolean;
}
export const knownZones = (reading: Reading<readonly Airspace[]>): KnownZones => ({
  zones: valueOf(reading) ?? [],
  hasAllZones: lackOf(reading) === null
});
/** Airspace one launches into; null for none, undefined while nobody knows. */
export function shutAt({ at, alt }: Spot): Airspace | null | undefined {
  const { zones, hasAllZones } = knownZones(zonesOver(at));
  const met = zones.filter(zone => binds(zone) && meetsGround(zone, alt));
  return met.find(isClosed) ?? met[0] ?? (hasAllZones ? null : undefined);
}

/* ---- the call: one hour at one spot, its numbers and what they mean for this pilot ---- */
export interface Look {
  readonly call: Call;
  readonly facts: Facts | null;
}
const NOTHING: Look = { call: NO_CALL, facts: null };
const COMING: Look = { call: WAITING, facts: null };
export const kindOf = ({ verdict, waiting }: Settled): MarkKind => (waiting ? 'wait' : verdict);
/** The limits of the pilot, for numbers as he reads them. */
let mine: { readonly of: Limits; readonly now: Limits } | null = null;
export function limitsNow(): Limits {
  const { steps } = U();
  if (mine?.of !== S.limits || mine.now.steps !== steps) mine = { of: S.limits, now: { ...S.limits, steps } };
  return mine.now;
}
/** The same as a part of a key. */
export const limitsKey = (): string => {
  const { wind, gust, land, climb, gap, steps } = limitsNow();
  return [wind, gust, land, climb, gap, steps?.wind, steps?.climb].join();
};

const MOST_LOOKS = 6000;
let looks = new Map<string, Look>();
let judged = new WeakMap<Hour, Map<string, Look>>();
let version = 0;
/** Answers change when the feed learns something, and with the pilot's limits. */
export function forget(): void {
  looks = new Map();
  judged = new WeakMap();
  tick();
  version++;
}
/** Counts what the feed has learned, for drawings that keep their own copies. */
export const feedVersion = (): number => version;

/** A moment at a launch, out of the launch's own forecast. */
export function lookAt(spot: Spot, ms: number, choice: Choice = chosen()): Look {
  if (isBare(spot)) return NOTHING;
  const key = [spot.id, ms, choice.model, choice.before ?? 0, limitsKey()].join('|');
  const held = looks.get(key);
  if (held) return held;
  const hour = airAt(spot, ms, choice);
  if (!hour) return hour === undefined ? COMING : NOTHING;
  const air = facts(hour, spot);
  const landing = landingWindAt(spot, ms, choice);
  const beside = { shut: shutAt(spot), ...(landing === undefined ? {} : { landing: landing?.speed ?? null }) };
  const made: Look = { facts: air, call: call(air, spot, limitsNow(), beside) };
  if (looks.size > MOST_LOOKS) looks.clear();
  looks.set(key, made);
  return made;
}
/** The same at an hour on the screen. */
export const look = (spot: Spot, t: number, choice: Choice = chosen()): Look => lookAt(spot, fullHour(t), choice);
/** The call for an hour somebody else holds: a mark on the map, a row of a list. The wind at the landing is not known there. */
export function judge(spot: Spot, hour: Hour | null | undefined): Look {
  if (hour === undefined) return COMING;
  if (!hour || isBare(spot)) return NOTHING;
  const calls = judged.get(hour) ?? new Map<string, Look>();
  const key = `${spot.id}|${limitsKey()}`;
  const held = calls.get(key);
  if (held) return held;
  const air = facts(hour, spot);
  const made: Look = { facts: air, call: call(air, spot, limitsNow(), { shut: shutAt(spot) }) };
  judged.set(hour, calls.set(key, made));
  return made;
}
/** A launch right now: its own forecast, and until that is here what the map knows about this hour. */
export function lookNow(spot: Spot): Look {
  const own = look(spot, S.t);
  return own.call.waiting ? judge(spot, launchHour(spot, S.t)) : own;
}
/** Calls for a list of places at the hour on screen, from map data: point forecasts load only for the open launch, or where there is no map. */
export function listLooks(spots: readonly Spot[]): readonly Look[] {
  const hours = known(feed().hoursAt(spots, fullHour(S.t), chosen()));
  return spots.map((spot, i) => (hours === null || spot.id === S.site?.id ? lookNow(spot) : judge(spot, hours?.[i])));
}
/** Every hour of a day that a strip shows. */
export const dayLooks = (spot: Spot, day: number, choice: Choice = chosen()): readonly Look[] =>
  HOURS.map(hour => look(spot, day * 24 + hour, choice));
/** What a picture of a place still waits for: this hour, or every hour of the day. */
export function awaited(spot: Spot, whole: boolean): Reading<Week> | null {
  const week = weekOf(spot);
  if (week.state !== 'ready') return week;
  const midnight = dayOf(S.t) * 24;
  const hours = whole ? HOURS.map(hour => midnight + hour) : [S.t];
  return hours.some(t => hourAt(spot, t) === undefined) ? LOADING : null;
}

/* ---- the map ---- */
/** What the map shows, as a box of world positions, and whether it still moves. The map keeps it up to date; before that it is a box around the middle. */
let box: Box | null = null;
let isMoving = false;
export function setView(view: Box, moves: boolean): void {
  box = view;
  isMoving = moves;
}
export const isMapMoving = (): boolean => isMoving;
export const viewBox = (): Box => box ?? [S.map.x - 200, S.map.y - 300, S.map.x + 200, S.map.y + 300];

type LaunchHours = ReadonlyMap<string, Hour | null>;
let inView: { readonly key: string; readonly hours: LaunchHours | null | undefined } | null = null;
/* what is missing is asked for once in every draw */
beforeDraw(() => {
  if (!inView?.hours) inView = null;
});
/** The hour at a launch in view, as far as the maps tell. */
export function launchHour(spot: Spot, t: number): Hour | null | undefined {
  const view = viewBox();
  const hour = Math.round(t);
  const key = [...view, hour, S.model, version].join('|');
  if (inView?.key !== key) inView = { key, hours: known(feed().launchHours(view, msOf(hour), chosen())) };
  return inView.hours && inView.hours.get(spot.id);
}

/** Heights above the sea, or above launch when the pilot asked for that. */
export function heightText(z: number, spot: Spot | null): string {
  if (!S.above || !spot) return U().height(z);
  /* a hair below launch is launch */
  const up = z - spot.alt;
  return signed(up >= -4 ? Math.abs(up) : up, U().height);
}
/** Whether this app can keep a forecast on the phone. */
export const keepsAreas = (): boolean => feed().areas().state !== 'blank';
