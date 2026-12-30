import { expect, it } from 'vitest';
import type { FieldMosaic, LiftMosaic } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { LAYERS, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import type { ReductionSpec } from '@av/contracts/sample-reduction';
import { encodeLift } from '@av/contracts/wind-data';
import { bits, dryLift, isEmptyIn, lowest, numbers, type LayerTiles, type LiftTiles } from './tiles.ts';

/** Two by two cells of 0.1°, from the first one at 47° N 11° E to the north and east. */
const GRID: Grid = {
  kind: 'regular-latlon',
  lon0: 11,
  lat0: 47,
  dx: 0.1,
  dy: 0.1,
  width: 2,
  height: 2,
  earthRadiusM: 6_371_229,
  wrapLongitude: false
};
const BOX = { stride: 1, originX: 0, originY: 0, width: 2, height: 2 };
/** The value and the status of each cell: south-west, south-east, north-west, north-east. */
type Cells = readonly (readonly [value: number, status: number])[];
const valid = (...values: readonly number[]): Cells => values.map(value => [value, STATUS_VALID]);
const FIELD: ReductionSpec = LAYERS.visibility;
/** The tiles of a layer, with the changes of a test to their box, to the grid and to the reduction. */
function layerOf(cells: Cells, box: Partial<FieldMosaic> = {}, more: Partial<LayerTiles> = {}): LayerTiles {
  const mosaic = {
    ...{ ...BOX, scale: 1, offset: 0, layer: 'any' },
    values: Uint16Array.from(cells, ([value]) => value),
    flags: Uint8Array.from(cells, ([, status]) => status),
    ...box
  } as unknown as FieldMosaic;
  return { mosaic, grid: GRID, reduction: FIELD, ...more };
}
function liftOf(cells: Cells): LiftTiles {
  const values = Uint16Array.from(cells, ([value]) => encodeLift(value));
  const flags = Uint8Array.from(cells, ([, status]) => status);
  const mosaic = { ...BOX, msl: values, mslFlags: flags, agl: values, aglFlags: flags } as unknown as LiftMosaic;
  return { mosaic, grid: GRID, top: LAYERS['usable-lift-msl'], depth: LAYERS['usable-lift-agl'] };
}

it('interpolates between four cells', () => {
  const read = numbers(layerOf(valid(0, 100, 0, 100)));
  expect([read(47, 11), read(47.05, 11.03), read(47.1, 11.1)]).toEqual([0, expect.closeTo(30), 100]);
  expect([read(47, 10.96), read(48, 11), read(NaN, 11)]).toEqual([null, null, null]);
});
it('has the value of the cell if one of the others has none, or if the values are steps', () => {
  const holed = numbers(layerOf([...valid(0, 100, 0), [0, STATUS_UNAVAILABLE]]));
  expect([holed(47.02, 11.08), holed(47.08, 11.08)]).toEqual([100, null]);
  const reduction = { ...FIELD, nearest: true };
  expect(numbers(layerOf(valid(1, 4, 1, 4), {}, { reduction }))(47.02, 11.06)).toBe(4);
});
it('has no lift where the greater part around has none', () => {
  const lift = dryLift(liftOf([...valid(2400, 2300, 1900), [1500, STATUS_NO_LIFT]]));
  /* the numbers of the server */
  expect(lift(47.05, 11.05)).toEqual({ top: expect.closeTo(2025), depth: expect.closeTo(1650), isNone: false });
  expect(lift(47.09, 11.09)).toEqual({ top: null, depth: null, isNone: true });
});
it('has no lower cloud and no better visibility than the cell', () => {
  const read = lowest(layerOf(valid(300, 20_000, 300, 20_000)));
  expect([read(47, 11.04), read(47, 11.09)]).toEqual([300, expect.closeTo(18_030)]);
});
it('finds cells across the edge of a grid around the world', () => {
  const world = { ...GRID, lon0: 0, dx: 90, width: 4, wrapLongitude: true } as const;
  /* the tiles begin with the last column and end with the first one */
  const read = numbers(layerOf(valid(270, 0, 270, 0), { originX: 3 }, { grid: world }));
  expect([read(47, 270), read(47, -90), read(47, 0), read(47, 90)]).toEqual([270, 270, 0, null]);
});
it('reads flags from the nearest cell with a value, the first one of two at the same distance', () => {
  const cells: Cells = [
    [0, STATUS_VALID | 8],
    [0, STATUS_VALID],
    [0, STATUS_UNAVAILABLE | 8],
    [0, STATUS_VALID]
  ];
  /* steps without a rounding error */
  const read = bits(layerOf(cells, {}, { grid: { ...GRID, dx: 0.5, dy: 0.5 } }), 8, 3);
  expect([read(47, 11), read(47, 11.5), read(47, 11.25), read(47.5, 11)]).toEqual([1, 0, 1, null]);
});
it('finds the cells of a wide view', () => {
  /* two by two cells of the model in each */
  const wide = numbers(layerOf(valid(0, 100, 0, 100), { stride: 2 }, { grid: { ...GRID, width: 4, height: 4 } }));
  expect([wide(47.05, 11.05), wide(47.05, 11.15), wide(47.05, 11.25)]).toEqual(
    [0, 50, 100].map(v => expect.closeTo(v))
  );
});
it('has no values without tiles, which is not the same as no lift', () => {
  expect([numbers(null), lowest(null), bits(null, 8, 3)].map(read => read(47, 11))).toEqual([null, null, null]);
  expect(dryLift(null)(47, 11)).toEqual({ top: null, depth: null, isNone: false });
});
it('uses the canonical column-0 donor at the GFS longitude-wrap tie for nearest layers, flags, lowest, and empty checks', () => {
  const gfs: Grid = {
    ...{ kind: 'regular-latlon', lon0: -180, lat0: 90, dx: 0.25, dy: -0.25, width: 1440, height: 721 },
    ...{ earthRadiusM: 6_371_229, wrapLongitude: true }
  };
  /* 2x1 mosaic spanning column 1439 (index 0) and column 0 (index 1) at row 320 (10° N) */
  const box = { stride: 1, originX: 1439, originY: 320, width: 2, height: 1 };
  const cells: Cells = [
    [100, STATUS_VALID],
    [400, STATUS_VALID | 8]
  ];
  const stepTiles = layerOf(cells, box, { grid: gfs, reduction: { ...FIELD, nearest: true } });
  const readNearest = numbers(stepTiles);
  const readBits = bits(stepTiles, 8, 3);
  const readLowest = lowest(layerOf(cells, box, { grid: gfs }));
  const emptyTiles = layerOf(
    [
      [0, STATUS_VALID],
      [0, STATUS_NO_LIFT]
    ],
    box,
    { grid: gfs }
  );
  const readEmpty = isEmptyIn(emptyTiles);

  /* At exact wrap tie (10° N, 179.875° E), column 0 beats column 1439; either side stays on its nearer column. */
  expect([readNearest(10, 179.874), readNearest(10, 179.875), readNearest(10, 179.876)]).toEqual([100, 400, 400]);
  expect([readBits(10, 179.874), readBits(10, 179.875), readBits(10, 179.876)]).toEqual([0, 1, 1]);
  expect([readEmpty(10, 179.874), readEmpty(10, 179.875), readEmpty(10, 179.876)]).toEqual([false, true, true]);
  /* Continuous `numbers` still blends 50/50 -> 250; `lowest` takes min(col 0 = 400, blended = 250) = 250 at the tie. */
  expect([readLowest(10, 179.874), readLowest(10, 179.875), readLowest(10, 179.876)]).toEqual([
    100,
    expect.closeTo(250, 6),
    expect.closeTo(251.2, 6)
  ]);
});
