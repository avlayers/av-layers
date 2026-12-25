/** Grids of a run, and the cell nearest to a place. */
import type { PinnedBuild } from '@av/client';
import { locateSampleCell, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import type { LatLon } from '@av/pilot';

const gridOf = ({ manifest }: PinnedBuild, kind: 'native' | 'fine'): Grid | undefined =>
  manifest.surfaces.find(surface => surface.kind === kind)?.grid;
/** The grid of the model. */
export const nativeGrid = (build: PinnedBuild): Grid | undefined => gridOf(build, 'native');
/** The finer grid of the terrain, on which lift is calculated. */
export const fineGrid = (build: PinnedBuild): Grid | undefined => gridOf(build, 'fine');

const geometries = new WeakMap<Grid, GridGeometry>();
export function geometryOf(grid: Grid): GridGeometry {
  const made = geometries.get(grid) ?? prepareGridGeometry(grid);
  geometries.set(grid, made);
  return made;
}

export interface Cell {
  readonly column: number;
  readonly row: number;
}
/** The nearest cell; null outside of the grid. */
export function cellAt(grid: Grid, { lat, lon }: LatLon): Cell | null {
  const cell = locateSampleCell(grid, lat, lon, geometryOf(grid));
  return (
    cell && {
      column: Math.round(cell.column + cell.fractionX) % grid.width,
      row: Math.round(cell.row + cell.fractionY)
    }
  );
}
/** Key of the nearest cell of the model; null outside of its grid. */
export function cellOf(build: PinnedBuild, place: LatLon): string | null {
  const grid = nativeGrid(build);
  const cell = grid ? cellAt(grid, place) : null;
  return cell && `${cell.column},${cell.row}`;
}
