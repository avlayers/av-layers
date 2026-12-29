import { expect, it } from 'vitest';
import { nearerContributor, type Grid } from '@av/contracts/geometry';
import { planSample } from '@av/contracts/sample-reduction';
import { cellAt, keyOf } from './cells.ts';

/** Columns every 90°, and rows every half degree to the south. */
const GRID: Grid = {
  ...{ kind: 'regular-latlon', lon0: 0, lat0: 48, dx: 90, dy: -0.5, width: 4, height: 3 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: true }
};
/** Real GFS 0.25° global grid. */
const GFS: Grid = {
  ...{ kind: 'regular-latlon', lon0: -180, lat0: 90, dx: 0.25, dy: -0.25, width: 1440, height: 721 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: true }
};
/** Regional non-wrapping grid covering 10..11° E, 47..48° N. */
const REGIONAL: Grid = {
  ...{ kind: 'regular-latlon', lon0: 10, lat0: 48, dx: 0.5, dy: -0.5, width: 3, height: 3 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
};

const at = (grid: Grid, lat: number, lon: number) => {
  const cell = cellAt(grid, { lat, lon });
  return cell && keyOf(cell);
};
const contractAt = (grid: Grid, lat: number, lon: number) => {
  const plan = planSample(grid, lat, lon);
  if (!plan) return null;
  const best = plan.contributors.reduce((a, b) =>
    nearerContributor(b.weight, b.row, b.column, a.weight, a.row, a.column) ? b : a
  );
  return keyOf({ column: best.column, row: best.row });
};

it('matches the canonical contract tie-break at the GFS longitude wrap and on either side', () => {
  const cases: readonly (readonly [lat: number, lon: number, expected: string])[] = [
    [10, 179.875, '0,320'], // exact wrap tie between column 1439 and column 0
    [10, -180.125, '0,320'], // unwrapped equivalent of 179.875° E
    [10, 179.874, '1439,320'], // west of wrap tie -> column 1439
    [10, 179.876, '0,320'], // east of wrap tie -> column 0
    [9.875, 179.75, '1439,320'], // row tie between rows 320 and 321
    [9.875, 179.875, '0,320'], // four-way tie across wrap -> lowest row, lowest normalized column
    [9.874, 179.874, '1439,321'], // south-west of four-way wrap tie
    [9.874, 179.876, '0,321'] // south-east of four-way wrap tie
  ];
  for (const [lat, lon, expected] of cases) {
    expect(at(GFS, lat, lon), `GFS (${lat}, ${lon})`).toBe(expected);
    expect(contractAt(GFS, lat, lon), `contract GFS (${lat}, ${lon})`).toBe(expected);
  }
});

it('resolves column, row, four-way, and 315° wrap ties on the four-column grid', () => {
  const cases: readonly (readonly [lat: number, lon: number, expected: string])[] = [
    [47.8, 0, '0,0'],
    [47.7, 0, '0,1'],
    [47.75, 0, '0,0'], // row tie
    [47.25, 0, '0,1'], // second row tie
    [48, 45, '0,0'], // interior column tie
    [48, 300, '3,0'],
    [48, 314.9, '3,0'], // west of 315° tie
    [48, 315, '0,0'], // exact 315° wrap tie -> column 0 < column 3
    [48, -45, '0,0'], // negative equivalent of 315° tie
    [48, 315.1, '0,0'], // east of 315° tie
    [48, 330, '0,0'],
    [48, -10, '0,0'],
    [47.75, 45, '0,0'], // interior four-way tie
    [47.25, 135, '1,1'], // interior four-way tie
    [47.75, 315, '0,0'], // wrapped four-way tie
    [47.25, 315, '0,1'], // wrapped four-way tie on lower row pair
    [47.74, 314.9, '3,1'], // south-west of wrapped four-way tie
    [47.74, 315.1, '0,1'] // south-east of wrapped four-way tie
  ];
  for (const [lat, lon, expected] of cases) {
    expect(at(GRID, lat, lon), `GRID (${lat}, ${lon})`).toBe(expected);
    expect(contractAt(GRID, lat, lon), `contract GRID (${lat}, ${lon})`).toBe(expected);
  }
});

it('preserves regional grid edges, ties, and outside-coverage nulls', () => {
  const inside: readonly (readonly [lat: number, lon: number, expected: string])[] = [
    [48, 10, '0,0'],
    [48, 11, '2,0'],
    [47, 10, '0,2'],
    [47, 11, '2,2'],
    [48, 10.75, '1,0'], // column tie before eastern edge
    [48, 10.74, '1,0'],
    [48, 10.76, '2,0'],
    [47.25, 10, '0,1'], // row tie before southern edge
    [47.26, 10, '0,1'],
    [47.24, 10, '0,2'],
    [47.25, 10.75, '1,1'] // four-way tie
  ];
  for (const [lat, lon, expected] of inside) {
    expect(at(REGIONAL, lat, lon), `REGIONAL (${lat}, ${lon})`).toBe(expected);
    expect(contractAt(REGIONAL, lat, lon), `contract REGIONAL (${lat}, ${lon})`).toBe(expected);
  }
  const outside: readonly (readonly [Grid, number, number])[] = [
    [GRID, 49, 0],
    [GRID, 46.9, 315],
    [GFS, 91, 179.875],
    [GFS, -91, 179.875],
    [GFS, Number.NaN, 179.875],
    [REGIONAL, 48.01, 10.5],
    [REGIONAL, 46.99, 10.5],
    [REGIONAL, 47.5, 9.99],
    [REGIONAL, 47.5, 11.01]
  ];
  for (const [grid, lat, lon] of outside) {
    expect(at(grid, lat, lon)).toBeNull();
    expect(contractAt(grid, lat, lon)).toBeNull();
  }
});
