/**
 * The pane hangs on a spring: a thumb pulls it, it stretches past its ends, a flick throws it to the next stop. Pulling from the picture
 * of the hour to the day unrolls the sky in step with the thumb.
 */
import { clamp, mix } from '@av/sky/math';
import { follow, rest, Speed, Spring } from '@av/ui';
import { beat, nextFrame, render } from '../../core/frames.ts';
import { animate, calm } from '../../core/motion.ts';
import { act } from '../../core/run.ts';
import { frame, isLow, isWide, paneWidth } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { cover } from './cover.ts';
import {
  barHeight,
  dayHeight,
  goal,
  launchStops,
  measureBar,
  paneBody,
  scrollIfTall,
  setBody,
  stops,
  unrolls
} from './stops.ts';

/** A pane that was thrown swings a little; one that opens by itself does not. */
const bouncy = new Spring(0);
const soft = new Spring(0, 1, 420);
/** Time to zoom out from the day to the week, ms. */
const WEEK_MS = 460;
/** The highest the day is drawn on the full screen: a share of the screen, and px. */
const TALLEST = { share: 0.46, px: 400 };
/** Closer to its goal and slower than this the pane is there, px and px/s. */
const THERE = 0.5;
const STILL = 5;

/** How high the pane stands right now. Beside the map it is how far it has come in. */
let height = 0;
let spring = soft;
/** The swing the pane is in, null at rest. A new one takes over from the one before. */
let swinging: object | null = null;
let thumb: { readonly y: number; readonly height: number; readonly speed: Speed } | null = null;
/** 1 the day, 2 the week, and everything between while one turns into the other. */
let zoom = 1;
let wasWeek = false;
let deep = false;

export const isMoving = (): boolean => swinging !== null || thumb !== null;
/** Above the middle stop every page of a launch is there, below it only the open one. */
export const isDeep = (): boolean => deep;
function setDeep(is: boolean): void {
  if (is === deep) return;
  deep = is;
  render();
}
/** How far the sky is unrolled (0 this hour, 1 the day, 2 the week) and how high it is drawn, for the height the pane has now. */
export function unrolled(): { readonly zoom: number; readonly h: number } {
  const day = dayHeight();
  if (isWide()) return { zoom, h: day };
  if (isLow() || !unrolls()) return { zoom: S.page ? zoom : 0, h: day };
  const [, picture, middle, all] = launchStops();
  const open = clamp((height - picture) / (middle - picture));
  const above = clamp((height - middle) / Math.max(1, all - middle));
  const most = Math.min(frame.h * TALLEST.share, TALLEST.px);
  return { zoom: open < 1 ? open : zoom, h: Math.round(mix(day, most, above)) };
}

/** Gives the page the height the pane has now. */
function put(): void {
  const body = paneBody();
  if (!body || isWide()) cover(0);
  else if (isLow()) putBeside(body);
  else putBelow(body);
}
function moveTo(to: number): void {
  height = to;
  put();
  beat();
}
const px = (value: number): string => `${Math.max(0, value).toFixed(1)}px`;
function putBeside(body: HTMLElement): void {
  const { style } = body.closest<HTMLElement>('.app')!;
  style.setProperty('--beside', px(height));
  style.setProperty('--beside-share', (height / paneWidth()).toFixed(3));
  body.style.setProperty('--open', S.page ? '1' : '0');
  setDeep(S.page !== null && S.tall);
  cover(barHeight(), Math.round(height));
}
function putBelow(body: HTMLElement): void {
  body.style.setProperty('--h', px(height));
  if (unrolls()) {
    const [, picture, middle] = launchStops();
    body.style.setProperty('--open', clamp((height - picture) / (middle - picture)).toFixed(3));
    setDeep(S.page !== null && height > middle + 3);
  } else deep = false;
  cover(Math.round(height) + barHeight());
}

const stop = (): void => {
  swinging = null;
};
function swing(own: object, before: number): void {
  nextFrame(now => {
    if (swinging !== own || thumb) return;
    const isSwinging = spring.step(clamp((now - before) / 1000, 0, 0.05));
    moveTo(spring.x);
    if (isSwinging) swing(own, now);
    else stop();
  });
}
/** Lets a spring pull the pane to a height, at the speed it has or the one it is thrown with, px/s. */
function go(to: number, speed = 0, by = soft): void {
  const isThere = Math.abs(to - height) < THERE && Math.abs(speed) < STILL;
  if (calm() || isThere) {
    stop();
    if (to !== height) moveTo(to);
    return;
  }
  const isRunning = swinging !== null;
  if (!isRunning || by !== spring || speed) {
    by.v = speed || (isRunning ? spring.v : 0);
    by.x = height;
    spring = by;
  }
  spring.to = to;
  if (isRunning) return;
  swinging = {};
  swing(swinging, performance.now());
}

function zoomTo(week: boolean): void {
  wasWeek = week;
  const from = zoom;
  animate(
    'week',
    WEEK_MS,
    share => {
      zoom = mix(from, week ? 2 : 1, share);
      beat();
    },
    undefined,
    share => 1 - (1 - share) ** 2.2
  );
}
/** After every draw: go where the state says, unless a finger holds the pane or a point on the map, which must not move under it. */
export function settle(): void {
  measureBar();
  const week = S.week && S.pane === 'launch';
  if (week !== wasWeek) zoomTo(week);
  if (isWide()) {
    stop();
    deep = false;
    height = 0;
  }
  put();
  if (isWide()) return;
  scrollIfTall();
  if (thumb || S.route.pulling) return;
  const to = goal();
  if (!swinging || Math.abs(spring.to - to) >= 1) go(to);
}
export function attachPane(el: HTMLElement | null): void {
  setBody(el);
  if (el) return;
  stop();
  height = 0;
  cover(0);
}

/* ---- a thumb on it. Heights grow upwards, the screen counts downwards ---- */
export function grab(y: number): void {
  stop();
  if (unrolls() && !S.page) {
    S.page = 'sky';
    render();
  }
  thumb = { y, height, speed: new Speed() };
  thumb.speed.add(performance.now(), -y);
}
export function drag(y: number): void {
  if (!thumb) return;
  thumb.speed.add(performance.now(), -y);
  moveTo(follow(thumb.height + thumb.y - y, stops()));
}
export function drop(): void {
  if (!thumb) return;
  const speed = thumb.speed.now(performance.now());
  const all = stops();
  const to = rest(height, speed, all);
  thumb = null;
  const at = all.indexOf(to);
  if (at === 0) {
    act('close');
    go(0, speed);
    return;
  }
  if (unrolls() && at === 1) {
    S.page = null;
    S.week = false;
  }
  S.tall = at === (unrolls() ? 3 : 2);
  go(to, speed, bouncy);
  render();
}
