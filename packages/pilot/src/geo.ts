/**
 * Where things are. Positions are world units: 1/1024 of a degree of longitude on a Web Mercator map, x to the east, y to the south.
 * One unit is about 73 m at 47° north, and one screen pixel at zoom 9.5, so map code and pilot code share one set of numbers.
 */
export type Pos = readonly [x: number, y: number];
export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}

const RAD = Math.PI / 180;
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

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
/** The nearest of eight winds: 0 north, 2 east, 4 south, 6 west. */
export const octant = (degrees: number): number => Math.round((((degrees % 360) + 360) % 360) / 45) % 8;
export const pointName = (degrees: number): string => POINTS[octant(degrees)]!;
