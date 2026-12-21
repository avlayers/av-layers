import { expect, it, vi } from 'vitest';
import { METRES_PER_DEGREE } from '../map/mercator';
import { glidePath, solveGlide } from './glide-model';
import type { GlideTerrain } from './glide-terrain';
import { formatClearance } from './glide-scale';
import { footprint, inspectGlide, lowPoint, profilePoint, tracePin, windAt } from './glide-view';

const still = { extraM: 10, ratio: 10, speedKmh: 36 };
const trace = (grid: GlideTerrain, cells: Float32Array, at: Parameters<typeof tracePin>[2], height: Parameters<typeof tracePin>[3]) => {
  const flight = tracePin(grid, cells, at, height, still);
  return flight === 'Wind gap' ? null : flight;
};

function terrain(size: number): GlideTerrain {
  const edge = size - 1;
  return {
    size, stepM: 100, ground: new Float32Array(size * size).fill(500),
    at: i => ({ lon: i % size, lat: edge - Math.floor(i / size) }),
    index: ({ lat, lon }) => (edge - lat) * size + lon,
    corners: [[0, edge], [edge, edge], [edge, 0], [0, 0]]
  };
}

it('applies the minimum arrival to the footprint and keeps missing cells transparent', () => {
  const grid = terrain(3);
  vi.stubGlobal('ImageData', class { data = new Uint8ClampedArray(36); });
  const parent = new Int32Array(9).fill(-1);
  const wind = { parent, arrival: Float32Array.of(70, 120, 220, 180, 400, NaN, NaN, NaN, NaN) };
  const area = footprint(grid, wind, 150);
  expect(area.areaM2).toBe(30000);
  expect(area.limit).toBe(100);
  expect([...area.image.data.filter((_, i) => i % 4 === 3)].map(Boolean))
    .toEqual([false, false, true, true, true, false, false, false, false]);
  const partial = footprint(grid, { ...wind, missingWind: true }, 150);
  expect(partial.missingWind).toBe(true);
  expect(partial.areaM2).toBe(area.areaM2);
  expect(partial.image.data[35]).toBe(0);
  const empty = footprint(grid, wind, 450);
  expect(empty.limit).toBeNull();
  expect(empty.areaM2).toBe(0);
  expect(empty.sw).toEqual(empty.ne);
});

it('distinguishes small positive clearances from a ground contact', () => {
  expect(formatClearance(0, 'metric')).toBe('0 m');
  expect(formatClearance(0.1, 'metric')).toBe('<1 m');
  expect(formatClearance(0.1, 'imperial')).toBe('<1 ft');
  expect(formatClearance(0.61, 'imperial')).toBe('2 ft');
});

it('limits red to low arrivals and keeps the same continuous colours above a changed minimum', () => {
  const grid = terrain(3);
  vi.stubGlobal('ImageData', class { data = new Uint8ClampedArray(36); });
  const reach = { parent: new Int32Array(9), arrival: Float32Array.of(10, 50, 100, 150, 170, 300, 800, 1500, 1700) };
  const { data } = footprint(grid, reach, 0).image;
  const rgb = (i: number) => Array.from(data.slice(i * 4, i * 4 + 3));
  expect(rgb(0)[1]).toBeLessThan(60);
  expect(rgb(1)).toEqual([255, 158, 25]);
  expect(rgb(2)).toEqual([255, 222, 65]);
  expect(rgb(3)).not.toEqual(rgb(4));
  expect(rgb(5)[1]).toBeGreaterThan(rgb(5)[0]!);
  expect(rgb(6)[2]).toBeGreaterThan(rgb(6)[1]!);
  expect(rgb(7)).toEqual(rgb(8));
  expect(footprint(grid, reach, 300).image.data.slice(20)).toEqual(data.slice(20));
});

