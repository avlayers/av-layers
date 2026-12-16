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

  // Preserve mandatory downhill launch departure on sloped terrain (matching glide-model.ts).
  let depIdx = 1;
  while (depIdx < m - 1 && Math.hypot(vertices[depIdx]!.x - vertices[0]!.x, vertices[depIdx]!.y - vertices[0]!.y) < departureM) depIdx++;
  const launchGround = height(origin);
  const depGround = height({ lon: vertices[depIdx]!.xy[0], lat: vertices[depIdx]!.xy[1] });
  const depDist = Math.hypot(vertices[depIdx]!.x - vertices[0]!.x, vertices[depIdx]!.y - vertices[0]!.y);
  const slopeGrade = depDist > 0 && Number.isFinite(launchGround) && Number.isFinite(depGround) ? (launchGround - depGround) / depDist : 0;
  const sloped = slopeGrade >= 2 / departureM;

  type Segment = { samples: Sample[]; endAlt: number; endGround: number };
  function evalSegment(aIdx: number, bIdx: number, startAlt: number, startDist: number, startGround: number): Segment | 'missing' | 'wind-gap' | 'blocked' {
    const a = vertices[aIdx]!, b = vertices[bIdx]!;
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    if (length === 0) return { samples: [], endAlt: startAlt, endGround: startGround };
    const shortcut = bIdx > aIdx + 1;
    if (shortcut && aIdx === 0 && bIdx > depIdx && sloped) {
      const probeDist = Math.min(departureM, length), frac = probeDist / length;
      const probeG = height({ lon: a.xy[0] + frac * (b.xy[0] - a.xy[0]), lat: a.xy[1] + frac * (b.xy[1] - a.xy[1]) });
      if (!Number.isFinite(probeG) || (launchGround - probeG) / probeDist < slopeGrade * 0.8) return 'blocked';
    }
    const maxLoss = (a.altitude - b.altitude) + 1e-4;
    const count = Math.max(1, 2 * Math.ceil(length / 40));
    const ds = length / count;
    const samples: Sample[] = [];
    if (air) {
      const east = dx / length, north = -dy / length;
      if (!readWind(a.xy[0], a.xy[1], startAlt - startGround)) return 'wind-gap';
      let alt = startAlt;
      for (let k = 1; k <= count; k++) {
        const lpm = moveLoss({ east, north, distanceM: 1 }, speed, sink, windOut);
        if (!Number.isFinite(lpm)) return 'blocked';
        alt -= ds * lpm;
        const t = k / count;
        const lon = a.xy[0] + t * (b.xy[0] - a.xy[0]);
        const lat = a.xy[1] + t * (b.xy[1] - a.xy[1]);
        const g = height({ lon, lat });
        if (!Number.isFinite(g)) return 'missing';
        if (alt <= g) return 'blocked';
        if (!readWind(lon, lat, alt - g)) return 'wind-gap';
        if (!Number.isFinite(moveLoss({ east, north, distanceM: 1 }, speed, sink, windOut))) return 'blocked';
        samples.push({ xy: [lon, lat], distance: startDist + k * ds, altitude: alt, ground: g });
      }
      if (shortcut && startAlt - alt > maxLoss) return 'blocked';
      return { samples, endAlt: alt, endGround: samples.at(-1)!.ground };
    }
    const lpm = shortcut ? stillLpm : (a.altitude - b.altitude) / length;
    if (shortcut && length * lpm > maxLoss) return 'blocked';
    for (let k = 1; k <= count; k++) {
      const t = k / count;
      const lon = a.xy[0] + t * (b.xy[0] - a.xy[0]);
      const lat = a.xy[1] + t * (b.xy[1] - a.xy[1]);
      const alt = startAlt - k * ds * lpm;
      const g = height({ lon, lat });
      if (!Number.isFinite(g)) return 'missing';
      if (alt <= g) return 'blocked';
      samples.push({ xy: [lon, lat], distance: startDist + k * ds, altitude: alt, ground: g });
    }
    const last = samples.at(-1)!;
    return { samples, endAlt: last.altitude, endGround: last.ground };
  }

  const start = vertices[0]!;
  const path: Sample[] = [{ xy: [start.xy[0], start.xy[1]], distance: 0, ground: start.ground, altitude: start.altitude }];
  let aIdx = 0, curAlt = start.altitude, curDist = 0, curGround = start.ground;
  while (aIdx < m - 1) {
    let bestIdx = aIdx + 1;
    let bestSeg: Segment | undefined;
    if (m - 1 > aIdx + 1) {
      const direct = evalSegment(aIdx, m - 1, curAlt, curDist, curGround);
      if (typeof direct === 'object') {
        bestIdx = m - 1;
        bestSeg = direct;
      } else if (m - 1 - aIdx <= 16) {
        for (let b = m - 2; b > aIdx + 1; b--) {
          const seg = evalSegment(aIdx, b, curAlt, curDist, curGround);
          if (typeof seg === 'object') { bestIdx = b; bestSeg = seg; break; }
        }
      } else {
        let lo = aIdx + 1, hi = m - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          const seg = evalSegment(aIdx, mid, curAlt, curDist, curGround);
          if (typeof seg === 'object') { lo = mid; bestIdx = mid; bestSeg = seg; }
          else hi = mid;
        }
      }
    }
    if (!bestSeg) {
      const seg = evalSegment(aIdx, aIdx + 1, curAlt, curDist, curGround);
      if (seg === 'missing') return undefined;
      if (seg === 'wind-gap') return 'Wind gap';
      if (seg === 'blocked') return null;
      bestSeg = seg;
    }
    for (const s of bestSeg.samples) path.push(s);
    aIdx = bestIdx;
    curAlt = bestSeg.endAlt;
    curDist = path.at(-1)!.distance;
    curGround = bestSeg.endGround;
  }
  const end = path.at(-1)!;
  return { path, distance: end.distance, loss: path[0]!.altitude - end.altitude, arrival: end.altitude - end.ground };
}
