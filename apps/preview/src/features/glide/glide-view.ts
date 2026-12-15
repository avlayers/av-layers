import type { GeoPoint } from '@av/client';
import { glidePath, sinkMs, type Settings, type solveGlide } from './glide-model';
import { arrivalPixel, lowM } from './glide-scale';
import { distanceM, lonNear, METRES_PER_DEGREE, mercY, EARTH_RADIUS_M } from '../map/mercator';
import { sampleWind, type WindField } from './glide-wind';
import { MAX_TURNPOINTS, simplify } from '../route/route-model';
import type { GlideTerrain } from './glide-terrain';

export type Mode = 'Still air' | 'Forecast' | 'Compare';
type Reach = ReturnType<typeof solveGlide>;
export interface Wind { eastMs: number; northMs: number; field?: WindField; windX?: number; windY?: number }
export type { Settings };
export type Launch = GeoPoint & { name?: string };

export const examples = [
  { name: 'Col de la Forclaz', lat: 45.8142, lon: 6.247, target: { lat: 45.782, lon: 6.22 } },
  { name: 'Brévent Sud', lat: 45.93659, lon: 6.85106, target: { lat: 45.929, lon: 6.868 } },
  { name: 'Woodstock', lat: 38.8706, lon: -78.45, target: { lat: 38.884, lon: -78.478 } },
  { name: 'Coronet Peak', lat: -44.9289, lon: 168.735, target: { lat: -44.969, lon: 168.727 } }
];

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
export function inspectGlide(grid: GlideTerrain, reach: Reach, at: GeoPoint, height: (point: GeoPoint) => number, baseline?: Reach) {
  const i = grid.index(at), atLaunch = i === grid.ground.length >> 1;
  const groundM = i < 0 ? NaN : height(at);
  const read = (result: Reach) => !atLaunch && Number.isFinite(groundM) ? trace(grid, glidePath(result, i), at, height) : null;
  const flight = read(reach);
  const missing = i < 0 ? 'Outside map' : atLaunch ? 'Launch' : !Number.isFinite(groundM) || flight === undefined ? 'No terrain'
    : reach.missingWind && !Number.isFinite(reach.arrival[i]) ? 'Wind gap' : 'Out of reach';
  return { at, flight: flight ?? null, stillM: baseline && read(baseline)?.arrival, groundM, missing };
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

/** The same local metric axes as the terrain grid, east and south from the loaded launch. */
export function windAt(field: WindField, origin: GeoPoint, at: GeoPoint, aglM: number, offset?: Wind): Wind | null {
  const scale = Math.cos(origin.lat * Math.PI / 180);
  const windX = (offset?.windX ?? 0) + (lonNear(at.lon, origin.lon) - origin.lon) * METRES_PER_DEGREE * scale;
  const windY = (offset?.windY ?? 0) + (mercY(origin.lat) - mercY(at.lat)) * EARTH_RADIUS_M * scale;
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

/** Keep major bends and leave room to grab adjacent turnpoints on the planner map. */
export function glideRoute({ path }: NonNullable<ReturnType<typeof trace>>) {
  const scale = Math.cos(path[0]!.xy[1]! * Math.PI / 180);
  const points = path.map(({ xy }) => [xy[0]! * scale, xy[1]!] as const);
  let tolerance = 60 / METRES_PER_DEGREE;
  let route = simplify(points, tolerance);
  while (route.length > MAX_TURNPOINTS) route = simplify(points, tolerance *= 2);
  return route.map(([x, lat]) => ({ lon: lonNear(x / scale, 0), lat }));
}

function crossing(start: Sample, end: Sample, fraction: number): Sample {
  const mix = (x: number, y: number) => x + fraction * (y - x);
  return {
    xy: [mix(start.xy[0]!, end.xy[0]!), mix(start.xy[1]!, end.xy[1]!)],
    distance: mix(start.distance, end.distance), altitude: mix(start.altitude, end.altitude), ground: mix(start.ground, end.ground)
  };
}

/** Check the cached DEM every 20 m or closer. Null means blocked, undefined means missing terrain. */
export function trace(terrain: GlideTerrain, cells: Float32Array, at: GeoPoint, height: (point: GeoPoint) => number) {
  if (cells.length < 4) return null;
  const { size, stepM, ground } = terrain;
  let prev = terrain.at(cells[0]!);
  const base = ground[cells[0]!]!;
  const path: Sample[] = [{ xy: [prev.lon, prev.lat], distance: 0, ground: base, altitude: base + cells[1]! }];
  for (let i = 2; i < cells.length; i += 2) {
    const from = cells[i - 2]!, to = cells[i]!, start = path.at(-1)!;
    const cell = terrain.at(to), last = i + 2 === cells.length;
    // Extend or shorten the last step to the pin at the solved ground speed.
    const scale = last ? distanceM(prev, at) / distanceM(prev, cell) : 1;
    const length = stepM * scale * Math.hypot(to % size - from % size, Math.floor(to / size) - Math.floor(from / size));
    const end = {
      xy: last ? [lonNear(at.lon, prev.lon), at.lat] : [cell.lon, cell.lat],
      distance: start.distance + length, ground: ground[to]!,
      altitude: start.altitude + scale * (ground[to]! + cells[i + 1]! - start.altitude)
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
