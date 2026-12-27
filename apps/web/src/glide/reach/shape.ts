/** The reach smoothed for drawing: how far inside or outside each cell is, and the height above the ground there. */
import { isReached, type GlideMap } from '@av/pilot';
import { bilinear } from '@av/sky/math';

export interface Shape {
  /** Cells per side. */
  readonly n: number;
  /** 1 inside, 0 outside, 0.5 at the edge. */
  readonly inside: Float32Array;
  /** Height above the ground on arrival, m. It continues a little beyond the edge. */
  readonly heights: Float32Array;
  /** Distance from the edge outside, in cells; 0 inside. */
  readonly away: Float32Array;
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
/** Farther than any distance, in cells. */
const FAR = 1e4;
/** The way over the neighbours, from the upper left and then from the lower right. The outermost cells stay far. */
function awayFrom(inside: Float32Array, n: number): Float32Array {
  const away = inside.map(value => (value > 0.5 ? 0 : FAR));
  const passOver = (k: number, back: 1 | -1): void => {
    const beside = Math.min(away[k - back]!, away[k - back * n]!) + 1;
    const across = Math.min(away[k - back * (n + 1)]!, away[k - back * (n - 1)]!) + Math.SQRT2;
    away[k] = Math.min(away[k]!, beside, across);
  };
  for (let row = 1; row < n - 1; row++) for (let column = 1; column < n - 1; column++) passOver(row * n + column, 1);
  for (let row = n - 2; row > 0; row--) for (let column = n - 2; column > 0; column--) passOver(row * n + column, -1);
  return away;
}
/** Cells farther outside than this are not covered by the smoothed edge, and have no height. */
const NEAR_EDGE = 0.2;
export function shapeOf({ reach: { height, ground } }: GlideMap): Shape {
  const { n, z } = ground;
  const reached = Float32Array.from(height, one => Number(isReached(one)));
  const inside = smoothed(smoothed(reached, n), n);
  const own = Float32Array.from(height, (one, k) => (isReached(one) ? one - z[k]! : -1));
  const inHand = own.map((value, k) =>
    value < 0 && inside[k]! > NEAR_EDGE ? heightFromNeighbours(own, height, n, k) : value
  );
  return { n, inside, heights: inHand, away: awayFrom(inside, n) };
}
/** Interpolated between the centres of the cells. */
export const valueAt = (values: Float32Array, n: number, x: number, y: number): number =>
  bilinear(values, n, n, x - 0.5, y - 0.5);

/** A place in units of cells, from the middle of the first one. */
export type Place = readonly [x: number, y: number];
export type Piece = readonly [from: Place, to: Place];
/**
 * The line through all places with the same value: one or two short pieces through each square of four cells. Squares with a corner that
 * `isIn` leaves out have none.
 */
export function lineAt(
  values: Float32Array,
  n: number,
  level: number,
  isIn: (cell: number) => boolean = () => true
): readonly Piece[] {
  const pieces: Piece[] = [];
  const isOver = (value: number): boolean => value > level;
  const share = (a: number, b: number): number => (level - a) / (b - a);
  for (let row = 0; row < n - 1; row++)
    for (let column = 0; column < n - 1; column++) {
      const k = row * n + column;
      const corners = [k, k + 1, k + n, k + n + 1];
      if (!corners.every(isIn)) continue;
      const [nw, ne, sw, se] = corners.map(cell => values[cell]!) as [number, number, number, number];
      const cuts: Place[] = [];
      if (isOver(nw) !== isOver(ne)) cuts.push([column + share(nw, ne), row]);
      if (isOver(ne) !== isOver(se)) cuts.push([column + 1, row + share(ne, se)]);
      if (isOver(sw) !== isOver(se)) cuts.push([column + share(sw, se), row + 1]);
      if (isOver(nw) !== isOver(sw)) cuts.push([column, row + share(nw, sw)]);
      if (cuts.length >= 2) pieces.push([cuts[0]!, cuts[1]!]);
      if (cuts.length === 4) pieces.push([cuts[2]!, cuts[3]!]);
    }
  return pieces;
}
/** The pieces that are connected to at least `least` ones, so that no short remains of a line are left. */
export function longLines(pieces: readonly Piece[], least: number): readonly Piece[] {
  const touching = new Map<string, Piece[]>();
  for (const piece of pieces)
    for (const end of piece) touching.set(end.join(), [...(touching.get(end.join()) ?? []), piece]);
  const left = new Set(pieces);
  const lineFrom = (first: Piece): readonly Piece[] => {
    const line = [first];
    left.delete(first);
    /* grows while it is read */
    for (const piece of line)
      for (const next of piece.flatMap(end => touching.get(end.join())!)) if (left.delete(next)) line.push(next);
    return line;
  };
  return pieces.flatMap(piece => {
    const line = left.has(piece) ? lineFrom(piece) : [];
    return line.length < least ? [] : line;
  });
}
