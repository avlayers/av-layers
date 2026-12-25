/** Time in motion. What you see chases the finger instead of jumping by the hour, and `play` rolls through the days by itself. */
import { clamp } from '@av/sky/math';
import { beat, nextFrame, render } from './frames.ts';
import { calm } from './motion.ts';
import { define } from './run.ts';
import { S } from './state.ts';
import { dayOf, DAYS, FIRST_HOUR, firstDay, heldToDay, hourOf, LAST_HOUR, wholeHour } from './time.ts';
import { nowT } from './world.ts';

/** Milliseconds in which two thirds of the way are done. */
const CATCH_UP_MS = 62;
/** Closer than this to the goal it is there, and farther than that it jumps, h. */
const THERE = 0.012;
const FAR = 9;
const HOURS_PER_SECOND = 2.2;
/** Longest frame, ms: after a pause time goes on where it was. */
const FRAME_MS = 60;
/** A day begins and ends this much outside its hours while it plays. */
const MARGIN = 0.5;

/** The time on the screen while it moves; null while it rests on `S.t`. */
let shown: number | null = null;
let goal = 0;
let isChasing = false;
/** The time on the screen, between hours while it moves. */
export const shownT = (): number => shown ?? S.t;
/** The same as an hour of the day, for the mark on the bar. */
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
/** Lets the screen flow to `t`. `from` is where it stood when a tap already changed the hour. */
export function toward(t: number, from = shownT()): void {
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

/** Another time than the hour that is set, while something moves along it; null goes back. */
export function showTime(t: number | null): void {
  shown = t;
  beat();
}

/** Counts the times somebody pressed play: an old run stops when a new one starts. */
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

/* ---- the days on the bars ---- */
let first = 0;
let isHeld = false;
/** A finger is on the days: they stay where they are until it leaves. */
export const holdDays = (is: boolean): void => {
  isHeld = is;
};
/** The first of the seven. The day before today is there while it is open, and until the finger that leaves it is up. */
export function firstOnBar(): number {
  if (!isHeld && !S.scrub) first = firstDay(dayOf(S.t));
  return first;
}

const setHour = (hour: number): void => {
  S.t = dayOf(S.t) * 24 + heldToDay(hour);
};
/** To the next full hour, or the one before. */
export const hoursOn = (by: number): void => {
  const hour = hourOf(S.t);
  setHour((by > 0 ? Math.floor(hour) : Math.ceil(hour)) + by);
};
export const setDay = (day: number): void => {
  S.t = day * 24 + hourOf(S.t);
};
define({
  play: () => (S.play ? stopPlay() : startPlay()),
  hour: at => setHour(Number(at)),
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
