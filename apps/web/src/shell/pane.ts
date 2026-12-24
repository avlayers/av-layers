/**
 * The bottom pane hangs on a spring: a thumb pulls it, it stretches past its ends, a flick throws it to the next stop.
 * A launch has four stops: gone, the picture of this hour, one page of the day, and everything on the full screen. Pulling from the picture
 * to the day unrolls the sky in step with the thumb. Other panes are as high as their content.
 */
import { clamp, mix } from '@av/sky/math';
import { follow, rest, Speed, Spring } from '@av/ui';
import { beat } from '../core/beat.ts';
import { animate, calm, inOut } from '../core/motion.ts';
import { act, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import type { LaunchPage } from '../core/state.ts';
import { PICTURE_H } from '../paint/text.ts';
import { frame, isBeside, isLow, isShort, isWide, paneWidth } from './size.ts';

/** The bar of time, px. */
export const BAR = 87;
const HEAD = 50;
const TABS = 38;
const bouncy = new Spring(0);
const soft = new Spring(0, 1, 420);

/** What the pane and the bar cover of the map; it keeps its middle in the rest. */
type Cover = readonly [below: number, beside: number];
let covers: Cover = [0, 0];
const covering = new Set<(...covers: Cover) => void>();
export const onCover = (listener: (...covers: Cover) => void): void => {
  covering.add(listener);
};
export const covered = (): Cover => covers;
function cover(below: number, beside = 0): void {
  if (below === covers[0] && beside === covers[1]) return;
  covers = [below, beside];
  for (const listener of covering) listener(below, beside);
}

let body: HTMLElement | null = null;
let height = 0;
let deep = false;
let held: { readonly y: number; readonly h: number; readonly speed: Speed } | null = null;
let frameId = 0;
let before = 0;
let spring = soft;
let zoomed = 1;
let scrolling = 0;

const find = (query: string): HTMLElement | null =>
  body?.querySelector<HTMLElement>(`[data-pane-page]:not([data-ghost]) ${query}`) ?? null;
/** A launch unrolls through fixed stops; while it is named only its head stays, so the map shows above the keyboard. */
const unrolls = (): boolean => S.pane === 'launch' && !S.naming;

let notch: number | null = null;
function safeTop(): number {
  if (notch === null) {
    const probe = document.createElement('div');
    probe.className = 'safe-top';
    document.body.append(probe);
    notch = probe.offsetHeight;
    probe.remove();
  }
  return notch;
}
const barHeight = (): number =>
  body?.parentElement?.querySelector<HTMLElement>('.timebar')?.offsetHeight ?? (S.full ? 0 : BAR);
/** The most a pane can cover. */
export const full = (): number => frame.h - barHeight() - (isLow() ? 0 : safeTop() + (isShort() ? 8 : 14));
function content(): number {
  const page = body?.querySelector<HTMLElement>('[data-pane-page]:not([data-ghost])');
  let sum = 0;
  for (const child of page?.children ?? [])
    for (const part of child instanceof HTMLElement && 'list' in child.dataset ? child.children : [child])
      sum += part.getBoundingClientRect().height;
  return Math.round(sum);
}
/** Height of the day by height at its middle stop. */
export const dayHeight = (): number =>
  isLow() ? Math.max(120, full() - HEAD - TABS) : isShort() ? 226 : Math.round(clamp(frame.h * 0.345, 250, 300));
/** And of the picture of one hour. */
export const pictureHeight = (): number => (isLow() ? Math.max(120, full() - HEAD) : PICTURE_H);

function stops(): readonly number[] {
  if (!S.pane) return [0];
  if (isLow()) return [0, paneWidth()]; /* sideways it comes from the right, at once as wide as it gets */
  if (unrolls()) return [0, HEAD + PICTURE_H, HEAD + TABS + dayHeight(), full()];
  const n = content();
  const most = Math.min(n, full());
  const half = frame.h * 0.56;
  const later = find('[data-later]');
  if (later)
    return [
      0,
      Math.min(most, n - later.offsetHeight),
      most
    ]; /* the last part waits below the edge until the pane is pulled up */
  return S.pane === 'board' && n > half + 40 ? [0, Math.round(half), most] : [0, most];
}
export function goal(): number {
  const all = stops();
  const i = unrolls() ? (S.tall ? 3 : S.page ? 2 : 1) : S.tall ? 2 : 1;
  return all[Math.min(i, all.length - 1)]!;
}
/** The map above an open page is too low for more than one button. */
export const isTight = (): boolean => !isBeside() && S.page !== null && frame.h - goal() - BAR < 160;
/** What will be covered once the pane rests. */
export const rests = (): Cover =>
  isWide() ? [0, 0] : isLow() ? [barHeight(), goal()] : [goal() + (covers[0] ? BAR : 0), 0];
/** How far the sky is unrolled (0 this hour, 1 the day, 2 the week) and how high it is drawn, for the height the pane has now. */
export function unrolled(): { readonly zoom: number; readonly h: number } {
  if (isWide()) return { zoom: zoomed, h: dayHeight() }; /* room enough for the day, always */
  if (isLow() || !unrolls()) return { zoom: S.page ? zoomed : 0, h: dayHeight() };
  const [, low, middle, high] = stops() as [number, number, number, number];
  const zoom = clamp((height - low) / (middle - low));
  return {
    zoom: zoom < 1 ? zoom : zoomed,
    h: Math.round(
      mix(dayHeight(), Math.min(frame.h * 0.46, 400), clamp((height - middle) / Math.max(1, high - middle)))
    )
  };
}
/** Above the middle stop every page of a launch is there, below it only the open one. */
export const isDeep = (): boolean => deep;
const isMoving = (): boolean => frameId !== 0 || held !== null;

const turn = (now: boolean): void => {
  if (now !== deep) {
    deep = now;
    render();
  }
};
function put(h: number): void {
  height = h;
  if (!body || isWide()) {
    cover(0);
    return;
  }
  const wide = `${Math.max(0, h).toFixed(1)}px`;
  if (isLow()) {
    body.closest<HTMLElement>('.app')!.style.setProperty('--beside', wide);
    body.style.setProperty('--open', S.page ? '1' : '0');
    turn(S.page !== null && S.tall);
    cover(barHeight(), Math.round(h));
    beat();
    return;
  }
  body.style.setProperty('--h', wide);
  if (unrolls()) {
    const [, low, middle] = stops() as [number, number, number];
    body.style.setProperty('--open', clamp((h - low) / (middle - low)).toFixed(3));
    turn(!!S.page && h > middle + 3);
  } else deep = false;
  cover(Math.round(h) + barHeight());
  beat();
}
function stop(): void {
  if (frameId) cancelAnimationFrame(frameId);
  frameId = 0;
}
function tick(now: number): void {
  frameId = 0;
  if (held) return;
  const more = spring.step(clamp((now - before) / 1000, 0, 0.05));
  before = now;
  put(spring.x);
  if (more) frameId = requestAnimationFrame(tick);
  else beat();
}
function go(to: number, speed = 0, by = soft): void {
  if (calm() || (Math.abs(to - height) < 0.5 && Math.abs(speed) < 5)) {
    stop();
    put(to);
    return;
  }
  if (!frameId || by !== spring || speed) {
    by.v = speed || (frameId ? spring.v : 0);
    by.x = height;
    spring = by;
  }
  spring.to = to;
  if (!frameId) {
    before = performance.now();
    frameId = requestAnimationFrame(tick);
  }
}

let lastWeek = false;
/** After every draw: go where the state says, unless a thumb holds the pane. */
export function settle(): void {
  const week = S.week && S.pane === 'launch';
  if (week !== lastWeek) {
    lastWeek = week;
    const from = zoomed;
    animate(
      'week',
      460,
      u => {
        zoomed = mix(from, week ? 2 : 1, u);
        beat();
      },
      undefined,
      u => 1 - (1 - u) ** 2.2
    );
  }
  if (isWide()) {
    stop();
    height = 0;
    deep = false;
    put(0);
    return;
  }
  put(height);
  if (held) return;
  const to = goal();
  if (!frameId || Math.abs(spring.to - to) >= 1) go(to);
}
export function attachPane(el: HTMLElement | null): void {
  body = el;
  if (!el) {
    stop();
    height = 0;
    cover(0);
  }
}

/* ---- one long story: the names of the pages are places in it ---- */
const story = (): HTMLElement | null => find('.story');
const placeOf = (page: LaunchPage | null): number => find(`[data-section="${page ?? 'sky'}"]`)?.offsetTop ?? 0;
export function scrollTo(page: LaunchPage): void {
  const el = story();
  if (!el) return;
  const from = el.scrollTop;
  const to = Math.min(placeOf(page), el.scrollHeight - el.clientHeight);
  scrolling = performance.now() + 420;
  animate(
    'story',
    340,
    u => {
      el.scrollTop = mix(from, to, u);
    },
    undefined,
    inOut
  );
}
/** The name lights up for what you are reading. */
export function onStoryScroll(): void {
  const el = story();
  if (!el || !S.tall || performance.now() < scrolling || isMoving()) return;
  let page: LaunchPage = 'sky';
  for (const part of el.querySelectorAll<HTMLElement>('[data-section]'))
    if (part.offsetTop <= el.scrollTop + el.clientHeight * 0.3) page = part.dataset['section'] as LaunchPage;
  if (page !== S.page) {
    S.page = page;
    render();
  }
}

/* ---- a thumb on it ---- */
export function grab(y: number): void {
  stop();
  if (unrolls() && !S.page) {
    S.page = 'sky';
    render();
  }
  held = { y, h: height, speed: new Speed() };
  held.speed.add(performance.now(), -y);
}
export function drag(y: number): void {
  if (!held) return;
  held.speed.add(performance.now(), -y);
  put(follow(held.h + held.y - y, stops()));
}
export function drop(): void {
  if (!held) return;
  const speed = held.speed.now(performance.now());
  const all = stops();
  const to = rest(height, speed, all);
  const i = all.indexOf(to);
  held = null;
  if (i === 0) {
    act('close');
    go(0, speed, soft);
    return;
  }
  if (unrolls()) {
    if (i === 1) {
      S.page = null;
      S.week = false;
    }
    S.tall = i === 3;
  } else S.tall = i === 2;
  go(to, speed, bouncy);
  render();
}
