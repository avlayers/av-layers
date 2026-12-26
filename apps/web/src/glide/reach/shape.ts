/** The reach smoothed for drawing: how far inside each cell is, and the height above the ground there. */
import { isReached, type GlideMap } from '@av/pilot';
import { bilinear } from '@av/sky/math';

export interface Shape {
  /** Cells per side. */
  readonly n: number;
  /** 1 inside, 0 outside, 0.5 at the edge. */
  readonly inside: Float32Array;
  /** Height above the ground on arrival, m. It continues a little beyond the edge. */
  readonly heights: Float32Array;
}
/** Weighted mean of each value and its eight neighbours. The outermost cells stay 0. */
function smoothed(values: Float32Array, n: number): Float32Array {
  const next = new Float32Array(n * n);
  for (let row = 1; row < n - 1; row++)
    for (let k = row * n + 1; k < row * n + n - 1; k++) {
      const beside = values[k - 1]! + values[k + 1]! + values[k - n]! + values[k + n]!;
      const across = values[k - n - 1]! + values[k - n + 1]! + values[k + n - 1]! + values[k + n + 1]!;
      next[k] = (values[k]! * 4 + beside * 2 + across) / 16;
    }
  return next;
}
/** The height of an unreached cell inside the smoothed edge: the mean of its neighbours, or this little, m. */
const MIN_HEIGHT = 20;
function heightFromNeighbours(inHand: Float32Array, height: Float32Array, n: number, k: number): number {
  const reached = [k - 1, k + 1, k - n, k + n].filter(at => isReached(height[at]!));
  if (!reached.length) return MIN_HEIGHT;
  return reached.reduce((sum, at) => sum + inHand[at]!, 0) / reached.length;
}
/** Cells farther outside than this are not covered by the smoothed edge. */
const EDGE = 0.2;
export function shapeOf({ reach: { height, ground } }: GlideMap): Shape {
  const { n, z } = ground;
  const reached = Float32Array.from(height, one => Number(isReached(one)));
  const inside = smoothed(smoothed(reached, n), n);
  const own = Float32Array.from(height, (one, k) => (isReached(one) ? one - z[k]! : -1));
  const inHand = own.map((value, k) =>
    value < 0 && inside[k]! > EDGE ? heightFromNeighbours(own, height, n, k) : value
  );
  return { n, inside, heights: inHand };
}
/** Interpolated between the centres of the cells. */
export const valueAt = (values: Float32Array, n: number, x: number, y: number): number =>
  bilinear(values, n, n, x - 0.5, y - 0.5);

type Cut = readonly [x: number, y: number];
/** The border between reached and unreached cells: one or two short lines through each square of four, in units of cells. */
export function edgeOf({ n, inside }: Shape): readonly (readonly [from: Cut, to: Cut])[] {
  const pieces: (readonly [Cut, Cut])[] = [];
  const isIn = (value: number): boolean => value > 0.5;
  const share = (a: number, b: number): number => (0.5 - a) / (b - a);
  for (let row = 0; row < n - 1; row++)
    for (let column = 0; column < n - 1; column++) {
      const k = row * n + column;
      const [nw, ne, sw, se] = [inside[k]!, inside[k + 1]!, inside[k + n]!, inside[k + n + 1]!];
      const cuts: Cut[] = [];
      if (isIn(nw) !== isIn(ne)) cuts.push([column + share(nw, ne), row]);
      if (isIn(ne) !== isIn(se)) cuts.push([column + 1, row + share(ne, se)]);
      if (isIn(sw) !== isIn(se)) cuts.push([column + share(sw, se), row + 1]);
      if (isIn(nw) !== isIn(sw)) cuts.push([column, row + share(nw, sw)]);
      if (cuts.length >= 2) pieces.push([cuts[0]!, cuts[1]!]);
      if (cuts.length === 4) pieces.push([cuts[2]!, cuts[3]!]);
    }
  return pieces;
}
