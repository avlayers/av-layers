/**
 * Where things are. Positions are world units: 1/1024 of a degree of longitude on a Web Mercator map, x to the east, y to the south.
 * One unit is about 73 m at 47° north, and one screen pixel at zoom 9.5, so map code and pilot code share one set of numbers.
 */
import { RAD } from '@av/sky/math';

export type Pos = readonly [x: number, y: number];
export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}
/** A part of the world: its west, north, east and south edge. */
export type Box = readonly [x0: number, y0: number, x1: number, y1: number];

/** Width and height of the whole world, in units. */
export const WORLD = 360 * 1024;
const EARTH_M = 40_075_016.686;

export const xy = (lat: number, lon: number): Pos => [
  (lon + 180) * 1024,
  ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2) * WORLD
];
export const latLon = ([x, y]: Pos): LatLon => ({
  lat: Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) / RAD,
  lon: x / 1024 - 180
});

/** Metres in one unit at row `y`. */
export const metresPerUnit = (y: number): number =>
  (EARTH_M / WORLD) * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))));

/** Metres between two positions, for distances up to a few hundred kilometres. */
export const distance = (a: Pos, b: Pos): number =>
  Math.hypot(b[0] - a[0], b[1] - a[1]) * metresPerUnit((a[1] + b[1]) / 2);

/** Degrees from north, clockwise, to look from `a` to `b`. */
export const bearing = (a: Pos, b: Pos): number => (Math.atan2(b[0] - a[0], a[1] - b[1]) / RAD + 360) % 360;

/** The position `metres` from `from` in direction `degrees`. */
export const step = (from: Pos, degrees: number, metres: number): Pos => {
  const units = metres / metresPerUnit(from[1]);
  return [from[0] + Math.sin(degrees * RAD) * units, from[1] - Math.cos(degrees * RAD) * units];
};

/** The square around a place, `reach` units to every side; and the same with the reach in metres. */
export const squareAround = ([x, y]: Pos, reach: number): Box => [x - reach, y - reach, x + reach, y + reach];
export const boxAround = (at: Pos, metres: number): Box => squareAround(at, metres / metresPerUnit(at[1]));
/** The box all points lie in, `margin` units wider on every side. */
export function boxOf(points: readonly Pos[], margin = 0): Box {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin];
}
/** Metres along a line through all points. */
export const lengthOf = (points: readonly Pos[]): number =>
  points.slice(1).reduce((sum, at, i) => sum + distance(points[i]!, at), 0);

/** Whether a position lies inside a closed ring of positions. */
export function inRing([x, y]: Pos, ring: readonly Pos[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[j]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/** On which side of the line from `a` to `b` a position lies: above 0, below 0, or 0 on the line itself. */
const sideOf = (a: Pos, b: Pos, at: Pos): number => (b[0] - a[0]) * (at[1] - a[1]) - (b[1] - a[1]) * (at[0] - a[0]);
/** Whether two straight lines, from `a` to `b` and from `c` to `d`, meet. */
export const doMeet = (a: Pos, b: Pos, c: Pos, d: Pos): boolean =>
  sideOf(a, b, c) * sideOf(a, b, d) <= 0 && sideOf(c, d, a) * sideOf(c, d, b) <= 0;

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
/** The nearest of eight winds: 0 north, 2 east, 4 south, 6 west. */
export const octant = (degrees: number): number => Math.round((((degrees % 360) + 360) % 360) / 45) % 8;
export const pointName = (degrees: number): string => POINTS[octant(degrees)]!;
