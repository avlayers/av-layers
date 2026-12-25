/** Where the pane can rest. A launch has four stops: gone, the picture of this hour, one page of the day, and everything. Other panes are as high as their content. */
import { clamp } from '@av/sky/math';
import { frame, isBeside, isLow, isShort, isWide, paneWidth } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { PICTURE_H } from '../../paint/text.ts';
import { paneView } from '../panes.ts';
import type { Cover } from './cover.ts';

/** The bar of time before it is on the page, the head of a launch and the names of its pages, px. */
const BAR = 88;
const HEAD = 50;
const TABS = 44;
/** Least height of a picture beside the map, and of the map above an open page, px. */
const LEAST_PICTURE = 120;
const LEAST_MAP = 160;
/** Share of the screen for the list of launches. */
const HALF = 0.56;

let body: HTMLElement | null = null;
export const paneBody = (): HTMLElement | null => body;
export function setBody(el: HTMLElement | null): void {
  body = el;
}
const page = (): HTMLElement | null => body?.querySelector<HTMLElement>('[data-pane-page]:not([data-ghost])') ?? null;
/** Something on the open page. */
export const findIn = (query: string): HTMLElement | null => page()?.querySelector<HTMLElement>(query) ?? null;

/** Pixels the phone keeps for itself at the top. They do not change while the app is open. */
let notch: number | null = null;
function safeTop(): number {
  if (notch !== null) return notch;
  const probe = Object.assign(document.createElement('div'), { className: 'safe-top' });
  document.body.append(probe);
  notch = probe.offsetHeight;
  probe.remove();
  return notch;
}
let bar = BAR;
/** Measures the time bar. Once per draw, because reading a size while the pane moves forces a layout in every frame. */
export function measureBar(): void {
  bar = body?.parentElement?.querySelector<HTMLElement>('.timebar')?.offsetHeight ?? bar;
}
/** Some panes have no time bar under them. */
export const barHeight = (): number => (paneView(S.pane)?.timeless ? 0 : bar);
/** The most a pane can cover. */
export function fullHeight(): number {
  const above = isLow() ? 0 : safeTop() + (isShort() ? 8 : 14);
  return frame.h - barHeight() - above;
}
/** Height of the day by height at its middle stop. */
export function dayHeight(): number {
  if (isLow()) return Math.max(LEAST_PICTURE, fullHeight() - HEAD - TABS);
  return isShort() ? 218 : Math.round(clamp(frame.h * 0.345, 250, 300));
}
/** And of the picture of one hour. */
export const pictureHeight = (): number => (isLow() ? Math.max(LEAST_PICTURE, fullHeight() - HEAD) : PICTURE_H);

/** Height of everything on the open page. Parts of a list count one by one, because the list itself scrolls. */
function contentHeight(): number {
  const parts = [...(page()?.children ?? [])].flatMap(child =>
    child instanceof HTMLElement && 'list' in child.dataset ? [...child.children] : [child]
  );
  return Math.round(parts.reduce((sum, part) => sum + part.getBoundingClientRect().height, 0));
}

/** After every draw: a pane that is higher than the screen scrolls. A launch and the list of launches do that inside of them. */
export function scrollIfTall(): void {
  const isFixed = S.pane === 'launch' || S.pane === 'board';
  page()?.toggleAttribute('data-scroll', !isFixed && contentHeight() > fullHeight() + 1);
}

/** A launch unrolls through fixed stops; while it is named only its head stays, so the map shows above the keyboard. */
export const unrolls = (): boolean => S.pane === 'launch' && !S.naming;
/** The four stops of a launch. */
export const launchStops = (): readonly [gone: number, picture: number, day: number, all: number] => [
  0,
  HEAD + PICTURE_H,
  HEAD + TABS + dayHeight(),
  fullHeight()
];
export function stops(): readonly number[] {
  if (!S.pane) return [0];
  /* sideways it comes from the right, at once as wide as it gets */
  if (isLow()) return [0, paneWidth()];
  if (unrolls()) return launchStops();
  const content = contentHeight();
  const most = Math.min(content, fullHeight());
  /* the last part of some panes waits below the edge until the pane is pulled up */
  const later = findIn('[data-later]');
  if (later) return [0, Math.min(most, content - later.offsetHeight), most];
  const half = frame.h * HALF;
  return S.pane === 'board' && content > half + 40 ? [0, Math.round(half), most] : [0, most];
}
/** Number of the stop that the state asks for. */
function stopNow(): number {
  if (!unrolls()) return S.tall ? 2 : 1;
  if (S.tall) return 3;
  return S.page ? 2 : 1;
}
/** Where the pane goes. */
export function goal(): number {
  const all = stops();
  return all[Math.min(stopNow(), all.length - 1)]!;
}
/** What will be covered once the pane rests. */
export function rests(): Cover {
  if (isWide()) return [0, 0];
  if (isLow()) return [barHeight(), goal()];
  return [goal() + barHeight(), 0];
}
/** The map above an open page is too low for more than one button. */
export const isTight = (): boolean => !isBeside() && S.page !== null && frame.h - goal() - barHeight() < LEAST_MAP;
