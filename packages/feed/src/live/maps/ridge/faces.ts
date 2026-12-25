/** The slopes of the terrain in a view, from tiles that do not depend on the weather. */
import { WORLD, type Box } from '@av/pilot';
import { blank, lackOf, LOADING, ready, valueOf, worstLack, type Reading } from '../../../reading.ts';
import type { RequestCache } from '../../requests.ts';
import { ACROSS, readIndex, readTile, SIDE, ZOOM, type Face, type Tile, type TileIndex } from './tile.ts';

/** The files of the batch job, the same as in v1. */
export const RELEASE = 'ridge-v2-fa356a37-20261219T0000Z';
/** Greatest number of tiles of a view. A large screen needs 35 for the area that a phone shows with 15. */
const MAX_TILES = 36;
const KEPT_TILES = 48;
/** Side of a tile in world units, and pixels per unit. */
const WIDE = WORLD / ACROSS;
const PIXELS = SIDE / WIDE;

/** The slope at a place: `flat` for flat land and sea, null if it is not known. */
export type FaceAt = (x: number, y: number) => Face | 'flat' | null;
interface FacesOptions {
  readonly requests: RequestCache;
  /** Address of the forecast API. */
  readonly base: string;
  readonly fetchImpl: typeof fetch;
}
export function createFaces({ requests, base, fetchImpl }: FacesOptions): (box: Box) => Reading<FaceAt> {
  const load = async (file: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> => {
    const answer = await fetchImpl(`${base}/v1/terrain/ridge/${RELEASE}/${file}`, { signal });
    if (!answer.ok) throw new Error(`ridge ${answer.status}`);
    return new Uint8Array(await answer.arrayBuffer());
  };
  const index = (): Reading<TileIndex> =>
    requests.read('ridges', '', async signal => readIndex(await load('manifest', signal)));
  const tile = (x: number, y: number): Reading<Tile> =>
    requests.read('ridge-tile', `${x},${y}`, async signal => readTile(await load(`${ZOOM}/${x}/${y}`, signal), x, y), {
      max: KEPT_TILES
    });
  return ([west, north, east, south]) => {
    const catalogue = index();
    if (catalogue.state !== 'ready') return catalogue;
    const [x0, x1] = [Math.floor(west / WIDE), Math.floor(east / WIDE)];
    const [y0, y1] = [Math.max(0, Math.floor(north / WIDE)), Math.min(ACROSS - 1, Math.floor(south / WIDE))];
    const wide = x1 - x0 + 1;
    if (wide * (y1 - y0 + 1) > MAX_TILES) return blank('outside');
    const answers: (Reading<Tile> | 'flat' | null)[] = [];
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const column = ((x % ACROSS) + ACROSS) % ACROSS;
        const kind = catalogue.value(column, y);
        if (kind === 'stored') answers.push(tile(column, y));
        else answers.push(kind === 'flat' ? 'flat' : null);
      }
    const asked = answers.filter(answer => typeof answer === 'object' && answer !== null);
    if (asked.some(({ state }) => state === 'loading')) return LOADING;
    const parts = answers.map(answer => (typeof answer === 'object' && answer ? valueOf(answer) : answer));
    const at: FaceAt = (x, y) => {
      const [i, j] = [Math.floor(x / WIDE) - x0, Math.floor(y / WIDE) - y0];
      const part = i < 0 || i >= wide ? null : parts[j * wide + i];
      if (typeof part !== 'function') return part ?? null;
      return part(Math.floor((x - (x0 + i) * WIDE) * PIXELS), Math.floor((y - (y0 + j) * WIDE) * PIXELS));
    };
    return ready(at, worstLack(asked.map(lackOf)));
  };
}
