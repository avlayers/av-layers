/** Where the map looks. Pure arithmetic on world units, screen pixels and zoom; no DOM. */
import { WORLD, type Pos } from '@av/pilot';

export interface View {
  /** World position in the middle of the free part of the map, and screen pixels per world unit. */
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
}
/** Where the free part of the map ends. It starts at the top left. */
export const edges = ({ w, h, below, beside = 0 }: Size): readonly [right: number, floor: number] => [
  w - beside,
  h - below
];
/** Bounds a map may not leave, and its farthest and closest zoom. */
export interface Range {
  readonly box: readonly [x0: number, y0: number, x1: number, y1: number];
  readonly most: number;
  readonly least: number;
  /** So much of nothing may show over the upper edge, px: it lies under the buttons, and no place at the edge has to. */
  readonly over?: number;
}
export const WHOLE_WORLD: Range = { box: [0, 0, WORLD, WORLD], least: 0.004, most: 45 };

export const toScreen = (view: View, size: Size, x: number, y: number): [number, number] => {
  const [w, h] = edges(size);
  return [(x - view.x) * view.k + w / 2, (y - view.y) * view.k + h / 2];
};
export const toWorld = (view: View, size: Size, px: number, py: number): Pos => {
  const [w, h] = edges(size);
  return [(px - w / 2) / view.k + view.x, (py - h / 2) / view.k + view.y];
};
/** What the free part of the map shows, with `margin` pixels around it. */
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
/** Pulls a view back inside its range. */
export function clampView(view: View, size: Size, range: Range): void {
  const { least, most, over = 0 } = range;
  const [x0, y0, x1, y1] = range.box;
  const [right, floor] = edges(size);
  view.k = hold(view.k, Math.max(least, right / (x1 - x0), floor / (y1 - y0)), most);
  const w = right / 2 / view.k;
  const h = floor / 2 / view.k;
  view.x = hold(view.x, x0 + w, x1 - w);
  view.y = hold(view.y, y0 + h - over / view.k, y1 - h);
}
/** Zooms by `factor` and keeps the ground under a pixel where it is. */
export function zoomAt(view: View, size: Size, range: Range, px: number, py: number, factor: number): void {
  const before = toWorld(view, size, px, py);
  view.k *= factor;
  clampView(view, size, range);
  const after = toWorld(view, size, px, py);
  view.x += before[0] - after[0];
  view.y += before[1] - after[1];
  clampView(view, size, range);
}
/** What lies over the edges of a map, px: buttons at the top and on the right, the credit at the bottom. */
const OVER = { top: 62, right: 26, bottom: 24 };
/** The view that shows all points, with room around them for names. */
export function fitView(
  points: readonly Pos[],
  size: Size,
  range: Range,
  { pad = 40, most = 7 }: { readonly pad?: number; readonly most?: number } = {}
): View {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const [right, floor] = edges(size);
  const k = Math.min(
    (right - OVER.right - pad * 2) / Math.max(x1 - x0, 1),
    (floor - OVER.top - OVER.bottom - pad * 1.3) / Math.max(y1 - y0, 1),
    most,
    range.most
  );
  const view = { x: 0, y: 0, k: Math.max(k, range.least) };
  view.x = (x0 + x1) / 2 + OVER.right / 2 / view.k;
  view.y = (y0 + y1) / 2 - (OVER.top - OVER.bottom) / 2 / view.k;
  clampView(view, size, range);
  return view;
}
/** Zoom as web maps count it, 512 px tiles. */
export const zoomOf = (k: number): number => Math.log2((k * WORLD) / 512);
export const scaleOf = (zoom: number): number => (512 * 2 ** zoom) / WORLD;
