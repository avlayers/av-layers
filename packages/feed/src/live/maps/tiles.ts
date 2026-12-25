/** Map tiles as numbers at a place. */
import { fieldValue, type FieldMosaic, type LiftMosaic, type MosaicBox } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_VALID } from '@av/contracts/layers';
import { decodeLift } from '@av/contracts/wind-data';
import { mix } from '@av/sky/math';
import { geometryOf } from '../cells.ts';

export { fieldValue };
export type Reader = (lat: number, lon: number) => number | null;
export const NOTHING: Reader = () => null;

/** Reads a tile of numbers, between its nodes when `blend`. Beside a node without a value the nearest one speaks alone. */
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
    return mix(mix(a, b, x - column), mix(c, d, x - column), y - row);
  };
}
const isValid = (flags: number): boolean => (flags & STATUS_MASK) === STATUS_VALID;
/** A served layer as a reader. */
export const numbers = (mosaic: FieldMosaic, grid: Grid): Reader =>
  between(mosaic, grid, i => fieldValue(mosaic, i), true);
/** What the spare bits of a layer say. */
export const bits = (mosaic: FieldMosaic, grid: Grid, mask: number, shift: number): Reader =>
  between(mosaic, grid, i => (isValid(mosaic.flags[i]!) ? (mosaic.flags[i]! & mask) >> shift : null), false);
/** Whether a cell has a number because there is nothing to have: no lift that carries, or no stars for all the hazards. */
export function noneIn(box: MosaicBox, flags: Uint8Array, grid: Grid): (lat: number, lon: number) => boolean {
  const status = between(box, grid, i => flags[i]! & STATUS_MASK, false);
  return (lat, lon) => status(lat, lon) === STATUS_NO_LIFT;
}
export const liftTops = (mosaic: LiftMosaic, grid: Grid): Reader =>
  between(mosaic, grid, i => (isValid(mosaic.mslFlags[i]!) ? decodeLift(mosaic.msl[i]!) : null), true);
/** The same reader in other units. */
export const changed =
  (read: Reader, change: (value: number) => number): Reader =>
  (lat, lon) => {
    const value = read(lat, lon);
    return value === null ? null : change(value);
  };
