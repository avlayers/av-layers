/** The code that reads map tiles. It loads after the first draw. */
import { createAirspace } from './airspace/index.ts';
import { createMaps } from './maps/index.ts';

interface TileOptions {
  readonly maps: Parameters<typeof createMaps>[0];
  readonly airspace: Parameters<typeof createAirspace>[0];
}
export const createTileReaders = ({ maps, airspace }: TileOptions) => ({
  maps: createMaps(maps),
  airspaceOver: createAirspace(airspace)
});
export type TileReaders = ReturnType<typeof createTileReaders>;
