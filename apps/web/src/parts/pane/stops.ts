/**
 * The heights at which the pane rests. A launch has four: closed, the current hour, one page, and all pages. Other panes are as high as their
 * content, and some of them also rest with their head only, or without their open page. The list has half of the screen whatever is in it, so its
 * tabs stay in place.
 */
import { clamp } from '@av/air/math';
import { heights } from '@av/tokens';
import { PICTURE_H, SCALE_H } from '@av/charts';
import {
  BIG,
  foldPages,
  frame,
  inPane,
  isLandscape,
  isIn3d,
  isPaneBeside,
  isPaneFull,
  isShort,
  isWide,
  listWidth,
  paneWidth,
  S
} from '@av/state';
import { findPresent } from '../../dom/present.ts';
import { paneView, type PaneView } from '../panes.ts';
import { covered, leavesNoMap, NOTHING, type Cover } from './cover.ts';
import { safeTop } from '../../dom/measure.ts';

/** Height of the head of a launch, of its tabs and of the values above a chart, px. */
const { head: HEAD, hit: TABS, values: VALUES } = heights;
/** Height of the time bar before it is measured, px. */
const BAR = 2 * heights.hit;
/** Least height of a day, its height on a low screen, and its least and greatest height in the wide layout, px. */
const MIN_PICTURE = 120;
const SHORT_DAY = 218;
const WIDE_DAY = { min: 240, max: 540 };
/** Height of a button on the map with the space to the next one, and the space above and below all of them, px. */
const BUTTON = 52;
const AROUND = 12;
/** The map that stays visible above a picker, in buttons. */
const PICKER_ROWS = 3;
/** Height of a pane at half height, as a share of the screen. */
const HALF = 0.56;

const view = (): PaneView | null => paneView(inPane());
let body: HTMLElement | null = null;
export const paneBody = (): HTMLElement | null => body;
export function setBody(el: HTMLElement | null): void {
  body = el;
}
const page = (): HTMLElement | null => body && findPresent(body, '[data-pane-page]');
/** An element of the open page. */
export const findIn = (query: string): HTMLElement | null => page()?.querySelector<HTMLElement>(query) ?? null;

let bar = BAR;
/** Height of the open page, px. Rows of a list are added up, because the list itself scrolls. */
let content = 0;
/** The same without one of its pages, px. */
let contentAlone = 0;
/** Measures the time bar and the page once per draw: reading a size while the pane moves would force a layout in every frame. */
export function measure(): void {
  if (isWide()) bar = BIG.days;
  else bar = body?.parentElement?.querySelector<HTMLElement>('.timebar')?.offsetHeight ?? bar;
  const parts = [...(page()?.children ?? [])].flatMap(child =>
    child instanceof HTMLElement && 'list' in child.dataset ? [...child.children] : [child]
  );
  content = Math.round(parts.reduce((sum, part) => sum + part.getBoundingClientRect().height, 0));
  if (!S.page) contentAlone = content;
}
export const barHeight = (): number => (view()?.isAlone || (!isWide() && isIn3d()) ? 0 : bar);
/** What covers the map with the pane at a height, px. */
export const coverOf = (height: number): number => Math.round(height) + barHeight();
function fullHeight(): number {
  const above = isLandscape() ? 0 : safeTop() + (isShort() ? 8 : 14);
  return frame.h - barHeight() - above;
}
/** Height of the picture of a day at the middle stop, or beside the map in the room that is left. */
export function dayHeight(): number {
  const room = Math.max(MIN_PICTURE, fullHeight() - HEAD - TABS - VALUES);
  if (isLandscape()) return room;
  if (isWide()) return clamp(room - PICTURE_H - SCALE_H, WIDE_DAY.min, WIDE_DAY.max);
  return Math.min(room, isShort() ? SHORT_DAY : Math.round(clamp(frame.h * 0.345, 250, 300)));
}
/** Greatest height of the picture of a day, and of the start of the next chart below it, px. */
const TALLEST = 560;
const NEXT = 72;
/** Height of the picture of a day on the full screen of a phone. */
export const tallHeight = (): number => clamp(fullHeight() - HEAD - TABS - VALUES - NEXT, dayHeight(), TALLEST);
/** Height of the picture of an hour. */
export const pictureHeight = (): number => (isLandscape() ? Math.max(MIN_PICTURE, fullHeight() - HEAD) : PICTURE_H);

