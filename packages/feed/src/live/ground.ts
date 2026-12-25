/** The shape of the land, from the same height tiles the map shades its hills with. */
import { metresPerUnit, WORLD, type Box, type Relief } from '@av/pilot';
import { blank, lackOf, LOADING, ready, valueOf, worstLack, type Reading } from '../reading.ts';
import type { Asks } from './asks.ts';

/** Heights in whole metres, row by row from the north, or null for a picture that is broken. */
export type ReadHeights = (picture: Blob) => Promise<Int16Array | null>;
export const TILE = 512;
const COARSEST = 2;
const FINEST = 12;
const MOST_TILES = 20;
const KEPT_TILES = 48;
const KEPT_RELIEFS = 10;
const SEA = new Int16Array(TILE * TILE);

/** A block of tiles, its corners included. */
interface Tiles {
  readonly zoom: number;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
/** The coarsest tiles whose pixels are no more than `cell` metres wide, and which of them a box needs. */
export function tilesFor([x0, y0, x1, y1]: Box, cell: number): Tiles {
  const metres = metresPerUnit((y0 + y1) / 2);
  const finest = Math.min(FINEST, Math.ceil(Math.log2((WORLD * metres) / (TILE * cell))));
  for (let zoom = Math.max(COARSEST, finest); ; zoom--) {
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

/** Heights of one tile, or null while they are not here. */
type Part = Int16Array | null;
/** Tiles put together, row by row from the north. No height where a tile is missing. */
function reliefOf(parts: readonly Part[], { zoom, x0, y0, x1, y1 }: Tiles): Relief {
  const pixel = WORLD / 2 ** zoom / TILE;
  const wide = x1 - x0 + 1;
  const cols = wide * TILE;
  const rows = (y1 - y0 + 1) * TILE;
  const height = (i: number, j: number): number | null => {
    if (i < 0 || j < 0 || i >= cols || j >= rows) return null;
    const part = parts[(j >> 9) * wide + (i >> 9)];
    return part ? part[(j & 511) * TILE + (i & 511)]! : null;
  };
  return {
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
  /* the same relief for the same tiles, so whatever was worked out on it still counts */
  const made = new Map<string, { readonly parts: readonly Part[]; readonly relief: Relief }>();
  const keep = (parts: readonly Part[], tiles: Tiles): Relief => {
    const key = Object.values(tiles).join();
    const held = made.get(key);
    const isSame = held?.parts.every((part, i) => part === parts[i]);
    const relief = held && isSame ? held.relief : reliefOf(parts, tiles);
    made.delete(key);
    if (made.size >= KEPT_RELIEFS) made.delete(made.keys().next().value!);
    made.set(key, { parts, relief });
    return relief;
  };
  /** Heights over a box once every tile has answered; with a hole where one failed. */
  return (view: Box, cell: number): Reading<Relief> => {
    const tiles = tilesFor(view, cell);
    const { zoom, x0, y0, x1, y1 } = tiles;
    const across = 2 ** zoom;
    const answers: Reading<Int16Array>[] = [];
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) answers.push(tile(zoom, ((x % across) + across) % across, y));
    if (answers.some(({ state }) => state === 'loading')) return LOADING;
    const lack = worstLack(answers.map(lackOf));
    if (lack && !answers.some(({ state }) => state === 'ready')) return lack;
    return ready(keep(answers.map(valueOf), tiles), lack);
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
