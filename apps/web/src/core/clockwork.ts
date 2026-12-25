/** The current time: smooth movement to a new hour, scrubbing, playing, and the days on the time bars. */
import { clamp } from '@av/sky/math';
import { beat, nextFrame, render } from './frames.ts';
import { calm } from './motion.ts';
import { define } from './run.ts';
import { S } from './state.ts';
import { dayOf, DAYS, FIRST_HOUR, firstDay, heldToDay, hourOf, LAST_HOUR, wholeHour } from './time.ts';
import { nowT } from './world.ts';

/** Time constant of the movement, ms. */
const CATCH_UP_MS = 62;
/** A movement ends this close to its goal, and is skipped if the goal is farther than that, h. */
const THERE = 0.012;
const FAR = 9;
const HOURS_PER_SECOND = 2.2;
/** Longest frame, ms, so time continues where it was after a pause. */
const FRAME_MS = 60;
/** While playing, a day starts and ends this much outside its hours. */
const MARGIN = 0.5;

/** The time on the screen while it moves; null while it is `S.t`. */
let shown: number | null = null;
let goal = 0;
let isChasing = false;
/** The time on the screen, between hours while it moves. */
export const shownT = (): number => shown ?? S.t;
/** The same as an hour of the day. */
export const shownHour = (): number => hourOf(shownT());
const frameMs = (now: number, before: number): number => clamp(now - before, 0, FRAME_MS);

function chase(before: number): void {
  nextFrame(now => {
    if (S.play || shown === null) {
      isChasing = false;
      return;
    }
    const rest = goal - shown;
    const isThere = Math.abs(rest) < THERE;
    shown = isThere ? goal : shown + rest * (1 - Math.exp(-frameMs(now, before) / CATCH_UP_MS));
    if (isThere && !S.scrub) {
      isChasing = false;
      shown = null;
    } else chase(now);
    beat();
  });
}
/** Moves the time on the screen to `t`. */
function toward(t: number): void {
  const from = shownT();
  if (calm()) {
    shown = null;
    return;
  }
  shown = Math.abs(from - t) > FAR || dayOf(from) !== dayOf(t) ? t : from;
  goal = t;
  if (isChasing) return;
  isChasing = true;
  chase(performance.now());
}

/** Shows a time other than `S.t`, for an animation; null ends it. */
export function showTime(t: number | null): void {
  shown = t;
  beat();
}

/** Number of the current run. An older one stops. */
let run = 0;
function roll(id: number, before: number): void {
  nextFrame(now => {
    if (id !== run || !S.play || shown === null) return;
    const t = nextT(shown + (frameMs(now, before) / 1000) * HOURS_PER_SECOND);
    if (t === null) {
      S.play = false;
      shown = null;
      render();
      return;
    }
    shown = t;
    const whole = wholeHour(t);
    if (whole === S.t) beat();
    else {
      S.t = whole;
      render();
    }
    roll(id, now);
  });
}
/** The same time, or the next morning when the day is over; null after the last day. */
function nextT(t: number): number | null {
  const hour = hourOf(t);
  if (hour >= FIRST_HOUR - MARGIN && hour <= LAST_HOUR + MARGIN) return t;
  const day = dayOf(shownT()) + 1;
  return day < DAYS ? day * 24 + FIRST_HOUR - 0.4 : null;
}
function startPlay(): void {
  S.play = true;
  if (S.t >= (DAYS - 1) * 24 + LAST_HOUR) S.t = dayOf(nowT()) * 24 + FIRST_HOUR;
  shown = S.t;
  run++;
  if (typeof requestAnimationFrame === 'function') roll(run, performance.now());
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
  const day = firstOnBar() + Math.floor(clamp(x, 0, 0.999) * DAYS);
  if (day === dayOf(S.t)) return;
  setDay(day);
  render();
}
/** The first of the seven days: today, or a past day while it is open. */
export function firstOnBar(): number {
  if (!isHeld && !S.scrub) first = firstDay(dayOf(S.t));
  return first;
}

const setHour = (hour: number): void => {
  S.t = dayOf(S.t) * 24 + heldToDay(hour);
};
/** To the next or the previous full hour. */
export const hoursOn = (by: number): void => {
  const hour = hourOf(S.t);
  setHour((by > 0 ? Math.floor(hour) : Math.ceil(hour)) + by);
};
export const setDay = (day: number): void => {
  S.t = day * 24 + hourOf(S.t);
};
define({
  play: () => (S.play ? stopPlay() : startPlay()),
  later: by => hoursOn(Number(by)),
  day(day) {
    setDay(Number(day));
    if (S.pane !== 'board') S.week = false;
  },
  'day-by': by => setDay(clamp(dayOf(S.t) + Number(by), 0, DAYS - 1)),
  now() {
    const now = nowT();
    S.t = dayOf(now) * 24 + heldToDay(Math.floor(hourOf(now)));
  }
});
