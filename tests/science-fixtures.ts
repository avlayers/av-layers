// Shared builders for the contracts, forecast, soaring and thermodynamics tests. Every builder returns fresh objects.
import { CELL_BYTES, setBit, type CoverageMask, type Grid, type RegularLatLonGrid } from '@av/contracts';

/** A regular lat/lon grid; the defaults describe one cell at the origin. */
export const latlon = (grid: Partial<RegularLatLonGrid> = {}): RegularLatLonGrid =>
  ({ kind: 'regular-latlon', earthRadiusM: 6371229, width: 1, height: 1, lon0: 0, lat0: 0, dx: 1, dy: -1, wrapLongitude: false, ...grid });

/** A one-tile coverage mask; `selected` returns 1 for output, 2 for halo and anything else for neither. */
export function cellMask(grid: Grid, selected: (index: number) => number = () => 1): CoverageMask {
  const bytes = Math.ceil(grid.width * grid.height / 8);
  const result = { grid, output: new Uint8Array(bytes), halo: new Uint8Array(bytes), tiles: Uint8Array.of(1), maxZoom: 0 };
  for (let i = 0; i < grid.width * grid.height; i++) {
    const value = selected(i);
    if (value === 1) setBit(result.output, i);
    if (value === 2) setBit(result.halo, i);
  }
  return result;
}

/** Dense output bits at `points` and the exact one-cell halo around them (wrapping columns when asked). */
export function denseCoverage(width: number, height: number, wrapLongitude: boolean, points: readonly (readonly [number, number])[]) {
  const output = new Uint8Array(Math.ceil(width * height / 8)), halo = new Uint8Array(output.length);
  const has = (bits: Uint8Array, x: number, y: number) => { const index = y * width + x; return (bits[Math.floor(index / 8)]! & (1 << (index % 8))) !== 0; };
  for (const [x, y] of points) setBit(output, y * width + x);
  for (const [x, y] of points) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const px = wrapLongitude ? ((x + dx) % width + width) % width : x + dx, py = y + dy;
    if (px >= 0 && px < width && py >= 0 && py < height && !has(output, px, py)) setBit(halo, py * width + px);
  }
  return { width, height, wrapLongitude, output, halo, has };
}

/** A scalar sample record in its "not yet written" state. */
export const emptySample = () => ({ value: null as number | null, status: 3, support: 0, interpolated: false });

/** A dense field as little-endian `CELL_BYTES` records (Float32 value, status byte), and back. */
export function packCells(field: { values: Float32Array; flags: Uint8Array }): Uint8Array {
  const bytes = new Uint8Array(field.values.length * CELL_BYTES), view = new DataView(bytes.buffer);
  for (let i = 0; i < field.values.length; i++) { view.setFloat32(i * CELL_BYTES, field.values[i]!, true); view.setUint8(i * CELL_BYTES + 4, field.flags[i]!); }
  return bytes;
}
export function unpackCells(bytes: Uint8Array): { values: Float32Array; flags: Uint8Array } {
  const values = new Float32Array(bytes.byteLength / CELL_BYTES), flags = new Uint8Array(values.length), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < values.length; i++) { values[i] = view.getFloat32(i * CELL_BYTES, true); flags[i] = view.getUint8(i * CELL_BYTES + 4); }
  return { values, flags };
}
