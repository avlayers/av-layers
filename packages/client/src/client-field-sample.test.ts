import { expect, it } from 'vitest';
import type { Grid } from '@av/contracts/geometry';
import { LAYERS, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { planSample, sampleCells } from '@av/contracts/sample-reduction';
import type { FieldMosaic } from './client-field-map.ts';
import { sampleFieldAt } from './client-field-sample.ts';
import type { PinnedBuild } from './client-types.ts';

/** A whole-world grid of 1° cells from (−180, −90) that wraps; a cell holds `col·7 + row·3` hundredths of a m/s. */
const world: Grid = { kind: 'regular-latlon', width: 360, height: 181, lon0: -180, lat0: -90, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: true };
const stored = (column: number, row: number) => (column % 360) * 7 + row * 3;
const build = (bounds: readonly number[] = [-180, -90, 180, 90]) => ({ manifest: { surfaces: [{ kind: 'native', grid: world }], descriptors: { bounds, layers: { 'wind-gust-10m': LAYERS['wind-gust-10m'] } } } }) as unknown as PinnedBuild;
/** Columns `originX` … and rows `originY` … of the field, with `flag` at native (column, row) where given. */
const mosaic = (originX: number, originY: number, width: number, height: number, flag: (column: number, row: number) => number = () => STATUS_VALID, stride = 1): FieldMosaic => {
  const values = new Uint16Array(width * height), flags = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    values[y * width + x] = stored(originX + x, originY + y); flags[y * width + x] = flag((originX + x) % 360, originY + y);
  }
  return { buildId: 'b', frame: 'f', layer: 'wind-gust-10m', stride, originX, originY, width, height, scale: 100, offset: 0, values, flags, bytes: 0, release() {} };
};
/** What `/samples` reads from a pack holding every cell valid. */
const samples = (lat: number, lon: number) => {
  const plan = planSample(world, lat, lon)!;
  return sampleCells(plan, plan.contributors.map(({ column, row }) => ({ value: stored(column, row) / 100, flags: STATUS_VALID })), 'wind-gust-10m').value;
};

it('reads what /samples reads from all-valid native cells', () => {
  const alps = mosaic(180, 130, 16, 16);
  expect(sampleFieldAt(alps, build(), 46.3, 7.6)).toBe(samples(46.3, 7.6));
  // Cells (187, 136) to (188, 137): 7·187.6 + 3·136.3 hundredths.
  expect(sampleFieldAt(alps, build(), 46.3, 7.6)).toBeCloseTo((7 * 187.6 + 3 * 136.3) / 100, 9);
});

it('reads none where a cell is a halo, unavailable or unloaded, at a coarser level, or outside the bounds', () => {
  // A halo cell: valid in the sample pack, outside the map's output cells.
  expect(sampleFieldAt(mosaic(180, 130, 16, 16, (column, row) => column === 188 && row === 137 ? STATUS_OUTSIDE : STATUS_VALID), build(), 46.3, 7.6)).toBeNull();
  expect(sampleFieldAt(mosaic(180, 130, 16, 16, (column, row) => column === 187 && row === 136 ? STATUS_UNAVAILABLE : STATUS_VALID), build(), 46.3, 7.6)).toBeNull();
  // Column 188 lies past the box.
  expect(sampleFieldAt(mosaic(172, 130, 16, 16), build(), 46.3, 7.6)).toBeNull();
  expect(sampleFieldAt(mosaic(180, 130, 16, 16, undefined, 2), build(), 46.3, 7.6)).toBeNull();
  // All four cells valid, the point past the build's bounds.
  expect(sampleFieldAt(mosaic(180, 130, 16, 16), build([-10, 30, 7.5, 60]), 46.3, 7.6)).toBeNull();
  expect(sampleFieldAt(mosaic(180, 130, 16, 16), build([-10, 30, 7.7, 60]), 46.3, 7.6)).toBe(samples(46.3, 7.6));
});

it('wraps across the antimeridian as the box does', () => {
  // Fiji: columns 359 and 0 sit side by side in a box from column 356.
  const fiji = mosaic(356, 60, 8, 16);
  expect(sampleFieldAt(fiji, build(), -17.5, 179.5)).toBe(samples(-17.5, 179.5));
  expect(sampleFieldAt(fiji, build(), -17.5, -179.5)).toBe(samples(-17.5, -179.5));
});

it('unpacks low-byte mean percent when sampling cover-encoded cloud mosaics', () => {
  const cloudBuild = ({ manifest: { surfaces: [{ kind: 'native', grid: world }], descriptors: { bounds: [-180, -90, 180, 90], layers: { 'cloud-cover-total': LAYERS['cloud-cover-total'] } } } }) as unknown as PinnedBuild;
  const coverBox: FieldMosaic = {
    ...mosaic(180, 130, 4, 4),
    layer: 'cloud-cover-total', scale: 1, offset: 0,
    values: new Uint16Array(16).fill(65 | (100 << 8)),
    flags: new Uint8Array(16).fill(STATUS_VALID | (63 << 2))
  };
  expect(sampleFieldAt(coverBox, cloudBuild, 41.5, 1.5)).toBeCloseTo(65, 6);
});
