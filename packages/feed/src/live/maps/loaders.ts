/** Loads the tiles of a view for an hour: layers, the top of the lift, and winds. All are null if the run does not have them. */
import { FieldMapSource, LiftMapSource, type PinnedBuild } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import type { Grid } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { publishedReduction, type ReductionSpec } from '@av/contracts/sample-reduction';
import type { LatLon } from '@av/pilot';
import { cellAt, fineGrid, nativeGrid } from '../cells.ts';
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
type WindRequest = Parameters<WindDataSource['load']>[0];
/** What the winds are for. The tiles of all heights are the largest files of the map. Without a use the exact winds of the view are loaded. */
interface WindUse {
  /** Read at these places only, so only the tiles there are loaded. */
  readonly places?: readonly LatLon[];
  /** Averages of neighbouring cells are enough. */
  readonly isAveraged?: boolean;
}
interface WindHeights extends WindUse {
  /** Heights above the ground, m. */
  readonly heights: readonly number[];
  /** Also the height of the ground, for `groundAt`. */
  readonly withGround?: boolean;
}
/** Side of a tile in cells. With places in more tiles than this, those of the view are loaded, which has averages if it is wide. */
const TILE = 16;
const MOST_TILES = 16;
function samplesAt(places: readonly LatLon[], grid: Grid) {
  const tiles = new Set(
    places.map(place => {
      const cell = cellAt(grid, place);
      return cell && `${Math.floor(cell.column / TILE)},${Math.floor(cell.row / TILE)}`;
    })
  );
  return tiles.size > MOST_TILES ? null : places.map(({ lat, lon }) => ({ latitudes: [lat], longitudes: [lon] }));
}

export function createLoaders({ baseUrl, cache, budget, fetchImpl, request }: TileServer) {
  const server = { cache, ...(budget && { budget }), ...(fetchImpl && { fetchImpl }), ...(request && { request }) };
  const fields = new FieldMapSource({ baseUrl, ...server });
  const lifts = new LiftMapSource({ baseUrl, ...server });
  /** Winds at one height. Others can be loaded from the result. */
  async function winds(
    { frame, view }: MapView,
    { places, isAveraged = false, ...height }: Pick<WindRequest, 'height' | 'reference'> & WindUse,
    signal: AbortSignal,
    hold: Hold
  ): Promise<WindDataSource | null> {
    const made = new WindDataSource(baseUrl, { ...server, coalesceSpans: true, priority: 'foreground' });
    hold(() => made.dispose());
    const { build, isStored } = frame.run;
    const grid = nativeGrid(build);
    const detailGrids = grid && places ? samplesAt(places, grid) : null;
    /* areas on the phone have averages only */
    const overview = isStored || isAveraged;
    const where = { frame: frame.moment.now.id, bounds: view.bounds, overview, ...(detailGrids && { detailGrids }) };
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
      const mosaic = held(await fields.load({ build, layer, ...where, priority: 'foreground', signal }), hold);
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
      const mosaic = held(await lifts.load({ build, ...where, priority: 'foreground', signal }), hold);
      return mosaic && { mosaic, grid, top, depth };
    },
    winds,
    /** Winds at 10 m and at other heights above the ground. */
    async surfaceWinds(
      mapView: MapView,
      { heights, withGround = false, ...use }: WindHeights,
      signal: AbortSignal,
      hold: Hold
    ): Promise<WindDataSource | null> {
      const made = await winds(mapView, { height: 'surface', ...use }, signal, hold);
      if (made) await Promise.all([made.loadHeights(heights, signal), withGround && made.warmTerrain(signal)]);
      return made;
    },
    dispose(): void {
      fields.dispose();
      lifts.dispose();
    }
  };
}
