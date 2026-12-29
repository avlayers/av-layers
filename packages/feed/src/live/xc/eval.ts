/** Prepare a leased XC tile for map evaluation over `@av/client/xc-sample`. */
import type { PinnedBuild, PreparationLease } from '@av/client';
import { prepareXcTile, solarDayIndices, type PreparedXcTile } from '@av/client/xc-sample';
import type { XcTile } from '@av/contracts/xc-file';

export { solarDayIndices };
export type PreparedTile = PreparedXcTile & {
  readonly lease: PreparationLease;
  readonly detailSet: ReadonlySet<number>;
};

export function prepareTile(tile: XcTile, build: PinnedBuild, lease: PreparationLease): PreparedTile {
  return Object.assign(prepareXcTile(tile, build), { lease, detailSet: new Set(tile.detailTiles) });
}
