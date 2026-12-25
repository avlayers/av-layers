/** Values of map tiles at a place. */
import { fieldValue, type FieldMosaic, type LiftMosaic, type MosaicBox } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_VALID } from '@av/contracts/layers';
import { decodeLift } from '@av/contracts/wind-data';
import { mix4 } from '@av/sky/math';
import { geometryOf } from '../cells.ts';

export { fieldValue };
export type Reader = (lat: number, lon: number) => number | null;
export const NOTHING: Reader = () => null;

/** Reads a tile, interpolated between its nodes with `blend`. Next to a node without a value the nearest node is used. */
function between(box: MosaicBox, grid: Grid, valueAt: (index: number) => number | null, blend: boolean): Reader {
  const geometry = geometryOf(grid);
  const { stride, originX, originY, width, height } = box;
  const world = Math.ceil(grid.width / stride);
  const node = (v: number) => (stride === 1 ? v : (v - (stride - 1) / 2) / stride);
  const read = (column: number, row: number): number | null => {
    const beside = column - originX;
    const x = grid.wrapLongitude ? ((beside % world) + world) % world : beside;
    const y = row - originY;
    return x < 0 || y < 0 || x >= width || y >= height ? null : valueAt(y * width + x);
  };
  return (lat, lon) => {
    const point = geometry.geographicToGrid(lat, lon);
    if (!point) return null;
    const [x, y] = [node(point.x), node(point.y)];
    const nearest = read(Math.round(x), Math.round(y));
    if (nearest === null || !blend) return nearest;
    const [column, row] = [Math.floor(x), Math.floor(y)];
    const a = read(column, row);
    const b = read(column + 1, row);
    const c = read(column, row + 1);
    const d = read(column + 1, row + 1);
    if (a === null || b === null || c === null || d === null) return nearest;
    return mix4(a, b, c, d, x - column, y - row);
  };
}
const isValid = (flags: number): boolean => (flags & STATUS_MASK) === STATUS_VALID;
/** A reader for a served layer. */
export const numbers = (mosaic: FieldMosaic, grid: Grid): Reader =>
  between(mosaic, grid, i => fieldValue(mosaic, i), true);
/** The lower one of the interpolated value and the one of the cell, for cloud heights: they follow the ground of the cell. */
export function lowestOf(mosaic: FieldMosaic, grid: Grid): Reader {
  const own = between(mosaic, grid, i => fieldValue(mosaic, i), false);
  const around = numbers(mosaic, grid);
  return (lat, lon) => {
    const [a, b] = [own(lat, lon), around(lat, lon)];
    return a === null || b === null ? null : Math.min(a, b);
  };
}
/** The meaning of the flag bits of a layer. */
export const bits = (mosaic: FieldMosaic, grid: Grid, mask: number, shift: number): Reader =>
  between(mosaic, grid, i => (isValid(mosaic.flags[i]!) ? (mosaic.flags[i]! & mask) >> shift : null), false);
/** Whether a cell is empty because there is nothing: no usable lift, or no stars because of a hazard. */
export function isEmptyIn(box: MosaicBox, flags: Uint8Array, grid: Grid): (lat: number, lon: number) => boolean {
  const status = between(box, grid, i => flags[i]! & STATUS_MASK, false);
  return (lat, lon) => status(lat, lon) === STATUS_NO_LIFT;
}
export const liftTops = (mosaic: LiftMosaic, grid: Grid): Reader =>
  between(mosaic, grid, i => (isValid(mosaic.mslFlags[i]!) ? decodeLift(mosaic.msl[i]!) : null), true);
/** The same reader in other units. */
export const converted =
  (read: Reader, change: (value: number) => number): Reader =>
  (lat, lon) => {
    const value = read(lat, lon);
    return value === null ? null : change(value);
  };
