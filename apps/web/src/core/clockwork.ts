/** The current time: smooth movement to a new hour, scrubbing, playing, and the days on the time bars. */
import { clamp } from '@av/sky/math';
import { nowT } from './clock.ts';
import { beat, nextFrame, render } from './frames.ts';
import { isStill } from './motion.ts';
import { showDay } from './navigation.ts';
import { define } from './run.ts';
import { S, usedPane, type Pane } from './state.ts';
import { dayOf, DAYS, firstDay, firstHour, heldToDay, hourOf, lastHour, wholeHour } from './time.ts';

/** Time constant of the movement to a new time, ms. */
const EASE_MS = 62;
/** A movement ends at this distance from its goal, and is skipped for greater distances than the other, h. */
const REACHED = 0.012;
const FAR = 9;
const HOURS_PER_SECOND = 2.2;
/** Longest frame, ms, so time continues where it was after a pause. */
const FRAME_MS = 60;
/** While playing, a day starts and ends this much outside its hours. */
const MARGIN = 0.5;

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
    if (isAtGoal && !S.scrub) {
      isMoving = false;
      shown = null;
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
  /** Gets ready. False if there is nothing to play. */
  start(): boolean;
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
  const hour = hourOf(t);
  if (hour >= firstHour() - MARGIN && hour <= lastHour() + MARGIN) return t;
  const day = dayOf(shownT()) + 1;
  return day < DAYS ? day * 24 + firstHour() - 0.4 : null;
}
/** The forecast from the current hour to the end of the last day. */
const hours: Film = {
  start() {
    if (S.t >= (DAYS - 1) * 24 + lastHour()) S.t = dayOf(nowT()) * 24 + firstHour();
    shown = S.t;
    return true;
  },
  step(seconds) {
    const t = nextT(shownT() + seconds * HOURS_PER_SECOND);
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
  const pane = usedPane(S);
  return (pane && films.get(pane)) ?? hours;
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
  if (!is.start()) return;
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
const stepsPerHour = (): number => (usedPane(S) === 'route' ? 4 : 1);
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

const setHour = (hour: number): void => {
  S.t = dayOf(S.t) * 24 + heldToDay(hour);
};
/** To the next or the previous full hour. */
export const moveHours = (by: number): void => {
  const hour = hourOf(S.t);
  setHour((by > 0 ? Math.floor(hour) : Math.ceil(hour)) + by);
};
const setDay = (day: number): void => {
  S.t = day * 24 + hourOf(S.t);
};
define({
  play: () => (S.play ? stopPlay() : startPlay()),
  later: by => moveHours(Number(by)),
  day(day) {
    setDay(Number(day));
    if (S.pane !== 'board') S.week = false;
    showDay();
  },
  'day-by': by => setDay(clamp(dayOf(S.t) + Number(by), 0, DAYS - 1)),
  now() {
    const now = nowT();
    S.t = dayOf(now) * 24 + heldToDay(Math.floor(hourOf(now)));
  }
});
