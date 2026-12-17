import { describe, expect, it } from 'vitest';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { PRECIP_DRY_LIGHTNING, PRECIP_LIGHTNING, PRECIP_STORM, PRECIP_STORM_SHIFT } from '@av/contracts/wind-data';
import type { FieldMosaic } from '@av/client';
import { BOLT_POINTS as WINDGRAM_BOLT } from '@av/windgram/glyphs';
import { BOLT_POINTS } from './bolt-shape';
import { stormCandidates, type StormCandidate } from './storm-bolts';
import { boltFeatures } from './storm-bolt-layer';

// A 0.25° global grid whose node (x, y) sits at lon x/4 − 180, lat y/4 − 90.
const grid = { kind: 'regular-latlon', width: 1440, height: 720, lon0: -180, lat0: -90, dx: 0.25, dy: 0.25, earthRadiusM: 6371000, wrapLongitude: true } as const;
const STORM = PRECIP_STORM << PRECIP_STORM_SHIFT;

/** A stride-`stride` mosaic `width` wide from level node (`originX`, `originY`), storming at `storms` (texel index → stored rate, flags). */
function mosaic(stride: number, originX: number, width: number, storms: Record<number, [number, number]>, originY = 400): FieldMosaic {
  const values = new Uint16Array(width * 20), flags = new Uint8Array(width * 20);
  for (const [i, [value, flag]] of Object.entries(storms)) { values[+i] = value; flags[+i] = flag; }
  return { buildId: 'b', frame: 'f', layer: 'precip-rate', scale: 100, offset: 0, stride, originX, originY, width, height: 20, bytes: 0, values, flags, release: () => {} };
}

describe('stormCandidates', () => {
  const geometry = prepareGridGeometry(grid), everywhere = { west: -180, east: 180, south: -85, north: 85 };

  it('takes each storm texel at its node centre with its rain, 0 where the rate is unavailable', () => {
    const bolts = stormCandidates(mosaic(1, 100, 10, { 3: [250, STORM], 12: [80, STORM | 2], 7: [10, STORM], 5: [400, 0] }), grid, geometry, everywhere);
    // A native cell with no rain of its own (unavailable, or under 0.15 mm/h) gets no bolt.
    expect(bolts.candidates).toEqual([{ lon: -180 + 103 / 4, lat: -90 + 400 / 4, rate: 2.5, id: 400 * 1440 + 103, level: PRECIP_STORM }]);
    // Level 3 (model lightning) and level 1 (dry lightning) are storms and keep their levels; level 1 renders even when rain = 0 at stride = 1.
    const lightning = stormCandidates(mosaic(1, 100, 10, { 3: [250, PRECIP_LIGHTNING << PRECIP_STORM_SHIFT], 4: [0, PRECIP_DRY_LIGHTNING << PRECIP_STORM_SHIFT] }), grid, geometry, everywhere);
    expect(lightning.candidates.map(c => [c.id, c.level, c.rate])).toEqual([
      [400 * 1440 + 103, PRECIP_LIGHTNING, 2.5],
      [400 * 1440 + 104, PRECIP_DRY_LIGHTNING, 0]
    ]);
    expect(lightning.levelAt(-90 + 400 / 4, -180 + 104 / 4)).toBe(PRECIP_DRY_LIGHTNING);
    const coarse = stormCandidates(mosaic(2, 50, 10, { 12: [0, STORM | 2], 14: [0, PRECIP_DRY_LIGHTNING << PRECIP_STORM_SHIFT] }, 200), grid, geometry, everywhere);
    expect(coarse.candidates.map(c => [c.rate, c.level])).toEqual([[0, PRECIP_STORM], [0, PRECIP_DRY_LIGHTNING]]);
    // Two grid lengths of 28 km exceed the 12 km floor.
    expect(bolts.floorM).toBeCloseTo(2 * 0.25 * Math.PI / 180 * 6371000, -2);
  });

  it('places a coarse texel at its block centre, keeps one of a wrapped repeat, and drops texels outside the crop', () => {
    const level = 1440 / 4, repeat = mosaic(4, level - 2, level + 4, { 1: [300, STORM], [level + 1]: [300, STORM], 3: [300, STORM] }, 100);
    const bolts = stormCandidates(repeat, grid, geometry, { west: 170, east: 180.5, south: -85, north: 85 });
    expect(bolts.candidates.map(c => [c.lon, c.lat])).toEqual([[-180 + ((level - 1) * 4 + 1.5) / 4, -90 + (100 * 4 + 1.5) / 4]]);
    // A crop reaching west past −180 keeps a storm there in its own longitudes.
    const west = stormCandidates(mosaic(1, 1438, 1, { 0: [300, STORM] }), grid, geometry, { west: -190, east: -170, south: -85, north: 85 });
    expect(west.candidates.map(c => c.lon)).toEqual([179.5 - 360]);
  });
});

