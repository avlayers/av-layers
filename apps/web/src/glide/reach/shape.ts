/** The cells a wing reaches, made smooth enough to draw: how far inside each one is, and the height in hand there. */
import { isReached, type GlideMap } from '@av/pilot';

export interface Shape {
  /** Cells to a side. */
  readonly n: number;
  /** 1 well inside, 0 well outside, half at the edge. */
  readonly inside: Float32Array;
  /** Height over the ground on arrival, m; goes on a little beyond the edge. */
  readonly inHand: Float32Array;
}
/** Every value with its eight neighbours, the near ones counting more. The rim stays 0. */
function softened(values: Float32Array, n: number): Float32Array {
  const next = new Float32Array(n * n);
  for (let row = 1; row < n - 1; row++)
    for (let k = row * n + 1; k < row * n + n - 1; k++) {
      const beside = values[k - 1]! + values[k + 1]! + values[k - n]! + values[k + n]!;
      const across = values[k - n - 1]! + values[k - n + 1]! + values[k + n - 1]! + values[k + n + 1]!;
      next[k] = (values[k]! * 4 + beside * 2 + across) / 16;
    }
  return next;
}
/** In a cell nobody reaches but the smooth edge covers: what its neighbours have, or little, m. */
const LITTLE = 20;
function borrowed(inHand: Float32Array, height: Float32Array, n: number, k: number): number {
  const reached = [k - 1, k + 1, k - n, k + n].filter(at => isReached(height[at]!));
  if (!reached.length) return LITTLE;
  return reached.reduce((sum, at) => sum + inHand[at]!, 0) / reached.length;
}
/** Cells further outside than this are not covered by the edge. */
const COVERED = 0.2;
export function shapeOf({ reach: { height, ground } }: GlideMap): Shape {
  const { n, z } = ground;
  const reached = Float32Array.from(height, one => Number(isReached(one)));
  const inside = softened(softened(reached, n), n);
  const own = Float32Array.from(height, (one, k) => (isReached(one) ? one - z[k]! : -1));
  const inHand = own.map((value, k) => (value < 0 && inside[k]! > COVERED ? borrowed(own, height, n, k) : value));
  return { n, inside, inHand };
}
/** Between the middles of four cells; the picture ends with the last of them. */
export function valueAt(values: Float32Array, n: number, x: number, y: number): number {
  const cx = Math.max(0, Math.min(n - 1.01, x - 0.5));
  const cy = Math.max(0, Math.min(n - 1.01, y - 0.5));
  const [column, row] = [Math.floor(cx), Math.floor(cy)];
  const [u, v] = [cx - column, cy - row];
  const k = row * n + column;
  const above = values[k]! * (1 - u) + values[k + 1]! * u;
  const below = values[k + n]! * (1 - u) + values[k + n + 1]! * u;
  return above * (1 - v) + below * v;
}

type Cut = readonly [x: number, y: number];
/** The line where cells turn from reached to not reached, in cells: short pieces, one or two through every square of four. */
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
