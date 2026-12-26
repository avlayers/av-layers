/** The heights at which the pane rests. A launch has four: closed, the current hour, one page, and all pages. Other panes are as high as their content. */
import { clamp } from '@av/sky/math';
import { heights } from '@av/tokens';
import { findPresent } from '../../core/present.ts';
import { frame, isLandscape, isPaneBeside, isShort, isWide, paneWidth } from '../../core/size.ts';
import { S } from '../../core/state.ts';
import { PICTURE_H } from '../../paint/sheet.ts';
import { paneView } from '../panes.ts';
import { leavesNoMap, type Cover } from './cover.ts';

/** Height of the time bar before it is measured, of the head of a launch and of its tabs, px. */
const BAR = 88;
const { head: HEAD, hit: TABS } = heights;
/** Least height of a picture beside the map, and of the map above an open page and with a card on it, px. */
const MIN_PICTURE = 120;
const MIN_MAP = 160;
const MIN_MAP_FOR_CARD = 290;
/** Height of a pane at half height, as a share of the screen. */
const HALF = 0.56;

let body: HTMLElement | null = null;
export const paneBody = (): HTMLElement | null => body;
export function setBody(el: HTMLElement | null): void {
  body = el;
}
const page = (): HTMLElement | null => body && findPresent(body, '[data-pane-page]');
/** An element of the open page. */
export const findIn = (query: string): HTMLElement | null => page()?.querySelector<HTMLElement>(query) ?? null;

/** Height of the notch, px. It does not change while the app is open. */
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
/** Height of a card above the pane, px. */
let card = 0;
/** Measures what is beside the pane once per draw: reading a size while the pane moves would force a layout in every frame. */
export function measure(): void {
  const panel = body?.parentElement;
  bar = panel?.querySelector<HTMLElement>('.timebar')?.offsetHeight ?? bar;
  card = isLandscape() ? 0 : (panel?.parentElement?.querySelector<HTMLElement>('[data-card]')?.offsetHeight ?? 0);
}
export const barHeight = (): number => (paneView(S.pane)?.timeless ? 0 : bar);
/** What covers the map with the pane at a height, px. */
export const coverOf = (height: number): number => Math.round(height) + barHeight() + card;
export function fullHeight(): number {
  const above = isLandscape() ? 0 : safeTop() + (isShort() ? 8 : 14);
  return frame.h - barHeight() - above;
}
/** Height of the picture of a day at the middle stop. */
export function dayHeight(): number {
  if (isLandscape()) return Math.max(MIN_PICTURE, fullHeight() - HEAD - TABS);
  return isShort() ? 218 : Math.round(clamp(frame.h * 0.345, 250, 300));
}
/** Height of the picture of an hour. */
export const pictureHeight = (): number => (isLandscape() ? Math.max(MIN_PICTURE, fullHeight() - HEAD) : PICTURE_H);

/** Height of the open page. Rows of a list are added up, because the list itself scrolls. */
function contentHeight(): number {
  const parts = [...(page()?.children ?? [])].flatMap(child =>
    child instanceof HTMLElement && 'list' in child.dataset ? [...child.children] : [child]
  );
  return Math.round(parts.reduce((sum, part) => sum + part.getBoundingClientRect().height, 0));
}

/** After every draw: lets a page that is higher than the screen scroll, unless a part of it scrolls. */
export function scrollIfTall(): void {
  const scrolls = !paneView(S.pane)?.scrolls && contentHeight() > fullHeight() + 1;
  page()?.toggleAttribute('data-scroll', scrolls);
}

/** A launch has fixed stops. While it is being named only its head shows, so the map stays visible above the keyboard. */
export const unrolls = (): boolean => S.pane === 'launch' && !S.naming;
export const launchStops = (): readonly [gone: number, picture: number, day: number, all: number] => [
  0,
  HEAD + PICTURE_H,
  HEAD + TABS + dayHeight(),
  fullHeight()
];
export function stops(): readonly number[] {
  if (!S.pane) return [0];
  /* in landscape the pane comes from the right and has one width */
  if (isLandscape()) return [0, paneWidth()];
  if (unrolls()) return launchStops();
  const content = contentHeight();
  const max = Math.min(content, fullHeight());
  /* the last part of some panes is hidden until the pane is pulled up */
  const later = findIn('[data-later]');
  if (later) return [0, Math.min(max, content - later.offsetHeight), max];
  const half = frame.h * HALF;
  return paneView(S.pane)?.half && content > half + 40 ? [0, Math.round(half), max] : [0, max];
}
function stopNow(): number {
  if (!unrolls()) return S.tall ? 2 : 1;
  if (S.tall) return 3;
  return S.page ? 2 : 1;
}
/** Height of the pane in the current state. */
export function goal(): number {
  const all = stops();
  return all[Math.min(stopNow(), all.length - 1)]!;
}
/** The covered part of the map at that height. */
export function rests(): Cover {
  if (isWide()) return [0, 0];
  if (isLandscape()) return [barHeight(), goal()];
  return [coverOf(goal()), 0];
}
/** Whether the pane covers the whole map. */
export const hidesMap = (): boolean => leavesNoMap(rests()[0], frame.h);
/** Whether the pane leaves a map of at least this height, px. */
const leaves = (height: number): boolean => isPaneBeside() || frame.h - goal() - barHeight() >= height;
/** Whether the map above the pane has room for only one button. */
export const isTight = (): boolean => !leaves(MIN_MAP);
/** Whether a card fits between the pane and the buttons of the map. */
export const hasRoomForCard = (): boolean => leaves(MIN_MAP_FOR_CARD);
