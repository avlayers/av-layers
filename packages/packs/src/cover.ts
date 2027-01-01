import { METRES_PER_DEGREE, type GeographicBounds } from '@av/contracts/geometry';

/** The longest side of an area; a frame past it cannot download. */
export const MAX_SIDE_KM = 250;
const KM_PER_DEGREE = METRES_PER_DEGREE / 1000;
/** The longer side of `bounds`, in km, its width taken at the middle latitude. */
export const sideKm = ([west, south, east, north]: GeographicBounds): number =>
  Math.max(north - south, ((east < west ? east + 360 : east) - west) * Math.cos((south + north) / 2 * Math.PI / 180)) * KM_PER_DEGREE;

type Box = readonly [west: number, south: number, east: number, north: number];
const WORLD_SOUTH = -85.0511, WORLD_NORTH = 85.0511;
/** East of west, so a box over the antimeridian is one span. */
const span = ([west, south, east, north]: GeographicBounds): Box => [west, south, east < west ? east + 360 : east, north];
const cuts = (values: number[], low: number, high: number): number[] => [...new Set(values.filter(value => value >= low && value <= high))].sort((a, b) => a - b);
const holds = (boxes: readonly Box[], x: number, y: number): boolean => boxes.some(([west, south, east, north]) => x > west && x < east && y > south && y < north);

/** Splits a box into non-wrapping boxes inside `[-180, 180]`, clamped to Web Mercator latitudes. */
function splitWorld([west, south, east, north]: GeographicBounds): Box[] {
  const s = Math.max(WORLD_SOUTH, Math.min(WORLD_NORTH, south)), n = Math.max(WORLD_SOUTH, Math.min(WORLD_NORTH, north));
  if (!(n > s)) return [];
  const norm = (lon: number) => lon === 180 ? 180 : lon === -180 ? -180 : ((lon + 180) % 360 + 360) % 360 - 180;
  const w = norm(west), e = norm(east);
  if (west > east) return [...(w < 180 ? [[w, s, 180, n] as const] : []), ...(e > -180 ? [[-180, s, e, n] as const] : [])];
  if (e > w) return [[w, s, e, n]];
  return east - west >= 360 ? [[-180, s, 180, n]] : [];
}

/** Sweeps `xs × ys`, emitting horizontal runs of cells where `holds === want`; `splitWide` keeps every box ≤ 180° wide. */
function sweep(all: readonly Box[], xs: readonly number[], ys: readonly number[], want: boolean, splitWide = false): Box[] {
  const out: Box[] = [];
  for (let row = 0; row + 1 < ys.length; row++) {
    let start: number | null = null;
    const emit = (west: number, east: number) => {
      if (splitWide && east - west > 180) {
        const mid = (west + east) / 2;
        out.push([west, ys[row]!, mid, ys[row + 1]!], [mid, ys[row]!, east, ys[row + 1]!]);
      } else out.push([west, ys[row]!, east, ys[row + 1]!]);
    };
    for (let column = 0; column < xs.length; column++) {
      const match = column + 1 < xs.length && holds(all, (xs[column]! + xs[column + 1]!) / 2, (ys[row]! + ys[row + 1]!) / 2) === want;
      if (match) start ??= xs[column]!;
      else if (start !== null) { emit(start, xs[column]!); start = null; }
    }
  }
  return out;
}

/** The area `boxes` cover as boxes that do not overlap, so areas downloaded over each other shade as one. East can pass 180. */
export function coverage(boxes: readonly GeographicBounds[]): Box[] {
  const all = boxes.map(span), xs = cuts(all.flatMap(box => [box[0], box[2]]), -Infinity, Infinity), ys = cuts(all.flatMap(box => [box[1], box[3]]), -Infinity, Infinity);
  return sweep(all, xs, ys, true);
}

/** The Web Mercator world outside `boxes`, as non-overlapping boxes at most 180° wide; empty when `boxes` is empty. */
export function uncovered(boxes: readonly GeographicBounds[]): Box[] {
  if (!boxes.length) return [];
  const all = boxes.flatMap(splitWorld);
  if (!all.length) return [];
  const xs = cuts([-180, 180, ...all.flatMap(box => [box[0], box[2]])], -180, 180);
  const ys = cuts([WORLD_SOUTH, WORLD_NORTH, ...all.flatMap(box => [box[1], box[3]])], WORLD_SOUTH, WORLD_NORTH);
  return sweep(all, xs, ys, false, true);
}

/** How much of each side of a frame may reach past what is held and still count as covered: a frame is read back from pixels. */
const EDGE = 0.002;

/** Whether `boxes` together cover `box`, but for `EDGE` of each side. */
export function covers(boxes: readonly GeographicBounds[], box: GeographicBounds): boolean {
  const [w, s, e, n] = span(box), west = w + (e - w) * EDGE, east = e - (e - w) * EDGE, south = s + (n - s) * EDGE, north = n - (n - s) * EDGE, all = boxes.map(span).flatMap(([a, b, c, d]) => [-360, 0, 360].map((turn): Box => [a + turn, b, c + turn, d]));
  const xs = cuts([west, east, ...all.flatMap(item => [item[0], item[2]])], west, east), ys = cuts([south, north, ...all.flatMap(item => [item[1], item[3]])], south, north);
  return xs.length > 1 && ys.length > 1 && xs.slice(1).every((x, column) => ys.slice(1).every((y, row) => holds(all, (xs[column]! + x) / 2, (ys[row]! + y) / 2)));
}
