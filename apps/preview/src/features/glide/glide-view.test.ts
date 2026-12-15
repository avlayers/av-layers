import { expect, it, vi } from 'vitest';
import { glidePath, solveGlide } from './glide-model';
import type { GlideTerrain } from './glide-terrain';
import { formatClearance } from './glide-scale';
import { footprint, glideRoute, inspectGlide, lowPoint, profilePoint, trace } from './glide-view';
import { decodeRoute, encodeRoute, MAX_TURNPOINTS } from '../route/route-model';

function terrain(size: number): GlideTerrain {
  const edge = size - 1;
  return {
    size, stepM: 100, ground: new Float32Array(size * size).fill(500),
    at: i => ({ lon: i % size, lat: edge - Math.floor(i / size) }),
    index: ({ lat, lon }) => (edge - lat) * size + lon,
    corners: [[0, edge], [edge, edge], [edge, 0], [0, 0]]
  };
}

it('applies the same minimum arrival to both footprints and keeps missing cells transparent', () => {
  const grid = terrain(3);
  vi.stubGlobal('ImageData', class { data = new Uint8ClampedArray(36); });
  const parent = new Int32Array(9).fill(-1);
  const still = { parent, arrival: Float32Array.of(80, 150, 200, NaN, 400, NaN, NaN, NaN, NaN) };
  const wind = { parent, arrival: Float32Array.of(70, 120, 220, 180, 400, NaN, NaN, NaN, NaN) };
  const compare = footprint(grid, wind, 150, still);
  expect(compare.areas).toEqual([10000, 20000, 10000]);
  expect(compare.limit).toBe(100);
  expect([...compare.image.data.filter((_, i) => i % 4 === 3)].map(Boolean))
    .toEqual([false, true, true, true, true, false, false, false, false]);
  const empty = footprint(grid, wind, 450);
  expect(empty.limit).toBeNull();
  expect(empty.areas).toEqual([0, 0, 0]);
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
  const read = (i: number) => trace(grid, glidePath(reach, i), grid.at(i), () => 500);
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
  const pin = inspectGlide(grid, reach, at, height, reach);
  const hourly = glidePath(solveGlide(input, 5), 5);
  expect(trace(grid, hourly, at, height)).toEqual(pin.flight);
  expect(pin.flight?.path.at(-1)).toMatchObject({ xy: [1.8, 1], ground: 515 });
  expect(pin.flight?.distance).toBeCloseTo(80);
  expect(pin.flight?.loss).toBeCloseTo(8);
  expect(pin.flight?.arrival).toBeCloseTo(77);
  expect(pin.stillM).toBe(pin.flight?.arrival);
  expect(inspectGlide(grid, reach, at, () => 593).flight).toBeNull();
  expect(reach.arrival[5]).toBe(90);
});

it('blocks a ridge or missing terrain between adjacent cells, including the still-air comparison', () => {
  const grid = terrain(3), at = grid.at(5);
  const reach = solveGlide({ ...grid, extraM: 100, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 });
  for (const peak of [595, NaN]) {
    const hit = inspectGlide(grid, reach, at, p => p.lon === 1.5 ? peak : 500, reach);
    expect(hit.flight).toBeNull();
    expect(hit.stillM).toBeUndefined();
    expect(hit.missing).toBe(Number.isNaN(peak) ? 'No terrain' : 'Out of reach');
  }
});

it('reads the terrain directly under longer steps and diagonal crossings at most 20 m apart', () => {
  const grid = terrain(5);
  grid.ground[7] = 681;
  grid.ground[6] = 670;
  const reach = solveGlide({ ...grid, extraM: 200, ratio: 10, speedKmh: 36, eastMs: 0, northMs: 0 });
  const flight = inspectGlide(grid, reach, grid.at(1), p => p.lat === 3 ? 650 : 500).flight!;
  expect(flight.path).toContainEqual(expect.objectContaining({ xy: [1.5, 3], ground: 650 }));
  expect(flight.distance).toBeCloseTo(100 * Math.sqrt(5));
  for (const [i, p] of flight.path.entries()) {
    expect(p.altitude).toBeCloseTo(700 - p.distance / 10);
    if (i) expect(p.distance - flight.path[i - 1]!.distance).toBeLessThanOrEqual(20);
  }
  const diagonal = inspectGlide(grid, reach, grid.at(6), p => p.lat === 2.5 ? 635 : 500).flight!;
  expect(diagonal.path.find(p => p.ground === 635)?.distance).toBeCloseTo(50 * Math.SQRT2);
});

it('hands off the endpoints and bends to Route across the dateline within its point budget', () => {
  const flight = { distance: 4000, loss: 500, arrival: 100 };
  const sample = (lon: number, lat: number) => ({ xy: [lon, lat], ground: 0, altitude: 100, distance: 0 });
  const path = [sample(179.98, 0), sample(179.99, 0), sample(180, 0), sample(180.01, 0.01)];
  const mapped = decodeRoute(encodeRoute(glideRoute({ ...flight, path })));
  expect(mapped).toEqual([{ lon: 179.98, lat: 0 }, { lon: -180, lat: 0 }, { lon: -179.99, lat: 0.01 }]);
  const zigzag = Array.from({ length: 80 }, (_, i) => sample(i * 0.001, i % 2 * 0.002));
  expect(glideRoute({ ...flight, path: zigzag }).length).toBeLessThanOrEqual(MAX_TURNPOINTS);
});
