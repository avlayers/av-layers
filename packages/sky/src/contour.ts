/** The area in which the values of a grid reach a level, as a smooth SVG path. Marching squares, joined into loops. */
import { clamp } from '@av/air/math';
import { through, type Pt } from './shapes/index.ts';

/** The value outside of the grid and for unknown cells: far below every level. */
const NOTHING = -1e6;
type Side = 'south' | 'east' | 'north' | 'west';
/**
 * The edges to join for each of the sixteen combinations of corners inside of the area, as bits: 1 south-west, 2 south-east,
 * 4 north-east, 8 north-west. The filled side is on the left.
 */
const JOINS: readonly (readonly (readonly [from: Side, to: Side])[])[] = [
  [],
  [['south', 'west']],
  [['east', 'south']],
  [['east', 'west']],
  [['north', 'east']],
  [
    ['south', 'west'],
    ['north', 'east']
  ],
  [['north', 'south']],
  [['north', 'west']],
  [['west', 'north']],
  [['south', 'north']],
  [
    ['east', 'south'],
    ['west', 'north']
  ],
  [['east', 'north']],
  [['west', 'east']],
  [['south', 'east']],
  [['west', 'south']],
  []
];

/** Joins steps from edge to edge into loops of points. */
function loopsOf(next: Map<number, number>, points: ReadonlyMap<number, Pt>): Pt[][] {
  const loops: Pt[][] = [];
  for (const start of next.keys()) {
    const loop: Pt[] = [];
    for (let at: number | undefined = start; at !== undefined;) {
      loop.push(points.get(at)!);
      const to = next.get(at);
      next.delete(at);
      at = to === start ? undefined : to;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

export function area(
  value: (column: number, row: number) => number,
  columns: number,
  rows: number,
  x: (column: number) => number,
  y: (row: number) => number,
  level: number
): string {
  /* an additional empty cell on every side closes the loops */
  const wide = columns + 2;
  const grid = new Float64Array(wide * (rows + 2)).fill(NOTHING);
  let any = false;
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const v = value(column, row);
      if (!Number.isFinite(v)) continue;
      grid[(row + 1) * wide + column + 1] = v;
      any ||= v >= level;
    }
  if (!any) return '';
  const place = (at: number): Pt => {
    const column = (at % wide) - 1;
    const row = Math.floor(at / wide) - 1;
    const [i, j] = [clamp(column, 0, columns - 1), clamp(row, 0, rows - 1)];
    return [x(i) + column - i, y(j) + j - row];
  };
  const points = new Map<number, Pt>();
  /** The position between two corners at which the level is reached. An edge is identified by its lower corner and its direction. */
  const cross = (at: number, up: boolean): number => {
    const name = 2 * at + (up ? 1 : 0);
    if (points.has(name)) return name;
    const other = at + (up ? wide : 1);
    const share = clamp((level - grid[at]!) / (grid[other]! - grid[at]! || 1));
    const [a, b] = [place(at), place(other)];
    points.set(name, [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]);
    return name;
  };
  const edges: Readonly<Record<Side, (at: number) => number>> = {
    south: at => cross(at, false),
    east: at => cross(at + 1, true),
    north: at => cross(at + wide, false),
    west: at => cross(at, true)
  };
  const next = new Map<number, number>();
  for (let row = 0; row <= rows; row++)
    for (let column = 0; column <= columns; column++) {
      const at = row * wide + column;
      const corners = [at, at + 1, at + wide + 1, at + wide];
      const filled = corners.reduce((bits, corner, i) => (grid[corner]! >= level ? bits | (1 << i) : bits), 0);
      for (const [from, to] of JOINS[filled]!) next.set(edges[from](at), edges[to](at));
    }
  return loopsOf(next, points)
    .map(loop => `${through([...loop, loop[0]!])}Z`)
    .join('');
}
