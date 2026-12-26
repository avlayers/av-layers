/** Animated movements of the camera, one at a time. Touch on the map stops them. */
import {
  edges,
  fitView,
  NO_SIDES,
  toScreen,
  WHOLE_WORLD,
  type Insets,
  type Range,
  type Size,
  type View
} from '@av/map';
import type { Pos } from '@av/pilot';
import { clamp, easeInOut, mix } from '@av/sky/math';
import { durations } from '@av/tokens';
import { render } from '../core/frames.ts';
import { animate, isAnimating, isStill, stopAnimation } from '../core/motion.ts';
import { frame } from '../core/size.ts';
import { assign, S, shownLayer, type Frame } from '../core/state.ts';
import { rests } from '../parts/pane/index.ts';

interface Screen {
  readonly size: Size;
  readonly range: Range;
  redraw(): void;
}
let screen: Screen = { size: { w: frame.w, h: frame.h, below: 0 }, range: WHOLE_WORLD, redraw() {} };
export const setScreen = (is: Screen): void => {
  screen = is;
};
/** Whether the map has its section from the app, which shows what was opened. */
let isOwn = false;
export const isOwnSection = (): boolean => isOwn;
/** The pilot moves the map. */
export function handOver(): void {
  stopAnimation('camera');
  isOwn = false;
}
export const isFlying = (): boolean => isAnimating('camera');
/** Space for half a mark, px. */
const SIDE = 42;
/** What lies over the map: the buttons at the top and at the lower right, the altitude of the wind on the left, and the legend, px. */
const insets = (): Insets => ({
  top: 62,
  right: 26,
  bottom: shownLayer() ? 78 : 24,
  left: S.map.wind ? 58 : 0
});

/** The size of the map once the pane has its next one. */
const settled = (): Size => ({ ...screen.size, ...rests() });
export function inSight([x, y]: Pos): boolean {
  const size = settled();
  const [px, py] = toScreen(S.map, size, x, y);
  const [right, floor] = edges(size);
  const { behind = NO_SIDES } = size;
  const { top, bottom, left } = insets();
  const isBetween = px > behind.left + left + SIDE && px < right - behind.right - SIDE;
  return isBetween && py > top + 8 && py < floor - Math.max(bottom, SIDE);
}

function move({ x, y, k }: View, ms: number): void {
  isOwn = true;
  const view = S.map;
  const from = { x: view.x, y: view.y, k: view.k };
  /* the 3D view covers the map and has a camera of its own */
  if (isStill() || S.relief) {
    stopAnimation('camera');
    Object.assign(view, { x, y, k });
    render();
    return;
  }
  /* zoom out a little on a long way */
  const far = (Math.hypot(x - from.x, y - from.y) * Math.min(from.k, k)) / 390;
  const rise = clamp(far - 1.2, 0, 1.6) * 0.5;
  animate(
    'camera',
    ms + 160 * Math.min(2, far),
    u => {
      view.x = mix(from.x, x, u);
      view.y = mix(from.y, y, u);
      view.k = from.k * (k / from.k) ** u * Math.exp(-rise * Math.sin(Math.PI * u));
      screen.redraw();
    },
    render,
    easeInOut
  );
}
/** Moves a place to the middle of the free part of the map. */
export function flyTo([x, y]: Pos, k = S.map.k): void {
  const { left, right } = rests().behind;
  move({ x: x + (right - left) / 2 / k, y, k }, durations.fly);
}
/** Moves the map to a place that is not open, and the 3D view as well. */
export function lookAt(at: Pos, k: number): void {
  if (S.relief) assign(S, { looksAt: at, fromLaunch: false });
  flyTo(at, k);
}
/** Shows all points above the pane at its next height. */
function fitTo(points: readonly Pos[], { pad, max }: Pick<Frame, 'pad' | 'max'>): void {
  if (!points.length) return;
  const to: View = fitView(points, settled(), screen.range, { pad, max, over: insets() });
  const { x, y, k } = S.map;
  if (Math.hypot(to.x - x, to.y - y) * to.k < 2 && Math.abs(to.k / k - 1) < 0.01) return;
  move(to, durations.fit);
}
/** What the pane covers at its next height, and the width of the screen. */
interface Free {
  readonly covered: number;
  readonly w: number;
}
const isSame = (a: Free, b: Free): boolean => Math.abs(a.covered - b.covered) < 2 && a.w === b.w;
/** The subject of the last render, and the free part of the map then. */
let framed: (Free & { readonly frame: Frame }) | null = null;
let seen: (Free & { readonly id: string }) | null = null;
/** The next render shows the subject of the pane again, also if nothing has changed. */
export const frameAgain = (): void => {
  framed = null;
};
/** Runs after every render: shows the subject of the pane, and again when the pane has a new height and covers it. */
export function keepFrame(): void {
  const { below, beside, behind } = rests();
  const free: Free = { covered: below + beside + behind.left + behind.right, w: frame.w };
  goBack();
  keepLaunch(free);
  const { frame: now } = S;
  if (!now) {
    framed = null;
    return;
  }
  const isShown = framed?.frame === now;
  if (isShown && isSame(framed!, free)) return;
  const points = now.points();
  if (!points) return;
  framed = { ...free, frame: now };
  if (!isShown || !(now.keep?.() ?? points).every(inSight)) fitTo(points, now);
}
/** Whether the middle of the map is in another section too. */
function isStillIn(to: View): boolean {
  const { size } = screen;
  const [px, py] = toScreen(to, size, S.map.x, S.map.y);
  return px > 0 && px < size.w && py > 0 && py < size.h;
}
/** Back to the section of a pane that is open again. Without a pane the map stays at a place that was not in the section, such as a found one. */
function goBack(): void {
  const { returnsTo: to, pane } = S;
  if (!to) return;
  S.returnsTo = null;
  if (pane || isStillIn(to)) move(to, durations.fit);
}
function keepLaunch(free: Free): void {
  const { site, pane } = S;
  const open = pane === 'launch' ? site : null;
  const isIn = open !== null && inSight(open.at);
  if (open && !isIn && seen?.id === open.id && !isSame(seen, free)) flyTo(open.at);
  seen = open && isIn ? { ...free, id: open.id } : null;
}
