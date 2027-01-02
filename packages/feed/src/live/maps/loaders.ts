/** Loads the tiles of a view for an hour: layers, the top of the lift, and winds. All are null if the run does not have them. */
import { FieldMapSource, LiftMapSource, type PinnedBuild } from '@av/client';
import { WindSampler } from '@av/client/wind';
import type { LayerId } from '@av/contracts/layers';
import { publishedReduction, type ReductionSpec } from '@av/contracts/sample-reduction';
import { fineGrid, nativeGrid } from '../cells.ts';
import { sideOf } from '../frames.ts';
import type { Hold } from './retained.ts';
import type { MapView } from './source.ts';
import type { LayerTiles, LiftTiles } from './tiles.ts';

/** The connection to the server, with the memory for its tiles. */
export type TileServer = ConstructorParameters<typeof FieldMapSource>[0];

/** Holds a mosaic for its answer. */
function held<T extends { release(): void }>(mosaic: T | 'unavailable', hold: Hold): T | null {
  if (mosaic === 'unavailable') return null;
  hold(() => mosaic.release());
  return mosaic;
}
/** How a run combines cells of a layer. Null if it does not have the layer. */
function reductionOf({ manifest }: PinnedBuild, layer: LayerId): ReductionSpec | null {
  const spec = manifest.descriptors.layers[layer];
  return spec && manifest.layers.includes(layer) ? publishedReduction(layer, spec) : null;
}
type WindRequest = Parameters<WindSampler['load']>[0];
/** What is loaded ahead of the screen waits behind it, and in the memory that is left for it. */
export const priorityOf = ({ isVisible = true }: Hold): 'foreground' | 'background' =>
  isVisible ? 'foreground' : 'background';
const scheduling = (hold: Hold) => ({ priority: priorityOf(hold), onPromote: hold.onPromote });
interface WindUse {
  /** Averages of neighbouring cells are enough. The tiles with all heights of the exact winds are the largest files of the map. */
  readonly isAveraged?: boolean;
}
interface WindHeights extends WindUse {
  /** Heights above the ground, m. */
  readonly heights: readonly number[];
  /** Also the height of the ground, for `groundAt`. */
  readonly withGround?: boolean;
  /** Also the published wind at the top of the lift. */
  readonly withLift?: boolean;
}
export function createLoaders({ baseUrl, cache, budget, fetchImpl, request, coalesceSpans }: TileServer) {
  const server = {
    cache,
    packRows: true,
    ...(budget && { budget }),
    ...(fetchImpl && { fetchImpl }),
    ...(request && { request }),
    /* neighbouring tiles of a field come in one request */
    ...(coalesceSpans !== undefined && { coalesceSpans })
  };
  const fields = new FieldMapSource({ baseUrl, ...server });
  const lifts = new LiftMapSource({ baseUrl, ...server });
  /** Winds at one height. Others can be loaded from the result. */
  async function winds(
    { frame, view }: MapView,
    { isAveraged = false, ...height }: Pick<WindRequest, 'height' | 'reference' | 'screen'> & WindUse,
    signal: AbortSignal,
    hold: Hold
  ): Promise<WindSampler | null> {
    const made = new WindSampler(baseUrl, {
      ...server,
      coalesceSpans: true,
      ...scheduling(hold)
    });
    hold(() => made.dispose());
    const { build, isStored } = frame.run;
    /* areas on the phone have averages only */
    const where = { frame: frame.moment.now.id, bounds: view.bounds, overview: isStored || isAveraged };
    return (await made.load({ build, ...where, ...height, signal })) === 'ready' ? made : null;
  }
  return {
    async layer(
      layer: LayerId,
      { frame, view: { bounds, metresPerPixel } }: MapView,
      signal: AbortSignal,
      hold: Hold
    ): Promise<LayerTiles | null> {
      const { build } = frame.run;
      const [grid, reduction] = [nativeGrid(build), reductionOf(build, layer)];
      if (!grid || !reduction) return null;
      const { id } = sideOf(layer, frame.moment, build);
      const where = { frame: id, bounds, metresPerPixel: metresPerPixel(grid) };
      const mosaic = held(await fields.load({ build, layer, ...where, ...scheduling(hold), signal }), hold);
      return mosaic && { mosaic, grid, reduction };
    },
    /** The top of the lift. */
    async lift(
      { frame, view: { bounds, metresPerPixel } }: MapView,
      signal: AbortSignal,
      hold: Hold
    ): Promise<LiftTiles | null> {
      const { build } = frame.run;
      const [grid, top, depth] = [
        fineGrid(build),
        reductionOf(build, 'usable-lift-msl'),
        reductionOf(build, 'usable-lift-agl')
      ];
      if (!grid || !top || !depth) return null;
      const where = { frame: frame.moment.now.id, bounds, metresPerPixel: metresPerPixel(grid) };
      const mosaic = held(await lifts.load({ build, ...where, ...scheduling(hold), signal }), hold);
      return mosaic && { mosaic, grid, top, depth };
    },
    winds,
    /** Winds at 10 m and at other heights above the ground. */
    async surfaceWinds(
      mapView: MapView,
      { heights, withGround = false, withLift = false, ...use }: WindHeights,
      signal: AbortSignal,
      hold: Hold
    ): Promise<WindSampler | null> {
      const made = await winds(mapView, { height: 'surface', ...use }, signal, hold);
      if (made)
        await Promise.all([
          made.loadHeights(heights, signal),
          withGround && made.warmTerrain(signal, priorityOf(hold)),
          withLift && made.loadHeight('lift', signal, false)
        ]);
      return made;
    },
    dispose(): void {
      fields.dispose();
      lifts.dispose();
    }
  };
}
