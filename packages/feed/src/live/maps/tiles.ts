/** Values of map tiles at a place. Several cells are combined like on the server (`sampleCells`), so both have the same numbers. */
import { fieldValue, type FieldMosaic, type LiftMosaic, type MosaicBox } from '@av/client';
import { locateSampleCell, nearerContributor, snapGridCoordinate, type Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import {
  sampleCellsWithSpec,
  type Cell,
  type ReductionSpec,
  type Sample,
  type SamplePlan
} from '@av/contracts/sample-reduction';
import { decodeLift } from '@av/contracts/wind-data';
import { perObject } from '@av/air/cache';
import { geometryOf } from '../cells.ts';

export { fieldValue };

/** The tiles of a layer over a view, their grid, and how the run combines cells of the layer. */
export interface LayerTiles {
  readonly mosaic: FieldMosaic;
  readonly grid: Grid;
  readonly reduction: ReductionSpec;
}
/** The tiles of the usable lift: its top above the sea, and its depth above the ground. */
export interface LiftTiles {
  readonly mosaic: LiftMosaic;
  readonly grid: Grid;
  readonly top: ReductionSpec;
  readonly depth: ReductionSpec;
}
export type Reader = (lat: number, lon: number) => number | null;
/** For tiles that are missing. */
const NOTHING: Reader = () => null;

/** A cell around a place, in the grid or in a coarser level of it, and its weight. */
type Corner = SamplePlan['contributors'][number];
/** Steps to the four cells around a place, in the order of the server. */
const STEPS = [
  [0, 0],
  [0, 1],
  [1, 0],
  [1, 1]
] as const;
type CornersAt = (lat: number, lon: number) => readonly Corner[] | null;
/** The cells around a place; null outside of the grid. A cell of a coarser level covers `stride` cells in each direction. */
function cornersIn(grid: Grid, stride: number): CornersAt {
  const geometry = geometryOf(grid);
  const world = Math.ceil(grid.width / stride);
  const node = (v: number): number => snapGridCoordinate((v - (stride - 1) / 2) / stride);
  const find: CornersAt = (lat, lon) => {
    const place = locateSampleCell(grid, lat, lon, geometry);
    if (!place) return null;
    const [x, y] = [node(place.column + place.fractionX), node(place.row + place.fractionY)];
    const [left, top] = [Math.floor(x), Math.floor(y)];
    const [across, down] = [x - left, y - top];
    const corners: Corner[] = [];
    for (const [below, right] of STEPS) {
      const weight = (right ? across : 1 - across) * (below ? down : 1 - down);
      const row = top + below;
      const column = grid.wrapLongitude ? (((left + right) % world) + world) % world : left + right;
      if (weight) corners.push({ row, column, index: row * world + column, weight });
    }
    return corners;
  };
  /* several layers are read at the same place, one after another */
  let last: { readonly lat: number; readonly lon: number; readonly corners: readonly Corner[] | null } | null = null;
  return (lat, lon) => {
    if (last?.lat !== lat || last.lon !== lon) last = { lat, lon, corners: find(lat, lon) };
    return last.corners;
  };
}
const known = perObject((_: Grid) => new Map<number, CornersAt>());
function cornersOf(grid: Grid, stride: number): CornersAt {
  const byStride = known(grid);
  const at = byStride.get(stride) ?? cornersIn(grid, stride);
  byStride.set(stride, at);
  return at;
}
/** The index of a cell in the tiles, −1 outside of them. */
function indexIn({ stride, originX, originY, width, height }: MosaicBox, grid: Grid): (cell: Corner) => number {
  const world = Math.ceil(grid.width / stride);
  return ({ row, column }) => {
    const beside = column - originX;
    const x = grid.wrapLongitude ? ((beside % world) + world) % world : beside;
    const y = row - originY;
    return x < 0 || y < 0 || x >= width || y >= height ? -1 : y * width + x;
  };
}
/** A cell that is not in the tiles. */
const LOST: Cell = { value: NaN, flags: STATUS_UNAVAILABLE };
type Sampler = (lat: number, lon: number) => Sample | null;
function sampler(box: MosaicBox, grid: Grid, reduction: ReductionSpec, cellAt: (index: number) => Cell): Sampler {
  const cornersAt = cornersOf(grid, box.stride);
  const indexOf = indexIn(box, grid);
  const read = (corner: Corner): Cell => {
    const index = indexOf(corner);
    return index < 0 ? LOST : cellAt(index);
  };
  return (lat, lon) => {
    const contributors = cornersAt(lat, lon);
    return contributors && sampleCellsWithSpec({ contributors }, contributors.map(read), reduction);
  };
}
/** The value of the nearest cell, matching the server's `nearerContributor` tie-break. */
function nearest({ mosaic, grid }: LayerTiles, valueAt: (index: number) => number | null): Reader {
  const cornersAt = cornersOf(grid, mosaic.stride);
  const indexOf = indexIn(mosaic, grid);
  return (lat, lon) => {
    const corners = cornersAt(lat, lon);
    if (!corners) return null;
    const best = corners.reduce((a, b) =>
      nearerContributor(b.weight, b.row, b.column, a.weight, a.row, a.column) ? b : a
    );
    const index = indexOf(best);
    return index < 0 ? null : valueAt(index);
  };
}
const statusOf = (flags: number): number => flags & STATUS_MASK;

/** Whether a cell of the layer has a value, or none because there is nothing. */
export const hasValues = ({ mosaic }: LayerTiles): boolean =>
  mosaic.flags.some(flag => statusOf(flag) < STATUS_UNAVAILABLE);
/** The values of a layer. */
export function numbers(tiles: LayerTiles | null): Reader {
  if (!tiles) return NOTHING;
  const { mosaic, grid, reduction } = tiles;
  const cellAt = (i: number): Cell => ({ value: fieldValue(mosaic, i) ?? NaN, flags: statusOf(mosaic.flags[i]!) });
  const sample = sampler(mosaic, grid, reduction, cellAt);
  return (lat, lon) => sample(lat, lon)?.value ?? null;
}
/** The lower one of the value at the place and the one of its cell: for cloud heights, which follow the ground of the cell, and for fog. */
export function lowest(tiles: LayerTiles | null): Reader {
  if (!tiles) return NOTHING;
  const own = nearest(tiles, i => fieldValue(tiles.mosaic, i));
  const around = numbers(tiles);
  return (lat, lon) => {
    const [a, b] = [own(lat, lon), around(lat, lon)];
    return a === null || b === null ? null : Math.min(a, b);
  };
}
/** The meaning of the flag bits of a layer. */
export function bits(tiles: LayerTiles | null, mask: number, shift: number): Reader {
  if (!tiles) return NOTHING;
  const { flags } = tiles.mosaic;
  return nearest(tiles, i => (statusOf(flags[i]!) === STATUS_VALID ? (flags[i]! & mask) >> shift : null));
}
/** Whether the cell is empty because there is nothing: no stars because of a hazard. */
export function isEmptyIn(tiles: LayerTiles): (lat: number, lon: number) => boolean {
  const status = nearest(tiles, i => statusOf(tiles.mosaic.flags[i]!));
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
const UNKNOWN: DryLift = { top: null, depth: null, isNone: false };
export function dryLift(tiles: LiftTiles | null): (lat: number, lon: number) => DryLift {
  if (!tiles) return () => UNKNOWN;
  const { msl, mslFlags, agl, aglFlags, ...box } = tiles.mosaic;
  const cells =
    (values: Uint16Array, flags: Uint8Array) =>
    (i: number): Cell => ({
      value: decodeLift(values[i]!),
      flags: statusOf(flags[i]!)
    });
  const top = sampler(box, tiles.grid, tiles.top, cells(msl, mslFlags));
  const depth = sampler(box, tiles.grid, tiles.depth, cells(agl, aglFlags));
  return (lat, lon) => {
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
