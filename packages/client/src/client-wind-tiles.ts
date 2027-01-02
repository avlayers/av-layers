/** Stored tile selection and fine-cell checks shared by point, pack and map readers. */
import { normalizeLon, prepareGridGeometry, withinGeographicBounds, type GeographicBounds, type Grid } from '@av/contracts/geometry';
import { FINE_CELL, validFineTerrain, validLiftFlags, type TileMask } from '@av/contracts/wind-data';

export const MAX_CHUNKS = 64;

/**
 * Stored tiles of `size` grid cells a side that cover `bounds` (plus `padding` cells), as logical
 * tile index and storage slot. Null when more than `maxChunks` tiles would be needed.
 */
export function tileCellsForBounds(grid: Grid, bounds: GeographicBounds, size: number, padding = 2, mask?: TileMask, maxChunks = MAX_CHUNKS, quarters?: Map<number, string>): Array<{ logical: number; slot: number }> | null {
  const geometry = prepareGridGeometry(grid), [west, south, east, north] = bounds;
  const span = west <= east ? east - west : east + 360 - west;
  const w = Math.ceil(grid.width / size), h = Math.ceil(grid.height / size);
  if (span > 180) {
    if ((mask ? mask.count : w * h) > maxChunks) return null;
    const cells: Array<{ logical: number; slot: number }> = [];
    for (let logical = 0; logical < w * h; logical++) {
      const slot = mask ? mask.slot(logical) : logical;
      if (slot >= 0) cells.push({ logical, slot });
    }
    return cells;
  }
  const points: Array<{ x: number; y: number }> = [];
  for (let y = 0; y <= 32; y++) for (let x = 0; x <= 32; x++) {
    const point = geometry.geographicToGrid(south + (north - south) * y / 32, normalizeLon(west + span * x / 32));
    if (point) points.push(point);
  }
  for (const x of [0, (grid.width - 1) / 2, grid.width - 1]) for (const y of [0, (grid.height - 1) / 2, grid.height - 1]) {
    const point = geometry.gridToGeographic(x, y);
    if (point && withinGeographicBounds(point.lat, point.lon, bounds)) points.push({ x, y });
  }
  if (!points.length) return [];
  const xs = points.map(p => p.x), ys = points.map(p => p.y), minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys) - padding, maxY = Math.max(...ys) + padding;
  const y0 = Math.max(0, Math.floor(minY / size)), y1 = Math.min(h - 1, Math.floor(maxY / size));
  const intervals: [number, number][] = grid.wrapLongitude && maxX - minX > grid.width / 2
    ? [[0, Math.max(...xs.filter(x => x < grid.width / 2)) + padding], [Math.min(...xs.filter(x => x >= grid.width / 2)) - padding, grid.width - 1]]
    : [[minX - padding, maxX + padding]];
  if (grid.wrapLongitude) for (const [s, e] of [...intervals]) {
    if (s < 0) intervals.push([grid.width + s, grid.width - 1]);
    if (e >= grid.width) intervals.push([0, e - grid.width]);
  }
  // Only the non-wrapping native TOL reader supplies this map. Snap the padded
  // bilinear footprint outwards to fixed quarter-tile boundaries.
  const quarter = (cell: number, tile: number) => Math.max(0, Math.min(3, Math.floor(4 * (cell / size - tile))));
  const result = new Map<number, number>();
  for (const [s, e] of intervals) {
    const x0 = Math.max(0, Math.floor(s / size)), x1 = Math.min(w - 1, Math.floor(e / size));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const logical = y * w + x, slot = mask ? mask.slot(logical) : logical;
      if (quarters && slot >= 0) {
        const key = [quarter(s, x), quarter(e, x), quarter(minY, y), quarter(maxY, y)].join('');
        if (key !== '0303') quarters.set(slot, key);
      }
      if (slot >= 0 && !result.has(slot) && result.set(slot, logical).size > maxChunks) return null;
    }
  }
  return Array.from(result, ([slot, logical]) => ({ logical, slot }));
}

/** A fine cell: packed uses bits 0–1 and 4 only, terrain is never no-lift, both lift flag bytes are valid. */
export function validFineCell(view: DataView, pos: number): boolean {
  return validFineTerrain(view, pos)
    && validLiftFlags(view.getUint8(pos + FINE_CELL.mslFlags)) && validLiftFlags(view.getUint8(pos + FINE_CELL.aglFlags));
}
