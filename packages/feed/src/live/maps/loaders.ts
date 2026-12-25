/** Loads the tiles of a view for an hour: layers, the top of the lift, and winds. All are null if the run does not have them. */
import { FieldMapSource, LiftMapSource, type FieldMosaic, type LiftMosaic } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import type { LayerId } from '@av/contracts/layers';
import { sideOf } from '../frames.ts';
import type { Hold } from './retained.ts';
import type { MapView } from './source.ts';

/** The connection to the server, with the memory for its tiles. */
export type TileServer = ConstructorParameters<typeof FieldMapSource>[0];

/** Holds a mosaic for its answer. */
function held<T extends { release(): void }>(mosaic: T | 'unavailable', hold: Hold): T | null {
  if (mosaic === 'unavailable') return null;
  hold(() => mosaic.release());
  return mosaic;
}
type WindRequest = Parameters<WindDataSource['load']>[0];
interface WindHeights {
  /** Heights above the ground, m. */
  readonly heights: readonly number[];
  /** Also the height of the ground, for `groundAt`. */
  readonly withGround?: boolean;
}

export function createLoaders({ baseUrl, cache, budget, fetchImpl, request }: TileServer) {
  const server = { cache, ...(budget && { budget }), ...(fetchImpl && { fetchImpl }), ...(request && { request }) };
  const fields = new FieldMapSource({ baseUrl, ...server });
  const lifts = new LiftMapSource({ baseUrl, ...server });
  /** Winds at one height. Others can be loaded from the result. */
  async function winds(
    { frame, view }: MapView,
    height: Pick<WindRequest, 'height' | 'reference'>,
    signal: AbortSignal,
    hold: Hold
  ): Promise<WindDataSource | null> {
    const made = new WindDataSource(baseUrl, { ...server, coalesceSpans: true, priority: 'foreground' });
    hold(() => made.dispose());
    const { build, isStored = false } = frame.run;
    /* areas on the phone have the averaged winds of a wide view */
    const where = { frame: frame.moment.now.id, bounds: view.bounds, overview: isStored };
    return (await made.load({ build, ...where, ...height, signal })) === 'ready' ? made : null;
  }
  return {
    async layer(
      layer: LayerId,
      { frame, view: { bounds, metresPerPixel } }: MapView,
      signal: AbortSignal,
      hold: Hold
    ): Promise<FieldMosaic | null> {
      const { build } = frame.run;
      if (!build.manifest.layers.includes(layer)) return null;
      const { id } = sideOf(layer, frame.moment, build);
      const where = { frame: id, bounds, metresPerPixel };
      return held(await fields.load({ build, layer, ...where, priority: 'foreground', signal }), hold);
    },
    /** The top of the lift. */
    async lift(
      { frame, view: { bounds, metresPerPixel } }: MapView,
      signal: AbortSignal,
      hold: Hold
    ): Promise<LiftMosaic | null> {
      const where = { frame: frame.moment.now.id, bounds, metresPerPixel };
      return held(await lifts.load({ build: frame.run.build, ...where, priority: 'foreground', signal }), hold);
    },
    winds,
    /** Winds at 10 m and at other heights above the ground. */
    async surfaceWinds(
      mapView: MapView,
      { heights, withGround = false }: WindHeights,
      signal: AbortSignal,
      hold: Hold
    ): Promise<WindDataSource | null> {
      const made = await winds(mapView, { height: 'surface' }, signal, hold);
      if (made) await Promise.all([made.loadHeights(heights, signal), withGround && made.warmTerrain(signal)]);
      return made;
    },
    dispose(): void {
      fields.dispose();
      lifts.dispose();
    }
  };
}