it('measures the path around terrain and the altitude lost along it', () => {
  const grid = terrain(3);
  const reach = { parent: Int32Array.of(1, 4, -1, -1, -1), arrival: Float32Array.of(200, 210, NaN, NaN, 220) };
  const read = (i: number) => trace(grid, glidePath(reach, i), grid.at(i), p => p.lon < 0.8 && p.lat < 1.8 ? 800 : 500);
  const result = read(0)!;
  expect(result.distance).toBe(200);
  expect(result.loss).toBe(20);
  expect(result.path.filter(p => p.distance % 100 === 0).map(p => p.altitude)).toEqual([720, 710, 700]);
  expect(read(2)).toBeNull();
  expect(read(-1)).toBeNull();
});

it('reads the cursor along the plotted distance, including changing ground speed and the landing', () => {
  const path = [
    { xy: [6, 46], distance: 0, ground: 990, altitude: 1000 },
    { xy: [6, 45.999], distance: 100, ground: 970, altitude: 990 },
    { xy: [6.004, 45.999], distance: 400, ground: 710, altitude: 930 }
  ];
  const flight = { path, distance: 400, loss: 70, arrival: 220 };
  const read = (f: number) => profilePoint(flight, f, { ratio: 10, speedKmh: 36, extraM: 10 });
  expect(read(0)).toMatchObject({ agl: 10, groundSpeed: 10 });
  expect(read(0.5)).toMatchObject({ distance: 200, altitude: 970, groundSpeed: 5 });
  expect(read(0.5).at.lon).toBeCloseTo(6.001333);
  expect(read(1)).toMatchObject({ agl: flight.arrival, ground: 710 });
  const field = { size: 3, stepM: 100, levels: [10], east: new Float32Array(9), north: new Float32Array(9), maxWindMs: 4 };
  field.east[2] = 4;
  const dragged = { field, windX: 100, windY: -100, eastMs: 4, northMs: 0 };
  expect(profilePoint(flight, 0, { ratio: 10, speedKmh: 36, extraM: 10 }, dragged).wind?.eastMs).toBe(4);
});

it('retains the outermost wind node after a round trip through longitude', () => {
  const field = { size: 3, stepM: 12000, levels: [10], east: new Float32Array(9), north: new Float32Array(9), maxWindMs: 0 };
  const origin = { lat: 0, lon: 5 };
  const at = (m: number) => ({ lat: 0, lon: origin.lon + m / METRES_PER_DEGREE });
  expect(windAt(field, origin, at(12000), 10)?.windX).toBe(12000);
  expect(windAt(field, origin, at(12000.01), 10)).toBeNull();
});

it('highlights the tightest interior clearance without marking the launch or the approach', () => {
  const path = (heights: number[]) => heights.map((agl, i) => ({ xy: [0, 0], altitude: 500, ground: 500 - agl, distance: i * 20 }));
  expect(lowPoint(path([10, 30, 70, 50, 60, 25, 8]))).toBeUndefined();
  expect(lowPoint(path([10, 60, 30, 70, 18, 40, 3]))?.distance).toBe(80);
});

it('keeps ground speed to the exact pin and gives the same arrival for the hour and the map', () => {
  const grid = terrain(3), at = { lat: 1, lon: 1.8 };
  grid.index = () => 5;
  const input = { ...grid, extraM: 100, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 };
  const reach = solveGlide(input), height = () => 515;
  const pin = inspectGlide(grid, reach, at, height, still);
  const hourly = glidePath(solveGlide(input, 5), 5);
  expect(trace(grid, hourly, at, height)).toEqual(pin.flight);
  expect(pin.flight?.path.at(-1)).toMatchObject({ xy: [1.8, 1], ground: 515 });
  expect(pin.flight?.distance).toBeCloseTo(80);
  expect(pin.flight?.loss).toBeCloseTo(8);
  expect(pin.flight?.arrival).toBeCloseTo(77);
  expect(inspectGlide(grid, reach, at, () => 593, still).flight).toBeNull();
  expect(reach.arrival[5]).toBe(90);
});

function localTerrain(pin: number) {
  return { ...terrain(9), stepM: 40, index: () => pin,
    at: (i: number) => ({ lat: (4 - Math.floor(i / 9)) * 40 / METRES_PER_DEGREE, lon: (i % 9 - 4) * 40 / METRES_PER_DEGREE }) };
}

