import { expect, it, vi } from 'vitest';
import type { Grid } from '@av/contracts/geometry';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { SOUTHERN_LAMBERT } from '~tests/lambert-fixtures';
import { liftGeometry, LiftMapLayer } from './lift-map-layer';

const latlon: Grid = { kind: 'regular-latlon', width: 512, height: 256, lon0: -180, lat0: 90, dx: 360 / 512, dy: -180 / 256, earthRadiusM: 6371000, wrapLongitude: true };

it('places a lattice every four texels at the fine positions of a level box', () => {
  const geometry = liftGeometry({ stride: 1, originX: 64, originY: 0, width: 10, height: 6 }, latlon);
  // Columns at u = −0.5, 3.5, 7.5, 9.5; rows at v = −0.5, 3.5, 5.5.
  expect(geometry.positions.length / 2).toBe(4 * 3);
  expect(geometry.indices.length).toBe(3 * 2 * 6);
  expect([...geometry.texCoords.subarray(0, 8)]).toEqual([0, 0, 4, 0, 8, 0, 10, 0]);
  expect(geometry.positions[0]).toBeCloseTo(-180 + 63.5 * 360 / 512);
  expect(geometry.positions[1]).toBeCloseTo(85.0511);
  expect(geometry.positions[6]).toBeCloseTo(-180 + 73.5 * 360 / 512);
  // A stride-4 node X covers fine cells 4X … 4X + 3; its left edge is fine 4X − 0.5.
  const coarse = liftGeometry({ stride: 4, originX: 2, originY: 8, width: 4, height: 4 }, latlon);
  expect(coarse.positions[0]).toBeCloseTo(-180 + 7.5 * 360 / 512);
  expect(coarse.positions[1]).toBeCloseTo(90 - 31.5 * 180 / 256);
  expect(coarse.key).toBe('4:2:8:4:4');
});

it('keeps longitude continuous across the antimeridian for a wrapped box', () => {
  const geometry = liftGeometry({ stride: 1, originX: 448, originY: 100, width: 128, height: 4 }, latlon);
  const lons = Array.from({ length: geometry.positions.length / 2 }, (_, i) => geometry.positions[i * 2]!).slice(0, 33);
  for (let i = 1; i < lons.length; i++) expect(lons[i]! - lons[i - 1]!).toBeGreaterThan(0);
  expect(lons.at(-1)).toBeGreaterThan(180);
});

it('projects Lambert lattices through the grid and drops unprojectable cells', () => {
  const lambert: Grid = { kind: 'lambert-conformal', width: 1799, height: 1059, earthRadiusM: 6371229, centralMeridianDeg: -97.5, latitudeOfOriginDeg: 38.5,
    standardParallel1Deg: 38.5, standardParallel2Deg: 38.5, x0M: -2697520.1425219304, y0M: -1587306.1525566643, dxM: 3000, dyM: 3000, wrapLongitude: false };
  const geometry = liftGeometry({ stride: 2, originX: 100, originY: 50, width: 8, height: 8 }, lambert);
  const expected = prepareGridGeometry(lambert).gridToGeographic(199.5, 99.5)!;
  expect(geometry.positions[0]).toBeCloseTo(expected.lon, 4);
  expect(geometry.positions[1]).toBeCloseTo(expected.lat, 4);
  expect(geometry.indices.length).toBe(2 * 2 * 6);
});

it('keeps projected longitudes continuous where the grid crosses the antimeridian', () => {
  const geometry = liftGeometry({ stride: 4, originX: 0, originY: 0, width: 100, height: 130 }, SOUTHERN_LAMBERT);
  let widest = 0;
  for (let i = 0; i < geometry.indices.length; i += 3) {
    const lons = [0, 1, 2].map(k => geometry.positions[geometry.indices[i + k]! * 2]!);
    widest = Math.max(widest, Math.max(...lons) - Math.min(...lons));
  }
  expect(widest).toBeLessThan(5);
  expect(Math.max(...Array.from({ length: geometry.positions.length / 2 }, (_, i) => geometry.positions[i * 2]!))).toBeGreaterThan(180);
});

it('reports a failed shader once per upload serial, including a retried draw after cancelling terrain', () => {
  const onFailed = vi.fn(), uploaded = { serial: 1 };
  const model = { draw: () => false, pipeline: { isErrored: true }, setBindings() {}, shaderInputs: { setProps() {} } };
  const canvas = { getDrawingBufferSize: () => [100, 100], getCSSSize: () => [100, 100] };
  const layer = {
    state: { model, uploaded, uniforms: { noLift: [] }, values: {}, flags: {}, ramp: {}, cloudTiers: {}, cloudBases: {} },
    props: { onFailed, picture: { noLift: [0, 0, 0, 0] } },
    context: { device: { getDefaultCanvasContext: () => canvas } }
  };
  const draw = () => LiftMapLayer.prototype.draw.call(layer);
  draw(); draw();
  expect(onFailed).toHaveBeenCalledOnce();
  uploaded.serial++;
  draw(); draw();
  expect(onFailed).toHaveBeenCalledTimes(2);
});
