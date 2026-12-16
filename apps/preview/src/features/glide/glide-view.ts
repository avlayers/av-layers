import type { GeoPoint } from '@av/client';
import { glidePath, moveLoss, sinkMs, type Settings, type solveGlide } from './glide-model';
import { arrivalPixel, lowM } from './glide-scale';
import { lonNear, METRES_PER_DEGREE, mercY, EARTH_RADIUS_M } from '../map/mercator';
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
  const half = size >> 1;
  let left = half, right = left, top = left, bottom = left;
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
  const extentM = Math.max(half - left, right - half, half - top, bottom - half) * stepM;
  return { image, limit: clipped ? half * stepM : null, extentM, areas: counts.map(n => n * stepM ** 2),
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

const finite = Number.isFinite;

function sampleLocal(field: WindField, origin: GeoPoint, lon: number, lat: number, aglM: number, out: Wind, offset?: Pick<Wind, 'windX' | 'windY'>) {
  const scale = Math.cos(origin.lat * Math.PI / 180);
  out.windX = metres((offset?.windX ?? 0) + (lonNear(lon, origin.lon) - origin.lon) * METRES_PER_DEGREE * scale);
  out.windY = metres((offset?.windY ?? 0) + (mercY(origin.lat) - mercY(lat)) * EARTH_RADIUS_M * scale);
  return sampleWind(field, out.windX, out.windY, aglM, out);
}

/** The same local metric axes as the terrain grid, east and south from the loaded launch. */
export function windAt(field: WindField, origin: GeoPoint, at: GeoPoint, aglM: number, offset?: Pick<Wind, 'windX' | 'windY'>): Wind | null {
  const wind: Wind = { field, eastMs: 0, northMs: 0 };
  return sampleLocal(field, origin, at.lon, at.lat, aglM, wind, offset) ? wind : null;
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

const mix = (x: number, y: number, f: number) => x + f * (y - x);

function crossing(start: Sample, end: Sample, f: number): Sample {
  return {
    xy: [mix(start.xy[0]!, end.xy[0]!, f), mix(start.xy[1]!, end.xy[1]!, f)],
    distance: mix(start.distance, end.distance, f), altitude: mix(start.altitude, end.altitude, f), ground: mix(start.ground, end.ground, f)
  };
}

type Vertex = [lon: number, lat: number, x: number, y: number, alt: number];

const departureM = 80;

/** Check the cached DEM every 20 m or closer and smooth with terrain-safe string-pulling. Null means blocked, undefined means missing terrain. */
export function trace(terrain: GlideTerrain, cells: Float32Array, at: GeoPoint, height: (point: GeoPoint) => number) {
  const result = tracePin(terrain, cells, at, height);
  return result === 'Wind gap' ? null : result;
}

/** Correct the final bearing to the exact pin, smooth with terrain- and wind-safe string-pulling, and check wind at each sample. */
export function tracePin(terrain: GlideTerrain, cells: Float32Array, at: GeoPoint, height: (point: GeoPoint) => number, air?: FlightAir) {
  const m = cells.length >> 1;
  if (m < 2) return null;
  const { size, stepM, ground } = terrain, half = size >> 1;
  const cx = (c: number) => (c % size - half) * stepM;
  const cy = (c: number) => (Math.floor(c / size) - half) * stepM;
  const dist = (a: Vertex, b: Vertex) => Math.hypot(b[2] - a[2], b[3] - a[3]);
  const origin = terrain.at(cells[0]!), a0 = terrain.at(0);
  const lonStep = lonNear(terrain.at(1).lon, a0.lon) - a0.lon;
  const mercStep = mercY(a0.lat) - mercY(terrain.at(size).lat);
  const speed = air ? air.speedKmh / 3.6 : 0, sink = air ? sinkMs(air) : 0;
  const windOut: Wind = { eastMs: 0, northMs: 0 }, step = { east: 0, north: 0, distanceM: 1 }, probe = { lon: 0, lat: 0 };
  const groundAt = (lon: number, lat: number) => { probe.lon = lon; probe.lat = lat; return height(probe); };
  const readWind = (lon: number, lat: number, aglM: number) => sampleLocal(air!.field, origin, lon, lat, aglM, windOut, air);

  const vertices: Vertex[] = [];
  for (let k = 0; k < m - 1; k++) {
    const cell = cells[2 * k]!, pt = terrain.at(cell);
    vertices.push([k ? lonNear(pt.lon, vertices[k - 1]![0]) : pt.lon, pt.lat, cx(cell), cy(cell), ground[cell]! + cells[2 * k + 1]!]);
  }
  const prev = vertices[m - 2]!, lastCell = cells[2 * (m - 1)]!, cellPt = terrain.at(lastCell);
  const cellX = cx(lastCell), cellY = cy(lastCell);
  const offset = (d: number, s: number) => d && s ? d / s * stepM : 0;
  const endX = cellX + offset(lonNear(at.lon, cellPt.lon) - cellPt.lon, lonStep);
  const endY = cellY + offset(mercY(cellPt.lat) - mercY(at.lat), mercStep);
  const cellLen = Math.hypot(cellX - prev[2], cellY - prev[3]);
  const lastAlt = prev[4] + (cellLen ? Math.hypot(endX - prev[2], endY - prev[3]) / cellLen : 1) * (ground[lastCell]! + cells[2 * (m - 1) + 1]! - prev[4]);
  vertices.push([lonNear(at.lon, prev[0]), at.lat, endX, endY, lastAlt]);

  const v0 = vertices[0]!, d01 = dist(v0, vertices[1]!);
  const stillLpm = d01 ? (v0[4] - vertices[1]![4]) / d01 : 0;

  // Preserve mandatory downhill launch departure on sloped terrain (matching glide-model.ts).
  let depIdx = 1;
  while (depIdx < m - 1 && dist(v0, vertices[depIdx]!) < departureM) depIdx++;
  const launchGround = height(origin), depV = vertices[depIdx]!, depDist = dist(v0, depV);
  const depGround = groundAt(depV[0], depV[1]);
  const slopeGrade = depDist && finite(launchGround) && finite(depGround) ? (launchGround - depGround) / depDist : 0;
  const minGrade = slopeGrade >= 2 / departureM ? slopeGrade * 0.8 : 0, depBaseline = Math.min(departureM, depDist);

  let aIdx = 0, curAlt = v0[4], curDist = 0, curGround = ground[cells[0]!]!, segEndAlt = 0, segEndGround = 0;
  const path: Sample[] = [{ xy: [v0[0], v0[1]], distance: 0, ground: curGround, altitude: curAlt }];

  // 0 = ok, 1 = missing, 2 = wind-gap, 3 = blocked
  function walkSegment(bIdx: number, out: Sample[] | null) {
    const a = vertices[aIdx]!, b = vertices[bIdx]!;
    const dx = b[2] - a[2], dy = b[3] - a[3], length = Math.hypot(dx, dy);
    if (!length) { segEndAlt = curAlt; segEndGround = curGround; return 0; }
    const shortcut = bIdx > aIdx + 1;
    if (!out && !aIdx && minGrade) {
      const probeDist = Math.min(depBaseline, length), f = probeDist / length;
      const g = groundAt(mix(a[0], b[0], f), mix(a[1], b[1], f));
      if (!finite(g) || (launchGround - g) / probeDist < minGrade) return 3;
    }
    const maxLoss = a[4] - b[4] + 1e-4;
    const count = 2 * Math.ceil(length / (out ? 40 : Math.max(40, stepM)));
    const ds = length / count;
    let lpm = 0, prevLon = a[0], prevLat = a[1], prevAgl = curAlt - curGround;
    const stepLoss = (lon: number, lat: number, agl: number) =>
      !readWind(lon, lat, agl) ? 2 : finite(lpm = moveLoss(step, speed, sink, windOut)) ? 0 : 3;
    if (air) {
      step.east = dx / length; step.north = -dy / length;
      const err = stepLoss(prevLon, prevLat, prevAgl);
      if (err) return err;
    } else lpm = shortcut ? stillLpm : (a[4] - b[4]) / length;
    let alt = curAlt, g = curGround;
    for (let k = 1; k <= count; k++) {
      alt = air ? alt - ds * lpm : curAlt - k * ds * lpm;
      if (shortcut && curAlt - alt > maxLoss) return 3;
      const t = k / count, lon = mix(a[0], b[0], t), lat = mix(a[1], b[1], t);
      g = groundAt(lon, lat);
      if (!finite(g)) return 1;
      if (alt <= g) return 3;
      if (air) {
        const agl = alt - g, lo = Math.min(prevAgl, agl), hi = Math.max(prevAgl, agl);
        for (const lvl of air.field.levels) {
          if (lvl <= lo) continue;
          if (lvl >= hi) break;
          const f = (lvl - prevAgl) / (agl - prevAgl);
          if (!readWind(mix(prevLon, lon, f), mix(prevLat, lat, f), lvl)) return 2;
        }
        const err = stepLoss(lon, lat, agl);
        if (err) return err;
        prevLon = lon; prevLat = lat; prevAgl = agl;
      }
      if (out) out.push({ xy: [lon, lat], distance: curDist + k * ds, altitude: alt, ground: g });
    }
    segEndAlt = alt; segEndGround = g;
    return 0;
  }

  while (aIdx < m - 1) {
    let bestIdx = aIdx + 1, lo = bestIdx, hi = m - 1;
    if (hi > lo && !walkSegment(hi, null)) bestIdx = hi;
    else while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (!walkSegment(mid, null)) lo = bestIdx = mid;
      else hi = mid;
    }
    const savedLen = path.length;
    let status = walkSegment(bestIdx, path);
    if (status && bestIdx > aIdx + 1) {
      path.length = savedLen;
      status = walkSegment(bestIdx = aIdx + 1, path);
    }
    if (status) return status === 1 ? undefined : status === 2 ? 'Wind gap' : null;
    aIdx = bestIdx; curAlt = segEndAlt; curDist = path.at(-1)!.distance; curGround = segEndGround;
  }
  return { path, distance: curDist, loss: v0[4] - curAlt, arrival: curAlt - curGround };
}