it.each([NaN, -16])('checks wind in a dip between reachable cells with %s m/s at 100 m AGL', upper => {
  const grid = localTerrain(41), at = grid.at(41);
  const field = { size: 3, stepM: 1500, levels: [10, 20, 100], east: new Float32Array(27).fill(-6), north: new Float32Array(27), maxWindMs: 16 };
  field.east.fill(upper, 18);
  const air = { extraM: 20, ratio: 8, speedKmh: 36, field };
  const input = { ...grid, ...air, eastMs: -6, northMs: 0 };
  const reach = solveGlide(input), hourly = glidePath(solveGlide(input, 41), 41);
  expect(inspectGlide(grid, reach, at, () => 500, air).flight?.arrival).toBeCloseTo(7.5);
  const height = (p: { lon: number }) => p.lon === at.lon / 2 ? 460 : 500;
  const missing = Number.isNaN(upper) ? 'Wind gap' : 'Out of reach';
  expect(inspectGlide(grid, reach, at, height, air)).toMatchObject({ flight: null, missing });
  expect(tracePin(grid, hourly, at, height, air)).toBe(Number.isNaN(upper) ? 'Wind gap' : null);
});

it('solves the exact final heading for the pin and the hour even when the cell centre is reachable', () => {
  const grid = localTerrain(50);
  const field = { size: 3, stepM: 1500, levels: [10, 100], east: new Float32Array(18).fill(13), north: new Float32Array(18), maxWindMs: 13 };
  const air = { extraM: 100, ratio: 8, speedKmh: 36, field };
  const input = { ...grid, ...air, eastMs: 13, northMs: 0 };
  const reach = solveGlide(input), hourly = glidePath(solveGlide(input, 50), 50);
  const height = () => 500;
  const inspect = (east: number, south: number) => {
    const at = { lon: east / METRES_PER_DEGREE, lat: -south / METRES_PER_DEGREE };
    const pin = inspectGlide(grid, reach, at, height, air);
    expect(tracePin(grid, hourly, at, height, air)).toEqual(pin.flight);
    return pin.flight;
  };
  expect(reach.arrival[50]).toBeGreaterThan(0);
  expect(inspect(21, 59)).toBeNull();
  const flight = inspect(48, 36)!;
  const speed = 13 * 0.8 + Math.sqrt(10 ** 2 - (13 * 0.6) ** 2);
  expect(flight.arrival).toBeCloseTo(100 - 60 * 1.25 / speed);
  expect(profilePoint(flight, 1, air).groundSpeed).toBeCloseTo(speed);
  const at = { lon: 48 / METRES_PER_DEGREE, lat: -36 / METRES_PER_DEGREE };
  const below = () => 480;
  expect(inspectGlide(grid, reach, at, below, air)).toMatchObject({ flight: null, missing: 'Wind gap' });
  expect(tracePin(grid, hourly, at, below, air)).toBe('Wind gap');
});

it('blocks a ridge or missing terrain between adjacent cells', () => {
  const grid = terrain(3), at = grid.at(5);
  const reach = solveGlide({ ...grid, extraM: 100, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 });
  for (const peak of [595, NaN]) {
    const hit = inspectGlide(grid, reach, at, p => p.lon === 1.5 ? peak : 500, still);
    expect(hit.flight).toBeNull();
    expect(hit.missing).toBe(Number.isNaN(peak) ? 'No terrain' : 'Out of reach');
  }
});

