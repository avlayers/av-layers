/** Grids of a run, and the cell nearest to a place. */
import type { PinnedBuild } from '@av/client';
import { nearestSampleCell, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import type { LatLon } from '@av/pilot';
import { perObject } from '@av/air/cache';

const gridOf = ({ manifest }: PinnedBuild, kind: 'native' | 'fine'): Grid | undefined =>
  manifest.surfaces.find(surface => surface.kind === kind)?.grid;
/** The grid of the model. */
export const nativeGrid = (build: PinnedBuild): Grid | undefined => gridOf(build, 'native');
/** The finer grid of the terrain, on which lift is calculated. */
export const fineGrid = (build: PinnedBuild): Grid | undefined => gridOf(build, 'fine');

export const geometryOf = perObject<Grid, GridGeometry>(prepareGridGeometry);

export interface Cell {
  readonly column: number;
  readonly row: number;
}
/** The nearest cell, matching the server's `nearerContributor` tie-break; null outside of the grid. */
export function cellAt(grid: Grid, { lat, lon }: LatLon): Cell | null {
  return nearestSampleCell(grid, lat, lon, geometryOf(grid));
}
export const keyOf = ({ column, row }: Cell): string => `${column},${row}`;
/** The centre of a cell, where the server returns its own values, without those of the cells around it. */
export const centreOf = (grid: Grid, { column, row }: Cell): LatLon => geometryOf(grid).gridToGeographic(column, row)!;
/** Key of the nearest cell of the model; null outside of its grid. */
export function cellOf(build: PinnedBuild, place: LatLon): string | null {
  const grid = nativeGrid(build);
  const cell = grid ? cellAt(grid, place) : null;
  return cell && keyOf(cell);
}
