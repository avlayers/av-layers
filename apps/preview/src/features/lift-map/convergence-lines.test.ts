import { expect, it } from 'vitest';
import type { FieldMosaic } from '@av/client';
import { prepareGridGeometry, type Grid } from '@av/contracts/geometry';
import { STATUS_NO_LIFT } from '@av/contracts/layers';
import { convergenceLines } from './convergence-lines';

// 0.01° cells (about 1.1 km): the finest scale class, 2.5 / 1.46 m/s per ramp unit.
const grid: Grid = { kind: 'regular-latlon', earthRadiusM: 6371229, width: 7, height: 7, lon0: 10, lat0: 45.06, dx: 0.01, dy: -0.01, wrapLongitude: false };
const scale = 2.5 / 1.46;

function mosaic(value: (x: number, y: number) => number): FieldMosaic {
  return {
    buildId: 'b', frame: 'f', layer: 'bl-convergence', stride: 1, originX: 0, originY: 0, width: 7, height: 7, scale: 1000, offset: 32768,
    values: Uint16Array.from({ length: 49 }, (_, i) => Math.round(value(i % 7, Math.floor(i / 7)) * 1000 + 32768)), flags: new Uint8Array(49), bytes: 147, release() {}
  };
}

it('traces both ascent levels around a north-south line in lon/lat', () => {
  // 1.8 m/s on column 3, falling off by 0.6 m/s a column.
  const lines = convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - 3)), 'bl-convergence', grid);
  const strong = lines.features.filter(line => line.properties.strong), weak = lines.features.filter(line => !line.properties.strong);
  expect(strong.length).toBeGreaterThan(0);
  expect(weak.length).toBeGreaterThan(0);
  for (const line of lines.features) for (const [lon, lat] of line.geometry.coordinates) {
    expect(lon).toBeGreaterThan(10); expect(lon).toBeLessThan(10.06);
    expect(lat).toBeGreaterThanOrEqual(45 - 1e-9); expect(lat).toBeLessThanOrEqual(45.06 + 1e-9);
  }
  // The strong level, 0.87 × scale m/s, sits 0.6 m/s steps from the 1.8 m/s crest.
  const offset = (1.8 - 0.87 * scale) / 0.6 * 0.01;
  expect(Math.min(...strong.flatMap(line => line.geometry.coordinates.map(([lon]) => Math.abs(lon - 10.03 + offset))))).toBeLessThan(1e-3);
});

it('draws nothing through cells it did not evaluate', () => {
  const field = mosaic(x => 1.8 - 0.6 * Math.abs(x - 3));
  field.flags.fill(STATUS_NO_LIFT);
  expect(convergenceLines(field, 'bl-convergence', grid).features).toHaveLength(0);
});

it('keeps a line along or across the antimeridian continuous', () => {
  const wrapped: Grid = { ...grid, lon0: 179.97 };
  // North-south lines beside it, east-west lines crossing it, and closed rings around a peak on it.
  for (const value of [(x: number) => 1.8 - 0.6 * Math.abs(x - 3), (_: number, y: number) => 1.8 - 0.6 * Math.abs(y - 3),
    (x: number, y: number) => 1.8 - 0.4 * Math.hypot(x - 3, y - 3)]) {
    const lines = convergenceLines(mosaic(value), 'bl-convergence', wrapped).features;
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const lons = line.geometry.coordinates.map(([lon]) => lon);
      expect(Math.max(...lons) - Math.min(...lons)).toBeLessThan(0.07);
    }
  }
});

it('splits a line where its points fall off the grid geometry', () => {
  const geometry = prepareGridGeometry(grid), lines = convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - 3)), 'bl-convergence', grid, {
    ...geometry, gridToGeographic: (x, y) => y > 2.5 && y < 3.5 ? null : geometry.gridToGeographic(x, y)
  });
  expect(lines.features.length).toBeGreaterThan(0);
  for (const line of lines.features) for (const point of line.geometry.coordinates) expect(point.every(Number.isFinite)).toBe(true);
});

it('draws no lines on grids too coarse to resolve them', () => {
  const coarse: Grid = { ...grid, dx: 0.25, dy: -0.25 };
  expect(convergenceLines(mosaic(x => 1.8 - 0.6 * Math.abs(x - 3)), 'bl-convergence', coarse).features).toHaveLength(0);
});

it('traces a large mosaic at half resolution in the same place', () => {
  // 600 × 600 texels of a north-south ridge on column 300; the scale class is the same as the small fixture's.
  const size = 600, wide: Grid = { ...grid, width: size, height: size };
  const field: FieldMosaic = { ...mosaic(() => 0), width: size, height: size,
    values: Uint16Array.from({ length: size * size }, (_, i) => Math.round(Math.max(-0.6, 1.8 - 0.06 * Math.abs((i % size) - 300)) * 1000 + 32768)),
    flags: new Uint8Array(size * size) };
  const lines = convergenceLines(field, 'bl-convergence', wide).features, strong = lines.filter(line => line.properties.strong);
  expect(strong.length).toBeGreaterThan(0);
  const offset = (1.8 - 0.87 * scale) / 0.06 * 0.01;
  for (const line of strong) for (const [lon] of line.geometry.coordinates) expect(Math.min(Math.abs(lon - 13 + offset), Math.abs(lon - 13 - offset))).toBeLessThan(0.012);
});