it('reads the terrain directly under longer steps and diagonal crossings at most 20 m apart', () => {
  const grid = terrain(5);
  grid.ground[7] = 681;
  grid.ground[6] = 670;
  const reach = solveGlide({ ...grid, extraM: 200, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 });
  const flight = inspectGlide(grid, reach, grid.at(1), p => p.lat === 3 ? 650 : 500, still).flight!;
  expect(flight.path).toContainEqual(expect.objectContaining({ xy: [1.5, 3], ground: 650 }));
  expect(flight.distance).toBeCloseTo(100 * Math.sqrt(5));
  for (const [i, p] of flight.path.entries()) {
    expect(p.altitude).toBeCloseTo(700 - p.distance / 10);
    if (i) expect(p.distance - flight.path[i - 1]!.distance).toBeLessThanOrEqual(20);
  }
  const diagonal = inspectGlide(grid, reach, grid.at(6), p => p.lat === 2.5 ? 635 : 500, still).flight!;
  expect(diagonal.path.find(p => p.ground === 635)?.distance).toBeCloseTo(50 * Math.SQRT2);
});

it('string-pulls a multi-step open-air dogleg into a straight line with exact bearing and lower loss', () => {
  const grid = localTerrain(53); // 9x9, stepM = 40, launch at (4,4)=40, target at (8,5)=53 => dx=+4, dy=+1 (14 deg)
  const reach = solveGlide({ ...grid, extraM: 200, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 });
  const raw = glidePath(reach, 53);
  expect(raw.length / 2).toBeGreaterThan(2); // 16-direction Dijkstra needs at least 2 segments for (4, 1)
  const flight = inspectGlide(grid, reach, grid.at(53), () => 500, still).flight!;
  const straightM = Math.hypot(4, 1) * grid.stepM;
  expect(flight.distance).toBeCloseTo(straightM, 3);
  expect(flight.loss).toBeCloseTo(straightM / 10, 3);
  expect(flight.arrival).toBeGreaterThan(reach.arrival[53]!);
  // First step points directly along the true bearing (dx=4, dy=-1 in lat), not a discrete 0° or 26.6° heading.
  const [lon0, lat0] = flight.path[0]!.xy, [lon1, lat1] = flight.path[1]!.xy;
  expect((lat1! - lat0!) / (lon1! - lon0!)).toBeCloseTo(-0.25, 4);
});

it('preserves terrain clearance and mandatory downhill slope departure when string-pulling', () => {
  // West-facing slope: west (smaller x) is downhill, east (larger x) is uphill.
  const grid = localTerrain(43); // target 3 cells east (uphill behind launch)
  for (let i = 0; i < grid.ground.length; i++) grid.ground[i] = 1000 + (i % 9 - 4) * 40 * 0.3;
  const height = (p: { lon: number }) => 1000 + p.lon * METRES_PER_DEGREE * 0.3;
  const reach = solveGlide({ ...grid, extraM: 500, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 });
  const uphill = inspectGlide(grid, reach, grid.at(43), height, still).flight!;
  // Must depart downhill (west, lon < 0) first rather than cutting uphill into the launch slope.
  expect(uphill.path[1]!.xy[0]).toBeLessThan(0);

  // Flying downhill into the valley at (dx=-4, dy=+1) smooths cleanly into a straight line.
  const downhillGrid = { ...grid, index: () => 45 }; // (0, 5) => dx=-4, dy=+1
  const downhill = inspectGlide(downhillGrid, reach, downhillGrid.at(45), height, still).flight!;
  expect(downhill.distance).toBeCloseTo(Math.hypot(4, 1) * 40, 3);
});

