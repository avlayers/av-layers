/** What reads map tiles. Loaded beside the first draw, never before it. */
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
