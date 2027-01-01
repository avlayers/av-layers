/** The current time: smooth movement to a new hour, scrubbing, playing, and the days on the time bars. */
import { isInDay, type Reading } from '@av/feed';
import { clamp } from '@av/air/math';
import { nowT } from './clock.ts';
import { beat, nextFrame, render } from './frames.ts';
import { isStill } from './motion.ts';
import { beforeDraw, define } from './run.ts';
import { isWindShown, S, type Pane } from './state.ts';
import { dayHours, dayOf, DAYS, firstDay, firstHour, heldToDay, hourOf, lastHour, wholeHour } from './time.ts';

/** Time constant of the movement to a new time, ms. */
const EASE_MS = 62;
/** A movement ends at this distance from its goal, and is skipped for greater distances than the other, h. */
const REACHED = 0.012;
const FAR = 9;
const HOURS_PER_SECOND = 2.2;
/** The map allows five seconds for data at first look. Give each hour the same time. */
const PLAY_WAIT_MS = 5000;
/** Longest frame, ms, so time continues where it was after a pause. */
const FRAME_MS = 60;

/** The time on the screen while it moves; null while it is `S.t`. */
let shown: number | null = null;
let goal = 0;
let isMoving = false;
/** The time on the screen, between hours while it moves. */
export const shownT = (): number => shown ?? S.t;
/** The same as an hour of the day. */
export const shownHour = (): number => hourOf(shownT());
const frameMs = (now: number, before: number): number => clamp(now - before, 0, FRAME_MS);

function move(before: number): void {
  nextFrame(now => {
    if (S.play || shown === null) {
      isMoving = false;
      return;
    }
    const rest = goal - shown;
    const isAtGoal = Math.abs(rest) < REACHED;
    shown = isAtGoal ? goal : shown + rest * (1 - Math.exp(-frameMs(now, before) / EASE_MS));
    if (isAtGoal) {
      isMoving = false;
      if (!S.scrub) shown = null;
    } else move(now);
    beat();
  });
}
/** Moves the time on the screen to `t`. */
function toward(t: number): void {
  const from = shownT();
  if (isStill()) {
    shown = null;
    return;
  }
  shown = Math.abs(from - t) > FAR || dayOf(from) !== dayOf(t) ? t : from;
  goal = t;
  if (isMoving) return;
  isMoving = true;
  move(performance.now());
}