it('string-pulls safely in uniform wind and rejects shortcuts through headwind pockets or wind gaps', () => {
  const grid = localTerrain(53); // dx=+4, dy=+1 (160 m east, 40 m south)
  const uniform = { size: 3, stepM: 1500, levels: [10, 500], east: new Float32Array(18).fill(4), north: new Float32Array(18), maxWindMs: 4 };
  const air = { extraM: 200, ratio: 8, speedKmh: 36, field: uniform };
  const reach = solveGlide({ ...grid, ...air, eastMs: 4, northMs: 0 });
  const hourly = glidePath(solveGlide({ ...grid, ...air, eastMs: 4, northMs: 0 }, 53), 53);
  const flight = inspectGlide(grid, reach, grid.at(53), () => 500, air).flight!;
  expect(tracePin(grid, hourly, grid.at(53), () => 500, air)).toEqual(flight);
  expect(flight.distance).toBeCloseTo(Math.hypot(4, 1) * 40, 3);
  expect(flight.arrival).toBeGreaterThanOrEqual(reach.arrival[53]! - 1e-3);

  // Place a strong headwind pocket (northMs = +9 m/s opposing southward flight) on the chord at (4, 5) and (4, 6).
  const fineField = { size: 9, stepM: 40, levels: [10, 500], east: new Float32Array(162), north: new Float32Array(162), maxWindMs: 9 };
  for (const idx of [49, 58]) {
    fineField.north[idx] = 9;
    fineField.north[81 + idx] = 9;
  }
  const pocketGrid = localTerrain(76); // (4, 8) = 4 cells south of launch (160 m)
  const pocketAir = { extraM: 200, ratio: 8, speedKmh: 36, field: fineField };
  const pocketReach = solveGlide({ ...pocketGrid, ...pocketAir, eastMs: 0, northMs: 0 });
  const detoured = inspectGlide(pocketGrid, pocketReach, pocketGrid.at(76), () => 500, pocketAir).flight!;
  expect(detoured).not.toBeNull();
  // Must detour around the headwind pocket rather than shortcutting straight through it (160 m chord).
  expect(detoured.distance).toBeGreaterThan(161);
  // Direct chord through 9 m/s headwind would lose > 50 m; detour loses far less.
  expect(detoured.loss).toBeLessThan(35);
});

it('detects a vertical NaN wind-gap layer crossed during a steep terrain drop', () => {
  const grid = localTerrain(41); // 1 cell east of launch (40 m)
  grid.ground.fill(800); // flat 800 m grid so solveGlide reaches cell 41 at 30 m -> 25 m AGL
  // Level 100 m AGL is NaN while 10, 50, 150, 300 m AGL are valid.
  const field = { size: 3, stepM: 1500, levels: [10, 50, 100, 150, 300], east: new Float32Array(45), north: new Float32Array(45), maxWindMs: 0 };
  field.east.fill(NaN, 18, 27);
  const air = { extraM: 30, ratio: 8, speedKmh: 36, field };
  const reach = solveGlide({ ...grid, ...air, eastMs: 0, northMs: 0 });
  // Sub-cell canyon dip to 600 m at midpoint jumps AGL from 30 m -> ~227.5 m -> 25 m, straddling the 100 m NaN layer.
  const midLon = grid.at(41).lon / 2;
  const height = (p: { lon: number }) => Math.abs(p.lon - midLon) < 1e-6 ? 600 : 800;
  expect(inspectGlide(grid, reach, grid.at(41), height, air)).toMatchObject({ flight: null, missing: 'Wind gap' });
  expect(tracePin(grid, glidePath(reach, 41), grid.at(41), height, air)).toBe('Wind gap');
});

it('keeps the clearance past the ramp over the terrain the pin trace crosses, but not on the final step', () => {
  // 31 cells 100 m apart: from 300 m over flat ground the straight line is at 180 m, 1,200 m out.
  const grid = terrain(31);
  grid.ground.fill(0);
  const launch = grid.ground.length >> 1, pin = launch + 14;
  const reach = solveGlide({ ...grid, extraM: 300, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0, minArrival: 0 });
  const ridge = (top: number, at = 27) => (p: { lon: number }) => Math.abs(p.lon - at) <= 0.25 ? top : 0;
  const flight = (top: number, at?: number) => trace(grid, glidePath(reach, pin), grid.at(pin), ridge(top, at));
  expect(flight(170)).toBeNull();
  expect(flight(125)?.arrival).toBeCloseTo(160);
  // A 20 m pass 200 m out is inside the ramp, so it flies and shows as the low point.
  const low = flight(260, 17)!;
  expect(lowPoint(low.path)?.distance).toBeCloseTo(220);
  // The last grid step is the approach to the pin: Min arrival judges it.
  expect(flight(150, 29)?.arrival).toBeCloseTo(10);
  expect(flight(150, 28.5)?.arrival).toBeCloseTo(160);
  expect(flight(150, 27.75)).toBeNull();
});