/** After every draw: lets a page that is higher than the screen scroll, unless a part of it scrolls. */
export function scrollIfTall(): void {
  const scrolls = !view()?.scrolls && content > fullHeight() + 1;
  const panel = page();
  panel?.toggleAttribute('data-scroll', scrolls);
  if (panel && view()?.folds) {
    const folded = S.folded && !isPaneBeside();
    for (const part of panel.children) if (part instanceof HTMLElement && !part.matches('.head')) part.inert = folded;
  }
}

/** A launch has fixed stops. While it is being named only its head shows, so the map stays visible above the keyboard. */
export const unrolls = (): boolean => inPane() === 'launch' && !S.naming;
export const launchStops = (): readonly [gone: number, picture: number, day: number, all: number] => [
  0,
  HEAD + PICTURE_H,
  HEAD + TABS + VALUES + dayHeight(),
  fullHeight()
];
export function stops(): readonly number[] {
  /* a pane beside the map comes from the right and has one width; the picker of the wide layout is on the map */
  if (!inPane()) return [0];
  if (isPaneBeside()) return [0, paneWidth()];
  if (unrolls()) return launchStops();
  const max = Math.min(content, fullHeight());
  const { half, folds } = view() ?? {};
  const isBelowPage = S.page !== null && contentAlone > HEAD && contentAlone < max;
  if (folds && content > HEAD + 40) return [0, HEAD, ...(isBelowPage ? [contentAlone] : []), max];
  if (!half) return [0, max];
  const middle = Math.round(frame.h * HALF);
  return max > middle + 40 ? [0, middle, max] : [0, middle];
}
function stopNow(): number {
  if (!unrolls()) return S.tall ? 2 : 1;
  if (S.tall) return 3;
  return S.page ? 2 : 1;
}
/** Height of the pane in the current state. */
export function goal(): number {
  const all = stops();
  if (view()?.folds && !isPaneBeside()) return S.folded ? all[1]! : all.at(-1)!;
  return all[Math.min(stopNow(), all.length - 1)]!;
}
/** Sets the state for a stop above 0 where a drag has ended. One stop above the last is a pull for more. */
export function restAt(stop: number): void {
  if (S.isPicking) return;
  const { length } = stops();
  const at = Math.min(stop, length - 1);
  const { folds, firstPage } = view() ?? {};
  const isBelowPage = unrolls() ? at === 1 : at === 2 && length > 3;
  if (isBelowPage) foldPages();
  S.tall = !folds && at === (unrolls() ? 3 : 2);
  S.folded = folds === true && at === 1 && length > 2;
  if (stop > at) S.page ??= firstPage?.() ?? null;
}
/** The part of the map under a pane beside it at a width, px. In the wide layout the time bar is below the map. */
export function coverBeside(width: number): Cover {
  const wide = Math.round(width);
  if (isWide()) return { ...NOTHING, behind: { left: listWidth(), right: wide, down: paneBody()?.offsetHeight ?? 0 } };
  return { ...NOTHING, below: barHeight(), beside: wide };
}
/** The covered part of the map in the current state. */
export const rests = (): Cover => (isPaneBeside() ? coverBeside(goal()) : { ...NOTHING, below: coverOf(goal()) });
const hides = ({ below }: Cover): boolean => (isWide() ? isPaneFull() : leavesNoMap(below, frame.h));
/** Whether the pane covers the whole map in the current state. */
export const hidesMap = (): boolean => hides(rests());
/** Whether nothing of the map can be seen now, also while a pane moves. It is not drawn then, and loads nothing. */
export const isMapHidden = (): boolean => (S.full !== null && !isWide()) || hides(covered());
/** How many buttons have room below each other on the map above the pane. Beside the pane they are in a row. */
export const buttonRows = (): number =>
  isPaneBeside() ? Infinity : Math.floor((frame.h - goal() - barHeight() - AROUND) / BUTTON);
/** Greatest height of a picker, so that its effect on the map can be seen. */
export const pickerHeight = (): number =>
  isPaneBeside() ? fullHeight() : frame.h - barHeight() - AROUND - PICKER_ROWS * BUTTON;
/** The legend takes the room of its open launch or route on a lower map, in buttons. */
const LEGEND_ROWS = 5;
export const hasLegend = (): boolean => !isIn3d() && buttonRows() >= LEGEND_ROWS;
