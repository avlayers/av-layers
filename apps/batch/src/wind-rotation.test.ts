import { expect, it } from 'vitest';
import { prepareGridGeometry, type RotatedLatLonGrid } from '@av/contracts';
import { rotateToEarth, windRotations } from './wind-rotation.js';

// HRDPS: winds at its western corners lean far off true north.
const grid: RotatedLatLonGrid = { kind: 'rotated-latlon', width: 2540, height: 1290, earthRadiusM: 6371229, lon0: -14.82122, lat0: -12.302501,
  dx: 0.0225, dy: 0.0225, southPoleLatDeg: -36.08852, southPoleLonDeg: -114.694858, wrapLongitude: false };
const geometry = prepareGridGeometry(grid);

it('turns grid winds to east/north with the geometry rotation at each active cell', () => {
  const active = Uint32Array.of(0, 1289 * 2540), rotations = windRotations(geometry, grid.width, active, cell => new Error(`cell ${cell}`));
  for (const [i, cell] of [...active].entries()) {
    const x = cell % grid.width, point = geometry.gridToGeographic(x, (cell - x) / grid.width)!, metrics = geometry.rotationAndMetrics(point.lat, point.lon)!;
    expect([rotations.cos[i], rotations.sin[i]]).toEqual([metrics.cos, metrics.sin]);
  }
  expect(Math.abs(rotations.sin[0]!)).toBeGreaterThan(0.2);
  // A pure grid-east wind comes out as (cos, -sin): east and north each pin their sign and which table they use.
  for (const [gridU, gridV] of [[1, 0], [3, 4]] as const) {
    const u = { values: Float32Array.of(gridU, gridU), missing: new Uint8Array(2) }, v = { values: Float32Array.of(gridV, gridV), missing: new Uint8Array(2) };
    rotateToEarth(u, v, rotations);
    for (let i = 0; i < 2; i++) {
      const cos = rotations.cos[i]!, sin = rotations.sin[i]!;
      expect(u.values[i]).toBeCloseTo(cos * gridU + sin * gridV, 6);
      expect(v.values[i]).toBeCloseTo(-sin * gridU + cos * gridV, 6);
    }
  }
  expect(() => windRotations({ ...geometry, rotationAndMetrics: () => null }, grid.width, Uint32Array.of(1), cell => new Error(`cell ${cell}`))).toThrow('cell 1');
});

it('pairs a missing or non-finite component and leaves earth-relative winds as they are', () => {
  const u = { values: Float32Array.of(1, 2, NaN, 4), missing: Uint8Array.of(0, 1, 0, 0) };
  const v = { values: Float32Array.of(5, 6, 7, Infinity), missing: new Uint8Array(4) };
  rotateToEarth(u, v);
  expect([...u.values]).toEqual([1, NaN, NaN, NaN]); expect([...v.values]).toEqual([5, NaN, NaN, NaN]);
  expect([...u.missing]).toEqual([0, 1, 1, 1]); expect([...v.missing]).toEqual([0, 1, 1, 1]);
});
