import { withinGeographicBounds } from '@av/contracts/geometry';
import { STATUS_VALID, type LayerId } from '@av/contracts/layers';
import { planSample, publishedReduction, sampleCellsWithSpec, type Cell } from '@av/contracts/sample-reduction';
import { fieldValue, type FieldMosaic } from './client-field-map.ts';
import type { PinnedBuild } from './client-types.ts';

/**
 * What `/samples` reads at (`lat`, `lon`) from a mosaic of native cells: the same cells, weights and reduction, each cell
 * decoded at the middle of its storage step (so within half a step of `/samples`). Null at a coarser level, outside the
 * build's bounds, or unless every contributing cell is loaded and valid (a halo, box edge or masked tile reads none).
 */
export function sampleFieldAt(mosaic: FieldMosaic, build: PinnedBuild, lat: number, lon: number): number | null {
  const { manifest } = build, grid = manifest.surfaces.find(surface => surface.kind === 'native')?.grid;
  const spec = manifest.descriptors.layers[mosaic.layer as LayerId];
  if (mosaic.stride !== 1 || !grid || !spec || !withinGeographicBounds(lat, lon, manifest.descriptors.bounds)) return null;
  const plan = planSample(grid, lat, lon), cells: Cell[] = [];
  for (const { row, column } of plan?.contributors ?? []) {
    let x = column - mosaic.originX;
    const y = row - mosaic.originY;
    if (grid.wrapLongitude && (x < 0 || x >= mosaic.width)) x = ((x % grid.width) + grid.width) % grid.width;
    const value = x < 0 || y < 0 || x >= mosaic.width || y >= mosaic.height ? null : fieldValue(mosaic, y * mosaic.width + x);
    if (value === null) return null;
    cells.push({ value, flags: STATUS_VALID });
  }
  return plan ? sampleCellsWithSpec(plan, cells, publishedReduction(mosaic.layer as LayerId, spec)).value : null;
}
