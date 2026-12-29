/** Arithmetic of the camera: world units, screen pixels and zoom. */
import { WORLD, type Pos } from '@av/pilot';

export interface View {
  /** World position at the centre of the free part of the map, and px per world unit. */
  x: number;
  y: number;
  k: number;
}
export interface Size {
  readonly w: number;
  readonly h: number;
  /** Pixels a pane covers at the bottom. */
  readonly below: number;
  /** And on the right. */
  readonly beside?: number;
  /** Pixels behind columns at the sides. The map stays in place for them. */
  readonly behind?: Sides;
}
export interface Sides {
  readonly left: number;
  readonly right: number;
  /** Lower end of the right one, px from the top. Without it the column is as high as the map. */
  readonly down?: number;
}
export const NO_SIDES: Sides = { left: 0, right: 0 };
/** Right and lower edge of the free part of the map. When the screen turns, the pane can be higher than the map for a moment. */
export const edges = ({ w, h, below, beside = 0 }: Size): readonly [right: number, floor: number] => [
  Math.max(0, w - beside),
  Math.max(0, h - below)
];
/** The left and the right end of the free part of the map at a height, px. */
export function freeAt(size: Size, py: number): readonly [left: number, right: number] {
  const { left, right, down = Infinity } = size.behind ?? NO_SIDES;
  const [end] = edges(size);
  return [left, py < down ? end - right : end];
}
/** The box a map stays in, and its smallest and largest scale. */
export interface Range {
  readonly box: readonly [x0: number, y0: number, x1: number, y1: number];
  readonly max: number;
  readonly min: number;
  /** Pixels of empty space allowed above the upper edge, for places that would be below the buttons. */
  readonly over?: number;
}
export const WHOLE_WORLD: Range = { box: [0, 0, WORLD, WORLD], min: 0.004, max: 45 };

export const toScreen = (view: View, size: Size, x: number, y: number): [number, number] => {
  const [w, h] = edges(size);
  return [(x - view.x) * view.k + w / 2, (y - view.y) * view.k + h / 2];
};
export const toWorld = (view: View, size: Size, px: number, py: number): Pos => {
  const [w, h] = edges(size);
  return [(px - w / 2) / view.k + view.x, (py - h / 2) / view.k + view.y];
};
/** The box the free part of the map shows, with `margin` px around it. */
export function viewBounds(view: View, size: Size, margin = 0): [number, number, number, number] {
  const [right, floor] = edges(size);
  return [...toWorld(view, size, -margin, -margin), ...toWorld(view, size, right + margin, floor + margin)] as [
    number,
    number,
    number,
    number
  ];
}

const hold = (v: number, lo: number, hi: number): number => (lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));
/** Moves a view back into its range. Behind a column the map may end, so that a place at its edge can be beside the column. */
export function clampView(view: View, size: Size, range: Range): void {
  const { min, max, over = 0 } = range;
  const { behind = NO_SIDES } = size;
  const [x0, y0, x1, y1] = range.box;
  const [right, floor] = edges(size);
  view.k = hold(view.k, Math.max(min, right / (x1 - x0), floor / (y1 - y0)), max);
  const w = right / 2 / view.k;
  const h = floor / 2 / view.k;
  const wraps = x1 - x0 >= WORLD;
  view.x = wraps
    ? hold(view.x, x0 - WORLD / 2, x1 + WORLD / 2)
    : hold(view.x, x0 + w - behind.left / view.k, x1 - w + behind.right / view.k);
  view.y = hold(view.y, y0 + h - over / view.k, y1 - h);
}
/** Zooms by `factor` and keeps the place under a pixel. */
export function zoomAt(view: View, size: Size, range: Range, px: number, py: number, factor: number): void {
  const before = toWorld(view, size, px, py);
  view.k *= factor;
  clampView(view, size, range);
  const after = toWorld(view, size, px, py);
  view.x += before[0] - after[0];
  view.y += before[1] - after[1];
  clampView(view, size, range);
}
/** What lies over the edges of the map, px. */
export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}
/** On a small map the points get this share of the space between the insets, and of the whole map, or they would be too close together. */
const LEAST = { free: 0.75, whole: 0.35 };
/** Space for the points in one direction, px. */
const roomIn = (all: number, over: number, pad: number): number =>
  Math.max(all - over - pad, (all - over) * LEAST.free, all * LEAST.whole);
export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
/** The view that shows all points, with room around them for names. */
export function fitView(
  points: readonly Pos[],
  size: Size,
  range: Range,
  { pad = 40, max = 7, over = NO_INSETS }: { readonly pad?: number; readonly max?: number; readonly over?: Insets } = {}
): View {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const { behind = NO_SIDES } = size;
  const [right, floor] = edges(size);
  const free = right - behind.left - behind.right;
  const wide = roomIn(free, over.left + over.right, pad * 2);
  const high = roomIn(floor, over.top + over.bottom, pad * 1.3);
  const k = Math.min(wide / Math.max(x1 - x0, 1), high / Math.max(y1 - y0, 1), max, range.max);
  const view = { x: 0, y: 0, k: Math.max(k, range.min) };
  view.x = (x0 + x1) / 2 + (behind.right + over.right - behind.left - over.left) / 2 / view.k;
  view.y = (y0 + y1) / 2 - (over.top - over.bottom) / 2 / view.k;
  clampView(view, size, range);
  return view;
}
/** Zoom as web maps count it, with 512 px tiles. */
export const zoomOf = (k: number): number => Math.log2((k * WORLD) / 512);
export const scaleOf = (zoom: number): number => (512 * 2 ** zoom) / WORLD;
