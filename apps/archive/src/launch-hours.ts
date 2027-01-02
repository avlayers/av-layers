/** Keep the map's exact point inputs while the launch writer has the shards in hand. */
import { nearestSampleCell, prepareGridGeometry, renderedFrames, type LayerId, type ManifestV5, type SparseCoverageMask } from '@av/contracts';
import { encodeLaunchFile } from '@av/contracts/launch-file';
import { launchHourLayout, launchHourRows } from '@av/records/launch-hour';
import { profileDonor } from '@av/records/sampler';
import { sha256Hex } from './storage.js';

interface Placed {
  readonly latE5: number; readonly lonE5: number; readonly osm: boolean; readonly tile: number;
  readonly donor: { readonly index: number } | null;
}
export type LaunchHourFiles = () => Iterable<{ frame: string; bytes: Uint8Array }>;

/** Full GFS with 103 frames and 14,627 launches fits below 1 GiB. Beyond it the client reads individual points. */
const MAX_WORK_BYTES = 1024 ** 3;

/** A list reads the donor at a place. Map marks ask for the centre of its nearest cell. Reuse a row only where they agree. */
function sameDonor(mask: SparseCoverageMask) {
  const { grid } = mask, geometry = prepareGridGeometry(grid);
  return ({ donor, latE5, lonE5 }: Placed): boolean => {
    if (!donor) return false;
    const cell = nearestSampleCell(grid, latE5 / 1e5, lonE5 / 1e5, geometry);
    const centre = cell && geometry.gridToGeographic(cell.column, cell.row);
    return !!centre && profileDonor(mask, centre.lat, centre.lon)?.index === donor.index;
  };
}

/** Placed launches are sorted by tile, then source. Rows of each tile stay contiguous and ParaglidingEarth rows stay first. */
export function createLaunchHours(manifest: ManifestV5, sites: string, nativeMask: SparseCoverageMask, placed: readonly Placed[],
  cell: readonly LayerId[], place: readonly LayerId[]) {
  const layout = launchHourLayout(manifest, cell, place), matches = sameDonor(nativeMask);
  const tiles: { x: number; y: number; from: number; to: number; pge: number }[] = [];
  const rows = new Int32Array(placed.length).fill(-1);
  let count = 0;
  for (let first = 0, end = 0; first < placed.length; first = end) {
    const { tile } = placed[first]!;
    while (end < placed.length && placed[end]!.tile === tile) end++;
    if (end - first > layout.max) continue;
    const from = count;
    let pge = 0;
    for (let i = first; i < end; i++) if (matches(placed[i]!)) {
      rows[i] = count++;
      if (!placed[i]!.osm) pge++;
    }
    if (count > from) tiles.push({ x: tile >> 8, y: tile & 255, from, to: count, pge });
  }
  const frames = renderedFrames(manifest);
  if (frames.length * count * (layout.size + 1) > MAX_WORK_BYTES) return;
  const hours = frames.map(() => launchHourRows(layout, count));
  return {
    row: (launch: number) => rows[launch]!,
    hours,
    *files() {
      for (const [index, { id }] of frames.entries()) {
        const parts = tiles.map(({ x, y, from, to, pge }) => {
          const bytes = hours[index]!.tile(from, to, pge);
          return { x, y, bytes, sha256: sha256Hex(bytes) };
        });
        yield { frame: id, bytes: encodeLaunchFile({ model: manifest.model, buildId: manifest.buildId, sites, frames: [id] }, parts, 'hour') };
      }
    }
  };
}
