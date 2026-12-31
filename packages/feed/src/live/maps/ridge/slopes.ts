/** The slopes of the terrain in a view, from tiles that do not depend on the weather. */
import { Cache } from '@av/air/cache';
import { metresPerUnit, type Box } from '@av/pilot';
import { blank, lackOf, LOADING, ready, valueOf, worstLack, type Reading } from '../../../reading.ts';
import { tilesUnder } from '../../block.ts';
import type { RequestCache } from '../../requests.ts';
import { readIndex, readTile, SIDE, WIDE, ZOOM, type Face, type Tile, type TileIndex } from './tile.ts';

/** The files of the batch job, the same as in v1. */
export const RELEASE = 'ridge-v2-fa356a37-20261219T0000Z';
/** Greatest number of tiles of a view. A large screen needs 35 for the area that a phone shows with 15. */
const MAX_TILES = 36;
const KEPT_TILES = 48;

/** Pixels per world unit. */
export const PIXELS = SIDE / WIDE;
/** Side of a cell, px. The rise of the ground is the mean of a cell. */
export const CELL = 2;
/** Size of a pixel in the row of tiles at `y`, m. */
export const pixelMetres = (y: number): number => metresPerUnit((Math.floor(y / WIDE) + 0.5) * WIDE) / PIXELS;

/** `flat` is flat land and sea, null is not known. */
type Known<T> = T | 'flat' | null;
export interface Slopes {
  /** The slope at a place, in world units. */
  at(x: number, y: number): Known<Face>;
  /** Rise of the ground per metre in a direction, in a cell of the grid of all cells; NaN if it is not known. */
  rise(column: number, row: number, east: number, north: number): number;
}
/** @internal */
export function slopesOf(tileAt: (x: number, y: number) => Known<Tile>): Slopes {
  return {
    at(x, y) {
      const [i, j] = [Math.floor(x / WIDE), Math.floor(y / WIDE)];
      const tile = tileAt(i, j);
      if (!tile || tile === 'flat') return tile;
      return tile.faceAt(Math.floor((x - i * WIDE) * PIXELS), Math.floor((y - j * WIDE) * PIXELS));
    },
    rise(column, row, east, north) {
      const [px, py] = [column * CELL, row * CELL];
      const [i, j] = [Math.floor(px / SIDE), Math.floor(py / SIDE)];
      const tile = tileAt(i, j);
      if (!tile) return NaN;
      return tile === 'flat' ? 0 : tile.slopeAt(px - i * SIDE, py - j * SIDE, east, north);
    }
  };
}

interface SlopesOptions {
  readonly requests: RequestCache;
  /** Address of the forecast API. */
  readonly base: string;
  readonly fetchImpl: typeof fetch;
}
export type SlopesOver = (box: Box) => Reading<Slopes>;
export function createSlopes({ requests, base, fetchImpl }: SlopesOptions): SlopesOver {
  const load = async (file: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> => {
    const answer = await fetchImpl(`${base}/v1/terrain/ridge/${RELEASE}/${file}`, { signal });
    if (!answer.ok) {
      void answer.body?.cancel().catch(() => {});
      throw new Error(`ridge ${answer.status}`);
    }
    return new Uint8Array(await answer.arrayBuffer());
  };
  const index = (): Reading<TileIndex> =>
    requests.read('ridges', '', async signal => readIndex(await load('manifest', signal)));
  const tile = (x: number, y: number): Reading<Tile> =>
    requests.read('ridge-tile', `${x},${y}`, async signal => readTile(await load(`${ZOOM}/${x}/${y}`, signal), x, y), {
      max: KEPT_TILES
    });
  /* two entries keep the view and both upwind blocks between two hours without holding many extra decoded tiles */
  const kept = new Cache<string, Slopes>(2);
  return box => {
    const block = tilesUnder(box, WIDE, MAX_TILES);
    if (!block) return blank('outside');
    const catalogue = index();
    if (catalogue.state !== 'ready') return catalogue;
    const { left, top, wide } = block;
    const answers = block.tiles.map(([x, y]): Known<Reading<Tile>> => {
      const kind = catalogue.value(x, y);
      if (kind === 'stored') return tile(x, y);
      return kind === 'flat' ? 'flat' : null;
    });
    const requested = answers.filter(answer => answer !== 'flat' && answer !== null);
    if (requested.some(({ state }) => state === 'loading')) return LOADING;
    const tiles = answers.map(answer => (answer === 'flat' || !answer ? answer : valueOf(answer)));
    const slopes = kept.of(
      `${left},${top},${wide},${tiles.length}`,
      () => slopesOf((x, y) => (x < left || x >= left + wide ? null : (tiles[(y - top) * wide + x - left] ?? null))),
      tiles
    );
    return ready(slopes, worstLack(requested.map(lackOf)));
  };
}
