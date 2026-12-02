import { expect, it } from 'vitest';
import type { FieldMosaic } from '@av/client';
import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { STATUS_NO_LIFT } from '@av/contracts/layers';
import { convergenceLines } from './convergence-lines';

// 15 × 15 cells of 0.01° (about 1.1 km, 16.7 km north to south): the fine scale class, 1 m/s per ramp unit.
const size = 15, mid = 7;
const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: size, height: size, lon0: 10, lat0: 45.14, dx: 0.01, dy: -0.01, wrapLongitude: false };
const scale = 1;

function mosaic(value: (x: number, y: number) => number): FieldMosaic {
  return {
    buildId: 'b', frame: 'f', layer: 'bl-convergence', stride: 1, originX: 0, originY: 0, width: size, height: size, scale: 1000, offset: 32768,
    values: Uint16Array.from({ length: size * size }, (_, i) => Math.round(value(i % size, Math.floor(i / size)) * 1000 + 32768)), flags: new Uint8Array(size * size), bytes: 3 * size * size, release() {}
  };
}

it('traces both ascent levels around a north-south line in lon/lat', () => {
  // 1.8 m/s on the middle column, falling off by 0.6 m/s a column.
  const lines = convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - mid)), 'bl-convergence', grid);
  const strong = lines.features.filter(line => line.properties.strong), weak = lines.features.filter(line => !line.properties.strong);
  expect(strong.length).toBeGreaterThan(0);
  expect(weak.length).toBeGreaterThan(0);
  for (const line of lines.features) for (const [lon, lat] of line.geometry.coordinates) {
    expect(lon).toBeGreaterThan(10); expect(lon).toBeLessThan(10.14);
    expect(lat).toBeGreaterThanOrEqual(45 - 1e-9); expect(lat).toBeLessThanOrEqual(45.14 + 1e-9);
  }
  // The strong level, 0.87 × scale m/s, sits 0.6 m/s steps from the 1.8 m/s crest.
  const offset = (1.8 - 0.87 * scale) / 0.6 * 0.01;
  expect(Math.min(...strong.flatMap(line => line.geometry.coordinates.map(([lon]) => Math.abs(lon - 10.07 + offset))))).toBeLessThan(1e-3);
});

it('draws nothing through cells it did not evaluate', () => {
  const field = mosaic(x => 1.8 - 0.6 * Math.abs(x - mid));
  field.flags.fill(STATUS_NO_LIFT);
  expect(convergenceLines(field, 'bl-convergence', grid).features).toHaveLength(0);
});

it('keeps a line along or across the antimeridian continuous', () => {
  const wrapped: Grid = { ...grid, lon0: 179.97 };
  // North-south lines beside it, east-west lines crossing it, and closed rings around it.
  for (const value of [(x: number) => 1.8 - 0.6 * Math.abs(x - mid), (_: number, y: number) => 1.8 - 0.6 * Math.abs(y - mid),
    (x: number, y: number) => 1.8 - 0.9 * Math.abs(Math.hypot(x - mid, y - mid) - 5)]) {
    const lines = convergenceLines(mosaic(value), 'bl-convergence', wrapped).features;
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const lons = line.geometry.coordinates.map(([lon]) => lon);
      expect(Math.max(...lons) - Math.min(...lons)).toBeLessThan(0.15);
    }
  }
});

it('splits a line where its points fall off the grid geometry', () => {
  const geometry = prepareGridGeometry(grid), lines = convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - mid)), 'bl-convergence', grid, {
    ...geometry, gridToGeographic: (x, y) => y > 1.5 && y < 2.5 ? null : geometry.gridToGeographic(x, y)
  });
  expect(lines.features.length).toBeGreaterThan(0);
  for (const line of lines.features) for (const point of line.geometry.coordinates) expect(point.every(Number.isFinite)).toBe(true);
});

it('draws a contour only where it spans 6 km', () => {
  // A round peak 4.5 km across and a line 4 km long draw nothing; the same line 8 km long draws.
  expect(convergenceLines(mosaic((x, y) => 1.8 - 0.65 * Math.hypot(x - mid, y - mid)), 'bl-convergence', grid).features).toHaveLength(0);
  expect(convergenceLines(mosaic((x, y) => Math.abs(y - mid) <= 1 ? 1.8 - 0.9 * Math.abs(x - mid) : 0), 'bl-convergence', grid).features).toHaveLength(0);
  expect(convergenceLines(mosaic((x, y) => Math.abs(y - mid) <= 3 ? 1.8 - 0.9 * Math.abs(x - mid) : 0), 'bl-convergence', grid).features.length).toBeGreaterThan(0);
  // A bent line and a closed ring of lift are lines too.
  expect(convergenceLines(mosaic((x, y) => 1.8 - 0.6 * Math.min(y <= mid ? Math.abs(x - 3) : 9, x >= 3 ? Math.abs(y - mid) : 9)), 'bl-convergence', grid).features.length).toBeGreaterThan(0);
  expect(convergenceLines(mosaic((x, y) => 1.8 - 0.9 * Math.abs(Math.hypot(x - mid, y - mid) - 5)), 'bl-convergence', grid).features.length).toBeGreaterThan(0);
});

