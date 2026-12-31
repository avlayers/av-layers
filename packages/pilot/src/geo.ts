/**
 * Positions, distances and directions. Positions are in world units: 1/1024 of a degree of longitude on a Web Mercator map, x to the east,
 * y to the south. One unit is about 73 m at 47° north, and one pixel at zoom 9.5.
 */
import { EARTH_RADIUS_M, lonNear } from '@av/contracts/longitude';
import { clamp, compass, mix, octant, RAD, towards } from '@av/air/math';

export type Pos = readonly [x: number, y: number];
export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}
/** The west, north, east and south edges of an area. */
export type Box = readonly [x0: number, y0: number, x1: number, y1: number];

export const UNITS_PER_DEGREE = 1024;
/** Size of the world, units. */
export const WORLD = 360 * UNITS_PER_DEGREE;

export const xy = (lat: number, lon: number): Pos => [
  (lon + 180) * UNITS_PER_DEGREE,
  ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2) * WORLD
];
export const latLon = ([x, y]: Pos): LatLon => ({
  lat: Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) / RAD,
  lon: lonNear(x / UNITS_PER_DEGREE - 180, 0)
});

/** Moves `x` by whole worlds to within half a world of `near`, matching `lonNear`. */
export function xNear(x: number, near: number): number {
  const raw = x / UNITS_PER_DEGREE - 180;
  const lon = lonNear(raw, near / UNITS_PER_DEGREE - 180);
  const turns = Math.round((raw - lon) / 360);
  return turns ? x - turns * WORLD : x;
}

/** A position on the map, which ends at 85° north and south. Null for any other numbers. */
export const validPosition = (lat: number, lon: number): LatLon | null =>
  Math.abs(lat) <= 85 && Math.abs(lon) <= 180 ? { lat, lon } : null;

/** A section of the map: the world position at the centre of its free part, and px per world unit. */
export interface View {
  x: number;
  y: number;
  k: number;
}
/** Zoom as web maps count it, with 512 px tiles. */
export const zoomOf = (k: number): number => Math.log2((k * WORLD) / 512);
export const scaleOf = (zoom: number): number => (512 * 2 ** zoom) / WORLD;

/** Metres per unit at row `y`. */
export const metresPerUnit = (y: number): number =>
  ((2 * Math.PI * EARTH_RADIUS_M) / WORLD) * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))));

/** Metres between two positions up to a few hundred kilometres apart. */
export const distance = (a: Pos, b: Pos): number =>
  Math.hypot(b[0] - a[0], b[1] - a[1]) * metresPerUnit((a[1] + b[1]) / 2);

/** The place at a share of the way from one position to another. */
export const between = (from: Pos, to: Pos, share: number): Pos => [
  mix(from[0], to[0], share),
  mix(from[1], to[1], share)
];

/** Direction from `a` to `b`, degrees clockwise from north. */
export const bearing = (a: Pos, b: Pos): number => compass(b[0] - a[0], a[1] - b[1]);

/** The position at a distance and direction from `from`. */
export const step = (from: Pos, degrees: number, metres: number): Pos => {
  const [east, north] = towards(degrees, metres / metresPerUnit(from[1]));
  return [from[0] + east, from[1] - north];
};

/** The square around a place, with half its side in units, and in metres. */
export const squareAround = ([x, y]: Pos, reach: number): Box => [x - reach, y - reach, x + reach, y + reach];
export const isInBox = ([left, top, right, bottom]: Box, [x, y]: Pos): boolean =>
  x >= left && x <= right && y >= top && y <= bottom;
export const boxAround = (at: Pos, metres: number): Box => squareAround(at, metres / metresPerUnit(at[1]));
/** The bounding box of all points, with a margin in units. */
export function boxOf(points: readonly Pos[], margin = 0): Box {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin];
}
/** Length of a line, m. */
export const lengthOf = (points: readonly Pos[]): number =>
  points.slice(1).reduce((sum, at, i) => sum + distance(points[i]!, at), 0);

/** The place nearest to `at` on the straight line from `a` to `b`: its share of the way, and its distance from `at`, units. */
export function nearestOn(a: Pos, b: Pos, at: Pos): { readonly share: number; readonly off: number } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const share = clamp(((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / (dx * dx + dy * dy || 1));
  return { share, off: Math.hypot(a[0] + dx * share - at[0], a[1] + dy * share - at[1]) };
}
/** Whether a position is inside a closed ring. */
export function inRing([x, y]: Pos, ring: readonly Pos[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i]!;
    const [bx, by] = ring[j]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/** The side of the line from `a` to `b` that a position is on: positive, negative, or 0 on the line. */
const sideOf = (a: Pos, b: Pos, at: Pos): number => (b[0] - a[0]) * (at[1] - a[1]) - (b[1] - a[1]) * (at[0] - a[0]);
const boxesMeet = (a: Pos, b: Pos, c: Pos, d: Pos): boolean =>
  Math.max(a[0], b[0]) >= Math.min(c[0], d[0]) &&
  Math.max(c[0], d[0]) >= Math.min(a[0], b[0]) &&
  Math.max(a[1], b[1]) >= Math.min(c[1], d[1]) &&
  Math.max(c[1], d[1]) >= Math.min(a[1], b[1]);
/** Whether the straight lines from `a` to `b` and from `c` to `d` cross. */
export const doMeet = (a: Pos, b: Pos, c: Pos, d: Pos): boolean =>
  boxesMeet(a, b, c, d) && sideOf(a, b, c) * sideOf(a, b, d) <= 0 && sideOf(c, d, a) * sideOf(c, d, b) <= 0;

/** The eight compass points, clockwise from north: octant `n` is `COMPASS[n]`. */
export const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export const pointName = (degrees: number): string => COMPASS[octant(degrees)]!;
