/** The faces of the land over a view, out of tiles that are the same in any weather. */
import { WORLD, type Box } from '@av/pilot';
import { blank, lackOf, LOADING, ready, valueOf, worstLack, type Reading } from '../../../reading.ts';
import type { Asks } from '../../asks.ts';
import { ACROSS, readIndex, readTile, SIDE, ZOOM, type Face, type Stock, type Tile } from './tile.ts';

/** The files the batch wrote. The old app reads the same ones. */
export const RELEASE = 'ridge-v2-fa356a37-20261219T0000Z';
/** A view over more tiles than this is too wide to tell one ridge from the next. A big screen needs 35 for what a phone sees on 15. */
const MOST_TILES = 36;
const KEPT_TILES = 48;
/** Side of a tile in world units, and pixels in one unit. */
const WIDE = WORLD / ACROSS;
const PIXELS = SIDE / WIDE;

/** The face at a place: `flat` for land without slopes and for the sea, null where nobody knows. */
export type FaceAt = (x: number, y: number) => Face | 'flat' | null;
interface FacesOptions {
  readonly asks: Asks;
  /** Where the forecast API answers. */
  readonly base: string;
  readonly fetchImpl: typeof fetch;
}
export function createFaces({ asks, base, fetchImpl }: FacesOptions): (box: Box) => Reading<FaceAt> {
  const load = async (file: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> => {
    const answer = await fetchImpl(`${base}/v1/terrain/ridge/${RELEASE}/${file}`, { signal });
    if (!answer.ok) throw new Error(`ridge ${answer.status}`);
    return new Uint8Array(await answer.arrayBuffer());
  };
  const index = (): Reading<Stock> => asks.ask('ridges', '', async signal => readIndex(await load('manifest', signal)));
  const tile = (x: number, y: number): Reading<Tile> =>
    asks.ask('ridge-tile', `${x},${y}`, async signal => readTile(await load(`${ZOOM}/${x}/${y}`, signal), x, y), {
      most: KEPT_TILES
    });
  return ([west, north, east, south]) => {
    const stock = index();
    if (stock.state !== 'ready') return stock;
    const [x0, x1] = [Math.floor(west / WIDE), Math.floor(east / WIDE)];
    const [y0, y1] = [Math.max(0, Math.floor(north / WIDE)), Math.min(ACROSS - 1, Math.floor(south / WIDE))];
    const wide = x1 - x0 + 1;
    if (wide * (y1 - y0 + 1) > MOST_TILES) return blank('outside');
    const answers: (Reading<Tile> | 'flat' | null)[] = [];
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const column = ((x % ACROSS) + ACROSS) % ACROSS;
        const kind = stock.value(column, y);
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
