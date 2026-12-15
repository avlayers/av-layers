import type { GeoPoint } from '@av/client';
import { glidePath, moveLoss, sinkMs, type Settings, type solveGlide } from './glide-model';
import { arrivalPixel, lowM } from './glide-scale';
import { distanceM, lonNear, METRES_PER_DEGREE, mercY, EARTH_RADIUS_M } from '../map/mercator';
import { sampleWind, type WindField } from './glide-wind';
import type { GlideTerrain } from './glide-terrain';

export type Mode = 'Still air' | 'Forecast' | 'Compare';
type Reach = ReturnType<typeof solveGlide>;
export interface Wind { eastMs: number; northMs: number; field?: WindField; windX?: number; windY?: number }
type FlightAir = Settings & Pick<Wind, 'windX' | 'windY'> & { field: WindField };
export type { Settings };
export type Launch = GeoPoint & { name?: string };

export const changes = [
  { label: 'Lost', colour: '#ee9a25' },
  { label: 'Both', colour: '#5979a6' },
  { label: 'Gained', colour: '#04b692' }
];
const changePixels = changes.map(({ colour }, i) => {
  const rgb = parseInt(colour.slice(1), 16);
  return new Uint32Array(Uint8Array.of(rgb >> 16, rgb >> 8, rgb, i === 1 ? 115 : 173).buffer)[0]!;
});

/** Tally the same cells the map paints. In Compare, a cell belongs to still air, both or wind alone. */
export function footprint(terrain: GlideTerrain, reach: Reach, minArrival: number, baseline?: Reach) {
  const { size, stepM } = terrain;
  const image = new ImageData(size, size), pixels = new Uint32Array(image.data.buffer);
  const counts = [0, 0, 0];
  let left = size >> 1, right = left, top = left, bottom = left;
  for (let i = 0; i < reach.arrival.length; i++) {
    const height = reach.arrival[i]!, current = height >= minArrival, still = baseline && baseline.arrival[i]! >= minArrival;
    if (!current && !still) continue;
    // A missing vector can hide a route to any unsettled cell. Only count verified losses.
    if (reach.missingWind && !Number.isFinite(height)) continue;
    const x = i % size, y = Math.floor(i / size);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    const group = !current ? 0 : still ? 1 : 2;
    counts[group]++;
    pixels[i] = baseline ? changePixels[group]! : arrivalPixel(height);
  }
  const clipped = !left || !top || right === size - 1 || bottom === size - 1;
  return { image, limit: clipped ? (size >> 1) * stepM : null, areas: counts.map(n => n * stepM ** 2),
    sw: terrain.at(bottom * size + left), ne: terrain.at(top * size + right) };
}

/** Apply the same terrain and endpoint checks to both sides of Compare. */
export function inspectGlide(grid: GlideTerrain, reach: Reach, at: GeoPoint, height: (point: GeoPoint) => number, baseline?: Reach, air?: FlightAir) {
  const i = grid.index(at), atLaunch = i === grid.ground.length >> 1;
  const groundM = i < 0 ? NaN : height(at);
  const valid = !atLaunch && Number.isFinite(groundM);
  const flight = valid ? tracePin(grid, glidePath(reach, i), at, height, air) : null;
  const missing = i < 0 ? 'Outside map' : atLaunch ? 'Launch' : !Number.isFinite(groundM) || flight === undefined ? 'No terrain'
    : flight === 'Wind gap' || (reach.missingWind && !Number.isFinite(reach.arrival[i])) ? 'Wind gap' : 'Out of reach';
  const stillM = valid && baseline ? trace(grid, glidePath(baseline, i), at, height)?.arrival : undefined;
  return { at, flight: flight === 'Wind gap' ? null : flight ?? null, stillM, groundM, missing };
}

interface Sample { xy: number[]; distance: number; altitude: number; ground: number }

/** Select the closest interior pass below the orange tick, excluding takeoff and touchdown. */
export function lowPoint(path: Sample[]) {
  let low: Sample | undefined, min = lowM;
  const clearance = (i: number) => path[i]!.altitude - path[i]!.ground;
  for (let i = 1; i < path.length - 1; i++) {
    const agl = clearance(i);
    if (agl < min && agl < clearance(i - 1) && agl <= clearance(i + 1)) {
      min = agl;
      low = path[i];
    }
  }
  return low;
}

// A Mercator round trip can put an exact wind node nanometres beyond a valid row or edge.
const metres = (m: number) => Math.round(m * 1e6) / 1e6;

/** The same local metric axes as the terrain grid, east and south from the loaded launch. */
export function windAt(field: WindField, origin: GeoPoint, at: GeoPoint, aglM: number, offset?: Pick<Wind, 'windX' | 'windY'>): Wind | null {
  const scale = Math.cos(origin.lat * Math.PI / 180);
  const windX = metres((offset?.windX ?? 0) + (lonNear(at.lon, origin.lon) - origin.lon) * METRES_PER_DEGREE * scale);
  const windY = metres((offset?.windY ?? 0) + (mercY(origin.lat) - mercY(at.lat)) * EARTH_RADIUS_M * scale);
  const wind = { field, windX, windY, eastMs: 0, northMs: 0 };
  return sampleWind(field, windX, windY, aglM, wind) ? wind : null;
}

