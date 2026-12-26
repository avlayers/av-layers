/** Values of map tiles at a place. Several cells are combined like on the server (`sampleCells`), so both have the same numbers. */
import { fieldValue, type FieldMosaic, type LiftMosaic, type MosaicBox } from '@av/client';
import { locateSampleCell, snapGridCoordinate, type Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import { sampleCells, type Cell, type Sample } from '@av/contracts/sample-reduction';
import { decodeLift } from '@av/contracts/wind-data';
import { geometryOf } from '../cells.ts';

export { fieldValue };
export type Reader = (lat: number, lon: number) => number | null;
export const NOTHING: Reader = () => null;

/** A cell around a place: its index in the tiles, −1 outside of them, and its weight. */
interface Neighbour {
  readonly row: number;
  readonly column: number;
  readonly index: number;
  readonly weight: number;
}
/** Steps to the four cells around a place, in the order of the server. */
const CORNERS = [
  [0, 0],
  [1, 0],
  [0, 1],
  [1, 1]
] as const;
/** The cells around a place; null outside of the grid. */
function neighboursIn(box: MosaicBox, grid: Grid): (lat: number, lon: number) => Neighbour[] | null {
  const geometry = geometryOf(grid);
  const { stride, originX, originY, width, height } = box;
  const world = Math.ceil(grid.width / stride);
  /* a cell of a wide view covers `stride` cells of the model in each direction */
  const node = (v: number): number => snapGridCoordinate((v - (stride - 1) / 2) / stride);
  const indexOf = (row: number, column: number): number => {
    const beside = column - originX;
    const x = grid.wrapLongitude ? ((beside % world) + world) % world : beside;
    const y = row - originY;
    return x < 0 || y < 0 || x >= width || y >= height ? -1 : y * width + x;
  };
  return (lat, lon) => {
    const place = locateSampleCell(grid, lat, lon, geometry);
    if (!place) return null;
    const [x, y] = [node(place.column + place.fractionX), node(place.row + place.fractionY)];
    const [left, top] = [Math.floor(x), Math.floor(y)];
    const [across, down] = [x - left, y - top];
    const found: Neighbour[] = [];
    for (const [right, below] of CORNERS) {
      const weight = (right ? across : 1 - across) * (below ? down : 1 - down);
      const [row, column] = [top + below, left + right];
      if (weight) found.push({ row, column, index: indexOf(row, column), weight });
    }
    return found;
  };
}
/** A cell that is not in the tiles. */
const LOST: Cell = { value: NaN, flags: STATUS_UNAVAILABLE };
type Sampler = (lat: number, lon: number) => Sample | null;
function sampler(box: MosaicBox, grid: Grid, layer: LayerId, cellAt: (index: number) => Cell): Sampler {
  const around = neighboursIn(box, grid);
  return (lat, lon) => {
    const contributors = around(lat, lon);
    if (!contributors) return null;
    const cells = contributors.map(({ index }) => (index < 0 ? LOST : cellAt(index)));
    return sampleCells({ contributors }, cells, layer);
  };
}
/** The value of the nearest cell. At the same distance it is the first one, as on the server. */
function nearest(box: MosaicBox, grid: Grid, valueAt: (index: number) => number | null): Reader {
  const around = neighboursIn(box, grid);
  return (lat, lon) => {
    const cells = around(lat, lon);
    if (!cells) return null;
    const { index } = cells.reduce((best, one) => (one.weight > best.weight ? one : best));
    return index < 0 ? null : valueAt(index);
  };
}
const statusOf = (flags: number): number => flags & STATUS_MASK;

/** The values of a layer. */
export function numbers(mosaic: FieldMosaic, grid: Grid, layer: LayerId): Reader {
  const cellAt = (i: number): Cell => ({ value: fieldValue(mosaic, i) ?? NaN, flags: statusOf(mosaic.flags[i]!) });
  const sample = sampler(mosaic, grid, layer, cellAt);
  return (lat, lon) => sample(lat, lon)?.value ?? null;
}
/** The lower one of the value at the place and the one of its cell: for cloud heights, which follow the ground of the cell, and for fog. */
export function lowest(mosaic: FieldMosaic, grid: Grid, layer: LayerId): Reader {
  const own = nearest(mosaic, grid, i => fieldValue(mosaic, i));
  const around = numbers(mosaic, grid, layer);
  return (lat, lon) => {
    const [a, b] = [own(lat, lon), around(lat, lon)];
    return a === null || b === null ? null : Math.min(a, b);
  };
}
/** The meaning of the flag bits of a layer. */
export const bits = (mosaic: FieldMosaic, grid: Grid, mask: number, shift: number): Reader =>
  nearest(mosaic, grid, i => (statusOf(mosaic.flags[i]!) === STATUS_VALID ? (mosaic.flags[i]! & mask) >> shift : null));
/** Whether the cell is empty because there is nothing: no stars because of a hazard. */
export function isEmptyIn(mosaic: FieldMosaic, grid: Grid): (lat: number, lon: number) => boolean {
  const status = nearest(mosaic, grid, i => statusOf(mosaic.flags[i]!));
  return (lat, lon) => status(lat, lon) === STATUS_NO_LIFT;
}

/** Usable lift in clear air. */
export interface DryLift {
  /** Its top above the sea, and its depth above the ground of the model, m; null if they are not known. */
  readonly top: number | null;
  readonly depth: number | null;
  /** The model has no usable lift. */
  readonly isNone: boolean;
}
export function dryLift({ msl, mslFlags, agl, aglFlags, ...box }: LiftMosaic, grid: Grid) {
  const cells =
    (values: Uint16Array, flags: Uint8Array) =>
    (i: number): Cell => ({
      value: decodeLift(values[i]!),
      flags: statusOf(flags[i]!)
    });
  const top = sampler(box, grid, 'usable-lift-msl', cells(msl, mslFlags));
  const depth = sampler(box, grid, 'usable-lift-agl', cells(agl, aglFlags));
  return (lat: number, lon: number): DryLift => {
    const [over, up] = [top(lat, lon), depth(lat, lon)];
    return {
      top: over?.value ?? null,
      depth: up?.status === STATUS_VALID ? up.value : null,
      isNone: over?.status === STATUS_NO_LIFT
    };
  };
}
/** The same reader in other units. */
export const converted =
  (read: Reader, change: (value: number) => number): Reader =>
  (lat, lon) => {
    const value = read(lat, lon);
    return value === null ? null : change(value);
  };