describe('StormBolts.levelAt', () => {
  const geometry = prepareGridGeometry(grid), everywhere = { west: -180, east: 180, south: -85, north: 85 };
  it('reads the storm level of the loaded texel under a point, dry or not, and the level it came from', () => {
    // Native texel 7 storms with model lightning but no rain of its own: no bolt, yet the point reads its level.
    const native = stormCandidates(mosaic(1, 100, 10, { 3: [250, STORM], 7: [10, PRECIP_LIGHTNING << PRECIP_STORM_SHIFT] }), grid, geometry, everywhere);
    const at = (x: number, y: number) => native.levelAt(-90 + y / 4, -180 + x / 4);
    expect([at(103, 400), at(107.4, 400.4), at(104, 400), native.stride, native.texels]).toEqual([PRECIP_STORM, PRECIP_LIGHTNING, 0, 1, 2]);
    // A coarse texel covers its block, across the antimeridian too.
    const coarse = stormCandidates(mosaic(4, 359, 1, { 0: [300, STORM] }, 100), grid, geometry, everywhere);
    expect([coarse.levelAt(-90 + 401.5 / 4, 179.5), coarse.levelAt(-90 + 401.5 / 4, 179.5 - 360), coarse.levelAt(-90 + 405 / 4, 179.5), coarse.stride]).toEqual([PRECIP_STORM, PRECIP_STORM, 0, 4]);
  });

  it('reads nothing past a non-wrapping grid\'s edge, not the next row\'s far end', () => {
    const regional = { ...grid, width: 10, height: 10, lon0: 0, lat0: 0, dx: 1, dy: 1, wrapLongitude: false } as const;
    const bolts = stormCandidates(mosaic(1, 0, 10, { 9: [300, STORM], 10: [300, STORM] }, 0), regional, prepareGridGeometry(regional), everywhere);
    expect([bolts.levelAt(0, 9), bolts.levelAt(1, -1), bolts.levelAt(0, 10), bolts.levelAt(-1, 9)]).toEqual([PRECIP_STORM, 0, 0, 0]);
  });
});

