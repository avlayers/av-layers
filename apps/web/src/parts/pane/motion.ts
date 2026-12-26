/** Movement of the pane: a spring, the drag with its resistance past the ends, and the zoom of the sky that follows its height. */
import { clamp, mix } from '@av/sky/math';
import { durations } from '@av/tokens';
import { follow, rest, Speed, Spring } from '@av/ui';
import { beat, nextFrame, render } from '../../core/frames.ts';
import { animate, isStill } from '../../core/motion.ts';
import { act } from '../../core/run.ts';
import { frame, isLandscape, isWide, paneWidth } from '../../core/size.ts';
import { S, type Span } from '../../core/state.ts';
import { ZOOM } from '../../paint/sky/zoom.ts';
import { cover } from './cover.ts';
import {
  barHeight,
  coverOf,
  dayHeight,
  goal,
  launchStops,
  measure,
  paneBody,
  restAt,
  scrollIfTall,
  setBody,
  stops,
  unrolls
} from './stops.ts';

/** A pane that was dragged overshoots a little; one that opens by a tap does not. */
const bouncy = new Spring(0);
const soft = new Spring(0, 1, 420);
/** Greatest height of the picture of a day: as a share of the screen, and px. */
const TALLEST = { share: 0.46, px: 400 };
/** The pane rests when it is closer to its goal, px, and slower, px/s, than this. */
const THERE = 0.5;
const STILL = 5;

/** Current height of the pane, px; in landscape its width. */
let height = 0;
/** The goal for which the buttons on the map are drawn. */
let drawnFor = 0;
let spring = soft;
/** The running movement; null at rest. */
let swinging: object | null = null;
let held: { readonly y: number; readonly height: number; readonly speed: Speed } | null = null;
/** Zoom of the sky for each number of days. */
const ZOOMS: Readonly<Record<Span, number>> = { 1: ZOOM.day, 3: ZOOM.days };
let zoom = 1;
let zoomedTo: Span = 1;
let deep = false;

export const isMoving = (): boolean => swinging !== null || held !== null;
/** Whether the pane is above its middle stop, where all pages of a launch show. */
export const isDeep = (): boolean => deep;
function setDeep(is: boolean): void {
  if (is === deep) return;
  deep = is;
  render();
}
/** Zoom of the sky and its height, px, at the current height of the pane. */
export function unrolled(): { readonly zoom: number; readonly h: number } {
  const day = dayHeight();
  if (isWide()) return { zoom, h: day };
  if (isLandscape() || !unrolls()) return { zoom: S.page ? zoom : 0, h: day };
  const [, picture, middle, all] = launchStops();
  const open = clamp((height - picture) / (middle - picture));
  const above = clamp((height - middle) / Math.max(1, all - middle));
  const max = Math.min(frame.h * TALLEST.share, TALLEST.px);
  return { zoom: open < 1 ? open : zoom, h: Math.round(mix(day, max, above)) };
}

/** Writes the height to the page. */
function put(): void {
  const body = paneBody();
  if (!body || isWide()) cover(0);
  else if (isLandscape()) putBeside(body);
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
  cover(coverOf(height));
}

const stop = (): void => {
  swinging = null;
};
function swing(own: object, before: number): void {
  nextFrame(now => {
    if (swinging !== own || held) return;
    const isSwinging = spring.step(clamp((now - before) / 1000, 0, 0.05));
    moveTo(spring.x);
    if (isSwinging) {
      swing(own, now);
      return;
    }
    stop();
    render();
  });
}
/** Moves the pane to a height, starting at `speed`, px/s, or else at its current speed. */
function go(to: number, speed = 0, by = soft): void {
  const isThere = Math.abs(to - height) < THERE && Math.abs(speed) < STILL;
  if (isStill() || isThere) {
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

function zoomTo(span: Span): void {
  zoomedTo = span;
  const from = zoom;
  animate(
    'days',
    durations.days,
    share => {
      zoom = mix(from, ZOOMS[span], share);
      beat();
    },
    undefined,
    share => 1 - (1 - share) ** 2.2
  );
}
/** After every draw: moves the pane to the height of the state. Not while a finger holds the pane, or a point on the map, which would move. */
export function settle(): void {
  measure();
  const span = S.pane === 'launch' || isWide() ? S.span : 1;
  if (span !== zoomedTo) zoomTo(span);
  if (isWide()) {
    stop();
    deep = false;
    height = 0;
  }
  put();
  if (isWide()) return;
  scrollIfTall();
  if (held || S.route.isDragged) return;
  const to = goal();
  if (!swinging || Math.abs(spring.to - to) >= 1) go(to);
  if (to === drawnFor) return;
  /* the content of a new pane is measured after it is drawn, and then another number of buttons has room */
  drawnFor = to;
  render();
}
export function attachPane(el: HTMLElement | null): void {
  setBody(el);
  if (el) return;
  stop();
  height = 0;
  cover(0);
}

/* ---- dragging. `y` counts downwards, heights upwards ---- */
export function grab(y: number): void {
  stop();
  if (unrolls() && !S.page) {
    S.page = 'windgram';
    render();
  }
  held = { y, height, speed: new Speed() };
  held.speed.add(performance.now(), -y);
}
export function drag(y: number): void {
  if (!held) return;
  held.speed.add(performance.now(), -y);
  moveTo(follow(held.height + held.y - y, stops()));
}
export function drop(): void {
  if (!held) return;
  const speed = held.speed.now(performance.now());
  const all = stops();
  const to = rest(height, speed, all);
  held = null;
  const at = all.indexOf(to);
  if (at === 0) act('dismiss');
  else restAt(at);
  go(to, speed, at ? bouncy : soft);
  render();
}