it('draws the same contour or less when the edge of the view cuts it', () => {
  // The round peak that draws nothing whole draws nothing with its centre on the edge either.
  for (const centre of [0, 1, 2]) expect(convergenceLines(mosaic((x, y) => 1.8 - 0.65 * Math.hypot(x - centre, y - mid)), 'bl-convergence', grid).features).toHaveLength(0);
});

it('keeps the pieces of a line that cells it did not evaluate break up', () => {
  const field = mosaic(x => 1.8 - 0.6 * Math.abs(x - mid));
  for (let x = 0; x < size; x++) field.flags[7 * size + x] = STATUS_NO_LIFT;
  expect(convergenceLines(field, 'bl-convergence', grid).features.length).toBeGreaterThan(1);
});

it('asks for three texels where they span more than 6 km', () => {
  // 0.035° cells (3.9 km): a peak whose contour spans about 11 km, under three cells.
  const coarser: Grid = { ...grid, dx: 0.035, dy: -0.035, lat0: 45.49 };
  expect(convergenceLines(mosaic((x, y) => 1.8 - 1.14 * Math.hypot(x - mid, y - mid)), 'bl-convergence', coarser).features).toHaveLength(0);
  expect(convergenceLines(mosaic((x, y) => 1.8 - 0.6 * Math.hypot(x - mid, y - mid)), 'bl-convergence', coarser).features.length).toBeGreaterThan(0);
  // Texels of 3 × 3 cells (3.3 km) on the fine grid: a peak spanning about 8 km, under three texels.
  const wide: Grid = { ...grid, width: 3 * size, height: 3 * size, lat0: 45.44 };
  expect(convergenceLines({ ...mosaic((x, y) => 1.8 - 1.31 * Math.hypot(x - mid, y - mid)), stride: 3 }, 'bl-convergence', wide).features).toHaveLength(0);
  expect(convergenceLines({ ...mosaic((x, y) => 1.8 - 0.6 * Math.hypot(x - mid, y - mid)), stride: 3 }, 'bl-convergence', wide).features.length).toBeGreaterThan(0);
});

it('draws no lines on grids too coarse to resolve them', () => {
  const coarse: Grid = { ...grid, dx: 0.25, dy: -0.25 };
  expect(convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - mid)), 'bl-convergence', coarse).features).toHaveLength(0);
});

it('traces a large mosaic at half resolution in the same place', () => {
  // 600 × 600 texels of a north-south ridge on column 300; the scale class is the same as the small fixture's.
  const wideSize = 600, wide: Grid = { ...grid, width: wideSize, height: wideSize };
  const field: FieldMosaic = { ...mosaic(() => 0), width: wideSize, height: wideSize,
    values: Uint16Array.from({ length: wideSize * wideSize }, (_, i) => Math.round(Math.max(-0.6, 1.8 - 0.06 * Math.abs((i % wideSize) - 300)) * 1000 + 32768)),
    flags: new Uint8Array(wideSize * wideSize) };
  const lines = convergenceLines(field, 'bl-convergence', wide).features, strong = lines.filter(line => line.properties.strong);
  expect(strong.length).toBeGreaterThan(0);
  const offset = (1.8 - 0.87 * scale) / 0.06 * 0.01;
  for (const line of strong) for (const [lon] of line.geometry.coordinates) expect(Math.min(Math.abs(lon - 13 + offset), Math.abs(lon - 13 - offset))).toBeLessThan(0.012);
});

it('traces a large mosaic from the mean of each 2×2 block', () => {
  // One texel in four at 1.5 m/s inside a band: the block mean, 0.375 m/s, is under the first level.
  const wideSize = 600, wide: Grid = { ...grid, width: wideSize, height: wideSize };
  const field: FieldMosaic = { ...mosaic(() => 0), width: wideSize, height: wideSize,
    values: Uint16Array.from({ length: wideSize * wideSize }, (_, i) => { const x = i % wideSize, y = Math.floor(i / wideSize); return (y > 100 && y < 500 && x % 2 === 0 && y % 2 === 0 ? 1500 : 0) + 32768; }),
    flags: new Uint8Array(wideSize * wideSize) };
  expect(convergenceLines(field, 'bl-convergence', wide).features).toHaveLength(0);
});
