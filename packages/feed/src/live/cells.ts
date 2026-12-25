/** The grids of a run, and the cell a place lies in. */
import type { PinnedBuild } from '@av/client';
import { locateSampleCell, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import type { LatLon } from '@av/pilot';

const gridOf = ({ manifest }: PinnedBuild, kind: 'native' | 'fine'): Grid | undefined =>
  manifest.surfaces.find(surface => surface.kind === kind)?.grid;
/** The model's own grid, and the finer one of the ground that lift is worked out on. */
export const nativeGrid = (build: PinnedBuild): Grid | undefined => gridOf(build, 'native');
export const fineGrid = (build: PinnedBuild): Grid | undefined => gridOf(build, 'fine');

const geometries = new WeakMap<Grid, GridGeometry>();
export function geometryOf(grid: Grid): GridGeometry {
  const made = geometries.get(grid) ?? prepareGridGeometry(grid);
  geometries.set(grid, made);
  return made;
}
/** The name of the cell a place lies in, or null outside the grid. */
export function cellOf(build: PinnedBuild, { lat, lon }: LatLon): string | null {
  const grid = nativeGrid(build);
  const cell = grid && locateSampleCell(grid, lat, lon, geometryOf(grid));
  if (!cell) return null;
  const column = Math.round(cell.column + cell.fractionX) % grid!.width;
  return `${column},${Math.round(cell.row + cell.fractionY)}`;
}
