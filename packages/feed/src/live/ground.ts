/** The shape of the land, from the same height tiles the map shades its hills with. */
import { metresPerUnit, WORLD, type Relief } from '@av/pilot';
import type { Box } from '../feed.ts';
import { blank, LOADING, ready, type Reading } from '../reading.ts';
import type { Asks } from './asks.ts';

/** Heights in whole metres, row by row from the north, or null for a picture that is broken. */
export type ReadHeights = (picture: Blob) => Promise<Int16Array | null>;
export const TILE = 512;
const COARSEST = 2;
const FINEST = 12;
const MOST_TILES = 20;
const KEPT_TILES = 48;
const SEA = new Int16Array(TILE * TILE);

/** The coarsest tiles whose pixels are no more than `cell` metres wide, and which of them a box needs. */
export function tilesFor(
  [x0, y0, x1, y1]: Box,
  cell: number
): { readonly zoom: number; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number } {
  const metres = metresPerUnit((y0 + y1) / 2);
  for (
    let zoom = Math.max(COARSEST, Math.min(FINEST, Math.ceil(Math.log2((WORLD * metres) / (TILE * cell)))));
    ;
    zoom--
  ) {
    const size = WORLD / 2 ** zoom;
    const last = 2 ** zoom - 1;
    const pixel = size / TILE;
    const row = (y: number) => Math.max(0, Math.min(last, Math.floor(y / size)));
    const tiles = {
      zoom,
      x0: Math.floor((x0 - pixel) / size),
      y0: row(y0 - pixel),
      x1: Math.floor((x1 + pixel) / size),
      y1: row(y1 + pixel)
    };
    if (zoom <= COARSEST || (tiles.x1 - tiles.x0 + 1) * (tiles.y1 - tiles.y0 + 1) <= MOST_TILES) return tiles;
  }
}

export function createGround(
  asks: Asks,
  url: (z: number, x: number, y: number) => string,
  read: ReadHeights,
  fetchImpl: typeof fetch
) {
  const tile = (z: number, x: number, y: number): Reading<Int16Array> =>
    asks.ask(
      'ground',
      `${z}/${x}/${y}`,
      async signal => {
        const answer = await fetchImpl(url(z, x, y), { signal });
        /* the open sea has no tiles */
        if (answer.status === 404 || answer.status === 204) return SEA;
        if (!answer.ok) throw new Error(`ground ${answer.status}`);
        return (await read(await answer.blob())) ?? blank('failed');
      },
      { most: KEPT_TILES }
    );
  const made = new Map<string, Relief>();
  return (view: Box, cell: number): Reading<Relief> => {
    const { zoom, x0, y0, x1, y1 } = tilesFor(view, cell);
    const key = [zoom, x0, y0, x1, y1].join();
    const held = made.get(key);
    if (held) {
      made.delete(key);
      made.set(key, held);
      return ready(held);
    }
    const across = 2 ** zoom;
    const wide = x1 - x0 + 1;
    const high = y1 - y0 + 1;
    const parts: (Int16Array | null)[] = [];
    let open = false;
    let wrong: Reading<never> | null = null;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const one = tile(zoom, ((x % across) + across) % across, y);
        open ||= one.state === 'loading';
        if (one.state === 'blank') wrong = one;
        parts.push(one.state === 'ready' ? one.value : null);
      }
    if (open) return LOADING;
    if (wrong && parts.every(part => !part)) return wrong;
    const pixel = WORLD / across / TILE;
    const cols = wide * TILE;
    const rows = high * TILE;
    const height = (i: number, j: number): number | null => {
      if (i < 0 || j < 0 || i >= cols || j >= rows) return null;
      const part = parts[(j >> 9) * wide + (i >> 9)];
      return part ? part[(j & 511) * TILE + (i & 511)]! : null;
    };
    const relief: Relief = {
      at(x, y) {
        const u = x / pixel - x0 * TILE - 0.5;
        const v = y / pixel - y0 * TILE - 0.5;
        const i = Math.floor(u);
        const j = Math.floor(v);
        const a = u - i;
        const b = v - j;
        const p = height(i, j);
        const q = height(i + 1, j);
        const r = height(i, j + 1);
        const s = height(i + 1, j + 1);
        return p === null || q === null || r === null || s === null
          ? (p ?? q ?? r ?? s)
          : (p * (1 - a) + q * a) * (1 - b) + (r * (1 - a) + s * a) * b;
      }
    };
    /* a piece that did not load is asked for again after a retry, so only a whole one is kept */
    if (!wrong) {
      if (made.size > 10) made.delete(made.keys().next().value!);
      made.set(key, relief);
    }
    return ready(relief);
  };
}

/** Terrarium pictures: red counts 256 metres, green single metres, from −32,768 up. */
export function heightsOf(rgba: ArrayLike<number>): Int16Array {
  const out = new Int16Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) {
    const metres = rgba[i * 4]! * 256 + rgba[i * 4 + 1]! - 32_768;
    out[i] = metres < -500 ? 0 : metres;
  }
  return out;
}
export const readPicture: ReadHeights = async picture => {
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(picture, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'InvalidStateError') return null;
    throw error;
  }
  try {
    if (image.width !== TILE || image.height !== TILE) return null;
    const canvas =
      typeof OffscreenCanvas === 'undefined'
        ? Object.assign(document.createElement('canvas'), { width: TILE, height: TILE })
        : new OffscreenCanvas(TILE, TILE);
    const paper = canvas.getContext('2d', { willReadFrequently: true }) as
      CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!paper) throw new Error('No canvas');
    paper.drawImage(image, 0, 0);
    return heightsOf(paper.getImageData(0, 0, TILE, TILE).data);
  } finally {
    image.close();
  }
};