/** Interpolate at distance along the drawn track. Segment loss gives elapsed time at the wing's sink rate. */
export function profilePoint(flight: NonNullable<ReturnType<typeof trace>>, fraction: number, settings: Settings, flow?: Wind | null) {
  const { path, distance } = flight;
  const d = distance * Math.max(0, Math.min(1, fraction));
  let lo = 0, hi = path.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (path[mid]!.distance < d) lo = mid;
    else hi = mid;
  }
  const a = path[lo]!, b = path[hi]!, t = (d - a.distance) / (b.distance - a.distance);
  const sample = crossing(a, b, t);
  const at = { lon: sample.xy[0]!, lat: sample.xy[1]! }, agl = sample.altitude - sample.ground;
  const origin = { lon: path[0]!.xy[0]!, lat: path[0]!.xy[1]! };
  const wind = flow?.field ? windAt(flow.field, origin, at, agl, flow) : null;
  const groundSpeed = (b.distance - a.distance) * sinkMs(settings) / (a.altitude - b.altitude);
  return { ...sample, at, agl, wind, groundSpeed };
}

function crossing(start: Sample, end: Sample, fraction: number): Sample {
  const mix = (x: number, y: number) => x + fraction * (y - x);
  return {
    xy: [mix(start.xy[0]!, end.xy[0]!), mix(start.xy[1]!, end.xy[1]!)],
    distance: mix(start.distance, end.distance), altitude: mix(start.altitude, end.altitude), ground: mix(start.ground, end.ground)
  };
}

function lossPerM(from: GeoPoint, to: GeoPoint, air: FlightAir, wind: Wind) {
  const dx = (lonNear(to.lon, from.lon) - from.lon) * METRES_PER_DEGREE;
  const dy = (mercY(to.lat) - mercY(from.lat)) * EARTH_RADIUS_M;
  const d = Math.hypot(dx, dy);
  return moveLoss({ east: dx / d, north: dy / d, distanceM: 1 }, air.speedKmh / 3.6, sinkMs(air), wind);
}

/** Correct the final bearing to the exact pin and check the wind at each terrain sample. */
export function tracePin(grid: GlideTerrain, cells: Float32Array, at: GeoPoint, height: (point: GeoPoint) => number, air?: FlightAir) {
  if (!air || cells.length < 4) return trace(grid, cells, at, height);
  const from = cells[cells.length - 4]!, prev = grid.at(from);
  const { size, stepM } = grid;
  const x = (air.windX ?? 0) + (from % size - (size >> 1)) * stepM;
  const y = (air.windY ?? 0) + (Math.floor(from / size) - (size >> 1)) * stepM;
  const wind = { eastMs: 0, northMs: 0 };
  if (!sampleWind(air.field, x, y, cells[cells.length - 3]!, wind)) return 'Wind gap';
  const loss = lossPerM(prev, at, air, wind);
  if (!Number.isFinite(loss)) return null;
  const flight = trace(grid, cells, at, height, loss);
  if (!flight) return flight;
  const origin = grid.at(cells[0]!);
  let previous = origin;
  for (let i = 1; i < flight.path.length; i++) {
    const { xy, altitude, ground } = flight.path[i]!;
    const point = { lon: xy[0]!, lat: xy[1]! };
    const flow = windAt(air.field, origin, point, altitude - ground, air);
    if (!flow) return 'Wind gap';
    if (!Number.isFinite(lossPerM(previous, point, air, flow))) return null;
    previous = point;
  }
  return flight;
}

/** Check the cached DEM every 20 m or closer. Null means blocked, undefined means missing terrain. */
export function trace(terrain: GlideTerrain, cells: Float32Array, at: GeoPoint, height: (point: GeoPoint) => number, lastLossPerM?: number) {
  if (cells.length < 4) return null;
  const { size, stepM, ground } = terrain;
  let prev = terrain.at(cells[0]!);
  const base = ground[cells[0]!]!;
  const path: Sample[] = [{ xy: [prev.lon, prev.lat], distance: 0, ground: base, altitude: base + cells[1]! }];
  for (let i = 2; i < cells.length; i += 2) {
    const from = cells[i - 2]!, to = cells[i]!, start = path.at(-1)!;
    const cell = terrain.at(to), last = i + 2 === cells.length;
    const scale = last ? distanceM(prev, at) / distanceM(prev, cell) : 1;
    const length = stepM * scale * Math.hypot(to % size - from % size, Math.floor(to / size) - Math.floor(from / size));
    const end = {
      xy: last ? [lonNear(at.lon, prev.lon), at.lat] : [cell.lon, cell.lat],
      distance: start.distance + length, ground: ground[to]!,
      altitude: last && lastLossPerM !== undefined ? start.altitude - length * lastLossPerM
        : start.altitude + scale * (ground[to]! + cells[i + 1]! - start.altitude)
    };
    const count = 2 * Math.ceil(length / 40);
    for (let k = 1; k <= count; k++) {
      const sample = k === count ? end : crossing(start, end, k / count);
      sample.ground = height({ lon: sample.xy[0]!, lat: sample.xy[1]! });
      if (!Number.isFinite(sample.ground)) return undefined;
      if (sample.altitude <= sample.ground) return null;
      path.push(sample);
    }
    prev = cell;
  }
  const end = path.at(-1)!;
  return { path, distance: end.distance, loss: path[0]!.altitude - end.altitude, arrival: end.altitude - end.ground };
}
