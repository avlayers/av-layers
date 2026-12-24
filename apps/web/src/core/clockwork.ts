/** Time in motion. What you see chases the finger instead of jumping by the hour, and `play` rolls through the days by itself. */
import { beat } from './beat.ts';
import { calm } from './motion.ts';
import { define, render } from './run.ts';
import { S } from './state.ts';
import { DAYS, dayOf, FIRST_HOUR, heldToDay, hourOf, LAST_HOUR } from './time.ts';
import { nowT } from './world.ts';

/** Milliseconds in which two thirds of the way are done. */
const CATCH_UP = 62;
const HOURS_PER_SECOND = 2.2;
let shown: number | null = null;
let goal = 0;
let chasing = false;
let before = 0;

/** The time on the screen, between hours while it moves. */
export const shownT = (): number => shown ?? S.t;
/** The same as an hour of the day, for the mark on the bar. */
export const shownHour = (): number => hourOf(shownT());

function chase(now: number): void {
  const dt = Math.min(60, Math.max(0, now - before));
  before = now;
  if (S.play || shown === null) {
    chasing = false;
    return;
  }
  const rest = goal - shown;
  shown += rest * (1 - Math.exp(-dt / CATCH_UP));
  if (Math.abs(rest) < 0.012) {
    shown = goal;
    if (!S.scrub) {
      chasing = false;
      shown = null;
      beat();
      return;
    }
  }
  beat();
  requestAnimationFrame(chase);
}
/** Lets the screen flow to `t`. `from` is where it stood when a tap already changed the hour. */
export function toward(t: number, from = shown ?? S.t): void {
  shown = calm() || Math.abs(from - t) > 9 || dayOf(from) !== dayOf(t) ? t : from;
  goal = t;
  if (calm()) {
    shown = null;
    return;
  }
  if (chasing) return;
  chasing = true;
  before = performance.now();
  requestAnimationFrame(chase);
}

let run = 0;
function roll(id: number, was: number): void {
  requestAnimationFrame(now => {
    if (id !== run || !S.play || shown === null) return;
    let t = shown + (Math.min(60, Math.max(0, now - was)) / 1000) * HOURS_PER_SECOND;
    if (hourOf(t) > LAST_HOUR + 0.5 || hourOf(t) < FIRST_HOUR - 0.5) {
      const day = dayOf(shown) + 1;
      if (day >= DAYS) {
        S.play = false;
        shown = null;
        render();
        return;
      }
      t = day * 24 + FIRST_HOUR - 0.4;
    }
    shown = t;
    const whole = dayOf(t) * 24 + heldToDay(Math.round(hourOf(t)));
    if (whole !== S.t) {
      S.t = whole;
      render();
    } else beat();
    roll(id, now);
  });
}
export function stopPlay(): void {
  if (!S.play) return;
  S.play = false;
  run++;
  toward(S.t);
}
const setHour = (hour: number): void => {
  S.t = dayOf(S.t) * 24 + heldToDay(hour);
};
export const setDay = (day: number): void => {
  S.t = day * 24 + hourOf(S.t);
};

define({
  play() {
    if (S.play) {
      stopPlay();
      return;
    }
    S.play = true;
    if (S.t >= (DAYS - 1) * 24 + LAST_HOUR) S.t = dayOf(nowT()) * 24 + FIRST_HOUR;
    shown = S.t;
    if (typeof requestAnimationFrame === 'function') roll(++run, performance.now());
  },
  hour: at => setHour(Number(at)),
  later: by => setHour(hourOf(S.t) + Number(by)),
  day(day) {
    setDay(Number(day));
    if (S.pane !== 'board') S.week = false;
  },
  'day-by': by => setDay(Math.max(0, Math.min(DAYS - 1, dayOf(S.t) + Number(by)))),
  now() {
    const now = nowT();
    S.t = dayOf(now) * 24 + heldToDay(Math.floor(hourOf(now)));
  }
});