describe('boltFeatures', () => {
  // A dense storm line: candidates every 0.1° along 20° of latitude 30, rain rising eastward.
  const line: StormCandidate[] = Array.from({ length: 200 }, (_, i) => ({ lon: 140 + i / 10, lat: -30, rate: 1 + i / 100, id: i, level: PRECIP_STORM }));
  const bolts = { candidates: line, floorM: 12_000 };
  const world = (lon: number) => (lon + 180) / 360;

  it('spaces bolts a bucket apart at every zoom, adds bolts zooming in, and never depends on candidate order', () => {
    const features = boltFeatures(bolts), reversed = boltFeatures({ ...bolts, candidates: [...line].reverse() });
    expect(reversed).toEqual(expect.arrayContaining(features));
    expect(reversed).toHaveLength(features.length);
    let previous = 0;
    for (let zoom = 3; zoom <= 12; zoom++) {
      const shown = features.filter(f => f.properties.minZoom <= zoom).map(f => world(f.geometry.coordinates[0]!)).sort((a, b) => a - b);
      const cell = Math.max(64 / (512 * 2 ** zoom), 12_000 / 40_075_016);
      shown.slice(1).forEach((x, i) => expect(x - shown[i]!).toBeGreaterThanOrEqual(0.75 * cell - 1e-12));
      expect(shown.length).toBeGreaterThanOrEqual(previous);
      previous = shown.length;
    }
    // The heaviest rain shows first.
    expect(features.find(f => f.properties.minZoom === 3)!.geometry.coordinates[0]).toBeCloseTo(140 + 199 / 10);
  });

  it('ranks model lightning above wetter storms, so a level-3 bolt wins its bucket', () => {
    // Two storms 1 km apart: the drier one has model lightning.
    const wet = { lon: 10, lat: 45, rate: 9, id: 1, level: PRECIP_STORM } as const, lit = { lon: 10.01, lat: 45, rate: 0.5, id: 2, level: PRECIP_LIGHTNING } as const;
    for (const candidates of [[wet, lit], [lit, wet]]) {
      expect(boltFeatures({ candidates, floorM: 12_000 }).map(f => [f.geometry.coordinates[0], f.properties])).toEqual([[10.01, { minZoom: 3, level: PRECIP_LIGHTNING }]]);
    }
  });

  it('keeps bolts two grid lengths apart on the ground at any latitude, then 12 km, so a zoomed-in phone screen over a storm finds one', () => {
    const groundKm = (a: number[], b: number[]) => {
      const rad = Math.PI / 180, lat = (a[1]! + b[1]!) / 2 * rad;
      return Math.hypot((a[0]! - b[0]!) * rad * Math.cos(lat), (a[1]! - b[1]!) * rad) * 6371;
    };
    const mercator = ([lon, lat]: number[]) => { const s = Math.sin(lat! * Math.PI / 180); return [(lon! + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)]; };
    for (const lat of [0, 45, 52]) {
      // A 30 × 30 block of 0.25° (28 km) storm cells, all raining alike.
      const block: StormCandidate[] = Array.from({ length: 900 }, (_, i) => ({ lon: 10 + (i % 30) / 4, lat: lat + Math.floor(i / 30) / 4, rate: 1, id: i, level: PRECIP_STORM }));
      const features = boltFeatures({ candidates: block, floorM: 56_000 });
      const at = (zoom: number) => features.filter(f => f.properties.minZoom <= zoom).map(f => f.geometry.coordinates);
      const closest = (points: number[][]) => points.reduce((least, a, i) => points.slice(i + 1).reduce((m, b) => Math.min(m, groundKm(a, b)), least), Infinity);
      expect(closest(at(8)), `${lat}° z8`).toBeGreaterThan(0.75 * 56 * 0.98);
      expect(closest(at(12)), `${lat}° z12`).toBeGreaterThan(0.75 * 14 * 0.98);
      // Every 390 × 844 px portrait screen at zoom 10 inside the storm holds a bolt.
      const world = 512 * 2 ** 10, bolts10 = at(10).map(mercator), [x0, y1] = mercator([10.5, lat + 0.5]), [x1, y0] = mercator([16.5, lat + 6.75]);
      for (let x = x0!; x + 390 / world < x1!; x += 97 / world) for (let y = y0!; y + 844 / world < y1!; y += 211 / world) {
        expect(bolts10.some(([bx, by]) => bx! >= x && bx! <= x + 390 / world && by! >= y && by! <= y + 844 / world), `${lat}° screen`).toBe(true);
      }
    }
  });

  it('keeps a 3 km model to its 12 km floor at every zoom, never wallpaper', () => {
    // A 60 × 60 lattice of 3 km cells at 52°N, all storming alike.
    const step = 3 / 111.2, block: StormCandidate[] = Array.from({ length: 3600 }, (_, i) => ({ lon: 10 + (i % 60) * step / Math.cos(52 * Math.PI / 180), lat: 52 + Math.floor(i / 60) * step, rate: 1, id: i, level: PRECIP_STORM }));
    const points = boltFeatures({ candidates: block, floorM: 12_000 }).map(f => f.geometry.coordinates);
    const km = (a: number[], b: number[]) => Math.hypot((a[0]! - b[0]!) * Math.cos(52 * Math.PI / 180), a[1]! - b[1]!) * 111.2;
    const closest = points.reduce((least, a, i) => points.slice(i + 1).reduce((m, b) => Math.min(m, km(a, b)), least), Infinity);
    expect(closest).toBeGreaterThan(0.75 * 12 * 0.98);
    // 180 km square: no more bolts than 12 km cells of three quarters spacing allow.
    expect(points.length).toBeLessThanOrEqual(Math.ceil((180 / 9) ** 2));
  });
});

it('draws the Windgram\'s storm bolt with the map\'s outline', () => {
  expect(WINDGRAM_BOLT).toEqual(BOLT_POINTS);
});
