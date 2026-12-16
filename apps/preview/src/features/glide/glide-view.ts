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

interface Vertex {
  xy: [number, number];
  x: number;
  y: number;
  altitude: number;
  ground: number;
}

const departureM = 80;

/** Correct the final bearing to the exact pin, smooth with terrain- and wind-safe string-pulling, and check wind at each sample. */
export function tracePin(grid: GlideTerrain, cells: Float32Array, at: GeoPoint, height: (point: GeoPoint) => number, air?: FlightAir) {
  return tracePath(grid, cells, at, height, air);
}

/** Check the cached DEM every 20 m or closer and smooth with terrain-safe string-pulling. Null means blocked, undefined means missing terrain. */
export function trace(terrain: GlideTerrain, cells: Float32Array, at: GeoPoint, height: (point: GeoPoint) => number, lastLossPerM?: number) {
  const result = tracePath(terrain, cells, at, height, undefined, lastLossPerM);
  return result === 'Wind gap' ? null : result;
}

function tracePath(terrain: GlideTerrain, cells: Float32Array, at: GeoPoint, height: (point: GeoPoint) => number, air?: FlightAir, lastLossPerM?: number) {
  const m = cells.length >> 1;
  if (m < 2) return null;
  const { size, stepM, ground } = terrain;
  const half = size >> 1;
  const origin = terrain.at(cells[0]!);
  const lonStep = lonNear(terrain.at(1).lon, terrain.at(0).lon) - terrain.at(0).lon;
  const mercStep = mercY(terrain.at(0).lat) - mercY(terrain.at(size).lat);
  const speed = air ? air.speedKmh / 3.6 : 0;
  const sink = air ? sinkMs(air) : 0;
  const originScale = Math.cos(origin.lat * Math.PI / 180);
  const windOut = { eastMs: 0, northMs: 0 };
  const readWind = (lon: number, lat: number, aglM: number) => {
    const wx = metres((air!.windX ?? 0) + (lonNear(lon, origin.lon) - origin.lon) * METRES_PER_DEGREE * originScale);
    const wy = metres((air!.windY ?? 0) + (mercY(origin.lat) - mercY(lat)) * EARTH_RADIUS_M * originScale);
    return sampleWind(air!.field, wx, wy, aglM, windOut);
  };

  const vertices: Vertex[] = [];
  for (let k = 0; k < m - 1; k++) {
    const cell = cells[2 * k]!;
    const pt = terrain.at(cell);
    const lon = k === 0 ? pt.lon : lonNear(pt.lon, vertices[k - 1]!.xy[0]);
    const g = ground[cell]!;
    vertices.push({
      xy: [lon, pt.lat],
      x: (cell % size - half) * stepM,
      y: (Math.floor(cell / size) - half) * stepM,
      altitude: g + cells[2 * k + 1]!,
      ground: g
    });
  }
  const prev = vertices[m - 2]!;
  const lastCell = cells[2 * (m - 1)]!;
  const cellPt = terrain.at(lastCell);
  const cellX = (lastCell % size - half) * stepM;
  const cellY = (Math.floor(lastCell / size) - half) * stepM;
  const dxOff = lonNear(at.lon, cellPt.lon) - cellPt.lon;
  const dyOff = mercY(cellPt.lat) - mercY(at.lat);
  const endX = cellX + (dxOff === 0 || !lonStep ? 0 : dxOff / lonStep * stepM);
  const endY = cellY + (dyOff === 0 || !mercStep ? 0 : dyOff / mercStep * stepM);
  const lastDx = endX - prev.x, lastDy = endY - prev.y, lastLen = Math.hypot(lastDx, lastDy);
  let lastAlt: number;
  if (air) {
    const fromCell = cells[2 * (m - 2)]!;
    const wx = (air.windX ?? 0) + (fromCell % size - half) * stepM;
    const wy = (air.windY ?? 0) + (Math.floor(fromCell / size) - half) * stepM;
    if (!sampleWind(air.field, wx, wy, cells[2 * (m - 2) + 1]!, windOut)) {
      if (m === 2) return 'Wind gap';
      lastAlt = -Infinity;
    } else {
      const lpm = lastLen > 0 ? moveLoss({ east: lastDx / lastLen, north: -lastDy / lastLen, distanceM: 1 }, speed, sink, windOut) : 0;
      if (!Number.isFinite(lpm) && m === 2) return null;
      lastAlt = Number.isFinite(lpm) ? prev.altitude - lastLen * lpm : -Infinity;
    }
  } else if (lastLossPerM !== undefined) {
    lastAlt = prev.altitude - lastLen * lastLossPerM;
  } else {
    const prevCell = cells[2 * (m - 2)]!;
    const cellLen = stepM * Math.hypot(lastCell % size - prevCell % size, Math.floor(lastCell / size) - Math.floor(prevCell / size));
    const scale = cellLen > 0 ? lastLen / cellLen : 1;
    lastAlt = prev.altitude + scale * (ground[lastCell]! + cells[2 * (m - 1) + 1]! - prev.altitude);
  }
  vertices.push({ xy: [lonNear(at.lon, prev.xy[0]), at.lat], x: endX, y: endY, altitude: lastAlt, ground: ground[lastCell]! });

  const d01 = Math.hypot(vertices[1]!.x - vertices[0]!.x, vertices[1]!.y - vertices[0]!.y);
  const stillLpm = d01 > 0 ? (vertices[0]!.altitude - vertices[1]!.altitude) / d01 : 0;

  const probeStride = Math.max(20, stepM / 2);
  const step = { east: 0, north: 0, distanceM: 1 };
  const probe = { lon: 0, lat: 0 };

  // Preserve mandatory downhill launch departure on sloped terrain (matching glide-model.ts).
  const v0 = vertices[0]!;
  let depIdx = 1;
  while (depIdx < m - 1 && Math.hypot(vertices[depIdx]!.x - v0.x, vertices[depIdx]!.y - v0.y) < departureM) depIdx++;
  const launchGround = height(origin);
  probe.lon = vertices[depIdx]!.xy[0];
  probe.lat = vertices[depIdx]!.xy[1];
  const depGround = height(probe);
  const depDist = Math.hypot(vertices[depIdx]!.x - v0.x, vertices[depIdx]!.y - v0.y);
  const slopeGrade = depDist > 0 && Number.isFinite(launchGround) && Number.isFinite(depGround) ? (launchGround - depGround) / depDist : 0;
  const sloped = slopeGrade >= 2 / departureM;
  const depBaseline = Math.min(departureM, depDist);

  const path: Sample[] = [{ xy: [v0.xy[0], v0.xy[1]], distance: 0, ground: v0.ground, altitude: v0.altitude }];
  let aIdx = 0, curAlt = v0.altitude, curDist = 0, curGround = v0.ground, segEndAlt = 0, segEndGround = 0;

  // 0 = ok, 1 = missing, 2 = wind-gap, 3 = blocked
  function walkSegment(bIdx: number, out: Sample[] | null) {
    const a = vertices[aIdx]!, b = vertices[bIdx]!;
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    if (length === 0) { segEndAlt = curAlt; segEndGround = curGround; return 0; }
    const shortcut = bIdx > aIdx + 1;
    if (!out && aIdx === 0 && sloped) {
      const probeDist = Math.min(depBaseline, length), frac = probeDist / length;
      probe.lon = a.xy[0] + frac * (b.xy[0] - a.xy[0]);
      probe.lat = a.xy[1] + frac * (b.xy[1] - a.xy[1]);
      const probeG = height(probe);
      if (!Number.isFinite(probeG) || (launchGround - probeG) / probeDist < slopeGrade * 0.8) return 3;
    }
    const maxLoss = (a.altitude - b.altitude) + 1e-4;
    const count = Math.max(out ? 1 : 2, 2 * Math.ceil(length / (2 * (out ? 20 : probeStride))));
    const ds = length / count;
    let lpm: number;
    let prevLon = a.xy[0], prevLat = a.xy[1], prevAgl = curAlt - curGround;
    if (air) {
      step.east = dx / length;
      step.north = -dy / length;
      if (!readWind(prevLon, prevLat, prevAgl)) return 2;
      lpm = moveLoss(step, speed, sink, windOut);
      if (!Number.isFinite(lpm)) return 3;
    } else {
      lpm = shortcut ? stillLpm : (a.altitude - b.altitude) / length;
      if (shortcut && length * lpm > maxLoss) return 3;
    }
    let alt = curAlt, g = curGround;
    for (let k = 1; k <= count; k++) {
      alt = air ? alt - ds * lpm : curAlt - k * ds * lpm;
      if (air && shortcut && curAlt - alt > maxLoss) return 3;
      const t = k / count;
      const lon = a.xy[0] + t * (b.xy[0] - a.xy[0]);
      const lat = a.xy[1] + t * (b.xy[1] - a.xy[1]);
      probe.lon = lon;
      probe.lat = lat;
      g = height(probe);
      if (!Number.isFinite(g)) return 1;
      if (alt <= g) return 3;
      if (air) {
        const agl = alt - g;
        const lo = prevAgl < agl ? prevAgl : agl, hi = prevAgl < agl ? agl : prevAgl;
        for (const lvl of air.field.levels) {
          if (lvl <= lo) continue;
          if (lvl >= hi) break;
          const f = (lvl - prevAgl) / (agl - prevAgl);
          if (!readWind(prevLon + f * (lon - prevLon), prevLat + f * (lat - prevLat), lvl)) return 2;
        }
        if (!readWind(lon, lat, agl)) return 2;
        lpm = moveLoss(step, speed, sink, windOut);
        if (!Number.isFinite(lpm)) return 3;
        prevLon = lon;
        prevLat = lat;
        prevAgl = agl;
      }
      if (out) out.push({ xy: [lon, lat], distance: curDist + k * ds, altitude: alt, ground: g });
    }
    segEndAlt = alt;
    segEndGround = g;
    return 0;
  }

  while (aIdx < m - 1) {
    let bestIdx = aIdx + 1;
    if (m - 1 > aIdx + 1) {
      if (!walkSegment(m - 1, null)) bestIdx = m - 1;
      else {
        let lo = aIdx + 1, hi = m - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (!walkSegment(mid, null)) lo = bestIdx = mid;
          else hi = mid;
        }
      }
    }
    const savedLen = path.length;
    let status = walkSegment(bestIdx, path);
    if (status && bestIdx > aIdx + 1) {
      path.length = savedLen;
      bestIdx = aIdx + 1;
      status = walkSegment(bestIdx, path);
    }
    if (status) return status === 1 ? undefined : status === 2 ? 'Wind gap' : null;
    aIdx = bestIdx;
    curAlt = segEndAlt;
    curDist = path.at(-1)!.distance;
    curGround = segEndGround;
  }
  const end = path.at(-1)!;
  return { path, distance: end.distance, loss: path[0]!.altitude - end.altitude, arrival: end.altitude - end.ground };
}
