/** The size of the app, and the layout that follows from it. */
import { clamp } from '@av/air/math';
import { S, type Pane } from './state.ts';

export const frame = { w: 390, h: 844 };
/** Least size of the wide layout, px. At this width the map between the list and a pane is as wide as on a large phone. */
const WIDE = { w: 1180, h: 480 };
/** Height of the open keyboard, px. The layout ignores it, because a change of the layout would remove the focused field. */
let keyboard = 0;
/** Returns false if it was that height already. */
export function setKeyboard(px: number): boolean {
  if (px === keyboard) return false;
  keyboard = px;
  return true;
}
const height = (): number => frame.h + keyboard;
/** The wide layout: the map with a pane beside it, and with the list of launches. */
export const isWide = (): boolean => frame.w >= WIDE.w && height() >= WIDE.h;
/** A phone in landscape: the pane slides in beside the map. */
export const isLandscape = (): boolean => height() < WIDE.h && frame.w > height() * 1.25;
/** Whether the pane is beside the map and not over its lower part. */
export const isPaneBeside = (): boolean => isWide() || isLandscape();
/** Width of a pane beside the map: a share of the screen, and its limits, px. */
export function paneWidth(): number {
  if (!isPaneBeside()) return frame.w;
  return Math.round(isWide() ? clamp(frame.w * 0.3, 390, 480) : clamp(frame.w * 0.48, 320, 410));
}
/** Sizes of the wide layout, px: the list, the layer picker, and the row of days. */
export const BIG = { list: 330, layers: 360, days: 88 } as const;
/** Width of the list beside the map, 0 while it is closed. */
export const listWidth = (): number => (isWide() && S.hasList ? BIG.list : 0);
/** What the pane shows. The layer picker covers it on a phone, and has a place of its own in the wide layout. */
export type InPane = Pane | 'layers';
export const inPane = (): InPane | null => (S.isPicking && !isWide() ? 'layers' : S.pane);
/** Whether the pane covers the whole map. In the wide layout only a launch does. While layers are picked the map stays in sight. */
export const isPaneFull = (): boolean => S.tall && !S.isPicking && (!isWide() || S.pane === 'launch');
/** On short screens panes are lower. */
export const isShort = (): boolean => frame.h < 740;
