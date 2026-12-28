/** Lazy entry point for XC tiles and route suggestions; loaded only on first XC use. */
import { createXcRoutes } from './routes.ts';
import { createXcTiles, type XcTilesOptions } from './tiles.ts';

export const createXcReaders = (options: XcTilesOptions) => ({
  xc: createXcTiles(options),
  xcRoutes: createXcRoutes(options)
});
export type XcReaders = ReturnType<typeof createXcReaders>;
