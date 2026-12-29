import { sampleStatusName, STATUS_MASK, SUPPORT_MASK } from '@av/contracts/layers';
import { decodeLaunchTile, LAUNCH_INTERPOLATED, LAUNCH_READ, LAUNCH_TILE_BYTES, LAUNCH_ZOOM, type LaunchTile } from '@av/contracts/launch-file';
import type { FrameSampleLayer, PinnedBuild, PointFrame } from './client-types.ts';
import { readBoundedBody } from './client-body.ts';

export const launchTilePath = (run: string, x: number, y: number) => `${run}/launches/${LAUNCH_ZOOM}/${x}/${y}`;

export async function readLaunchTile(response: Response, signal: AbortSignal): Promise<LaunchTile> {
  const { bytes } = await readBoundedBody(response, LAUNCH_TILE_BYTES, signal);
  return decodeLaunchTile(bytes, signal);
}

export interface LaunchHour {
  /**
   * The point forecast's frame for `assessHour` and `pointCardValues`, without `profile` and `derived`: a card from it has
   * no band winds, never marks a climb sheared, and has no model ground (`groundM` of the tile).
   */
  readonly frame: PointFrame;
  /** Pass to `pointCardValues` as `options.aloft`: the frame has no column to read it from. */
  readonly aloft: { readonly mps: number; readonly fromDeg: number } | null;
}

/** Validate the row once, then read the point forecast at a frame index. */
export function launchTileRow(tile: LaunchTile, launch: number, { manifest }: Pick<PinnedBuild, 'manifest'>) {
  if (tile.model !== manifest.model || tile.buildId !== manifest.buildId || tile.frames.length !== manifest.frames.length
    || tile.frames.some((id, i) => id !== manifest.frames[i]!.id)) throw new Error('Launch tile belongs to another build');
  if (!Number.isInteger(launch) || launch < 0 || launch >= tile.pge + tile.osm) throw new RangeError('No such launch in the tile');
  const surfaceIds = tile.layers.map(layer => manifest.surfaces.find(surface => surface.layers.includes(layer))!.id);
  return (index: number): LaunchHour => {
    const frame = manifest.frames[index];
    if (!frame) throw new RangeError('No such frame in the tile');
    const hour = launch * tile.frames.length + index, mps = tile.aloftMps[hour]!, fromDeg = tile.aloftFromDeg[hour]!;
    const layers: Record<string, FrameSampleLayer> = {};
    for (const [at, layer] of tile.layers.entries()) {
      const mark = tile.marks[at]![hour]!;
      if (!(mark & LAUNCH_READ)) continue;
      const value = tile.values[at]![hour]!, state = tile.states[at]![hour]!;
      layers[layer] = { value: Number.isNaN(value) ? null : value, status: sampleStatusName(state & STATUS_MASK, layer), support: state & SUPPORT_MASK,
        interpolated: (mark & LAUNCH_INTERPOLATED) !== 0, surfaceId: surfaceIds[at]! };
    }
    return { frame: { ...frame, layers }, aloft: Number.isNaN(mps) ? null : { mps, fromDeg } };
  };
}

/** One launch of a tile as its point forecast's hours, each layer rounded to Float32. `only` picks frames by index. */
export function launchTileHours(tile: LaunchTile, launch: number, build: Pick<PinnedBuild, 'manifest'>, only?: (frame: number) => boolean): LaunchHour[] {
  const read = launchTileRow(tile, launch, build);
  return tile.frames.flatMap((_, index) => only && !only(index) ? [] : [read(index)]);
}