/* ---- playing ---- */
/** What plays: the hours, or something in the open pane. */
interface Film {
  /** Whether there is something to play. Without it the hours play. */
  has?(): boolean;
  start(): void;
  /** Moves on by this many seconds. False at the end. */
  step(seconds: number): boolean;
}
const films = new Map<Pane, Film>();
/** Sets what plays while this pane is open. */
export const film = (pane: Pane, is: Film): void => {
  films.set(pane, is);
};
/** The same time, or the next morning when the day is over; null after the last day. */
function nextT(t: number): number | null {
  if (isInDay(dayHours(), hourOf(t))) return t;
  const day = dayOf(t) + 1;
  return day < DAYS ? day * 24 + firstHour() - 0.4 : null;
}
/** Only an ordinary map film waits for the reported wind. */
const playingHours = (): boolean => S.play && !S.relief && filmNow() === hours;
let wind: Reading<unknown>['state'] = 'ready';
let waitUntil = 0;
/** Each draw releases the clock unless the visible map needs more time. */
beforeDraw(() => {
  wind = 'ready';
});
/** Play owns the next read while the map shows wind. Other films keep the ordinary look-ahead. */
export function paceHours(read: (next: number) => Reading<unknown>): boolean {
  if (!playingHours() || !isWindShown()) return false;
  const next = nextT(S.t + 1);
  if (next !== null) wind = read(wholeHour(next)).state;
  return true;
}
/** The forecast from the current hour to the end of the last day. */
const hours: Film = {
  start() {
    if (S.t >= (DAYS - 1) * 24 + lastHour()) S.t = dayOf(nowT()) * 24 + firstHour();
    shown = S.t;
    wind = 'loading';
    waitUntil = 0;
  },
  step(seconds) {
    /* Finish the blend into the selected hour before waiting there for the next. */
    const waiting = wind !== 'ready';
    if (waiting && shownT() >= S.t) {
      waitUntil ||= performance.now() + PLAY_WAIT_MS;
      return wind === 'loading' && performance.now() < waitUntil;
    }
    waitUntil = 0;
    const next = shownT() + seconds * HOURS_PER_SECOND;
    const t = nextT(waiting ? Math.min(next, S.t) : next);
    if (t === null) return false;
    shown = t;
    const whole = wholeHour(t);
    if (whole === S.t) beat();
    else {
      S.t = whole;
      render();
    }
    return true;
  }
};
function filmNow(): Film {
  const pane = S.pane;
  const own = pane && films.get(pane);
  return own && (own.has?.() ?? true) ? own : hours;
}
/** Number of the current run. An older one stops. */
let run = 0;
function roll(is: Film, id: number, before: number): void {
  nextFrame(now => {
    if (id !== run) return;
    if (is === filmNow() && is.step(frameMs(now, before) / 1000)) roll(is, id, now);
    else {
      stopPlay();
      render();
    }
  });
}
function startPlay(): void {
  const is = filmNow();
  is.start();
  S.play = true;
  run++;
  if (typeof requestAnimationFrame === 'function') roll(is, run, performance.now());
}
export function stopPlay(): void {
  if (!S.play) return;
  S.play = false;
  run++;
  toward(S.t);
}

/* ---- scrubbing ---- */
/** A route can start at any quarter of an hour, everything else at a full hour. */
const stepsPerHour = (): number => (S.pane === 'route' ? 4 : 1);
export function startScrub(): void {
  stopPlay();
  S.scrub = true;
}
/** Shows a moment between hours, and sets `S.t` to the step nearest to it. */
export function scrubTo(day: number, hour: number): void {
  const midnight = day * 24;
  const held = heldToDay(hour);
  const steps = stepsPerHour();
  const t = midnight + heldToDay(Math.round(held * steps) / steps);
  toward(midnight + held);
  if (t !== S.t) {
    S.t = t;
    render();
  }
}
export function endScrub(): void {
  S.scrub = false;
  toward(S.t);
  render();
}

/* ---- the days on the time bars ---- */
let first = 0;
let isHeld = false;
/** While a finger is on the days they stay where they are. */
export const holdDays = (is: boolean): void => {
  isHeld = is;
};
/** Picks the day at a position on a row of days, 0 to 1. */
export function pickDay(x: number): void {
  const day = firstBarDay() + Math.floor(clamp(x, 0, 0.999) * DAYS);
  if (day === dayOf(S.t)) return;
  setDay(day);
  render();
}
/** The first of the seven days: today, or a past day while it is open. */
export function firstBarDay(): number {
  if (!isHeld && !S.scrub) first = firstDay(dayOf(S.t));
  return first;
}

/** A manual time wins over any pending step of map Play. */
const selectTime = (t: number): void => {
  S.t = t;
  if (playingHours()) stopPlay();
};
/** To the next or the previous full hour. */
export const moveHours = (by: number): void => {
  const hour = hourOf(S.t);
  selectTime(dayOf(S.t) * 24 + heldToDay((by > 0 ? Math.floor(hour) : Math.ceil(hour)) + by));
};
const setDay = (day: number): void => selectTime(day * 24 + hourOf(S.t));
define({
  play: () => (S.play ? stopPlay() : startPlay()),
  later: by => moveHours(Number(by)),
  day: day => setDay(Number(day)),
  'day-by': by => setDay(clamp(dayOf(S.t) + Number(by), 0, DAYS - 1)),
  now: () => selectTime(wholeHour(Math.floor(nowT())))
});
