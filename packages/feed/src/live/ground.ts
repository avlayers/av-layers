/** Terrain heights, from the same tiles as the shading of the map. */
import { metresPerUnit, WORLD, type Box, type Relief } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { mix4 } from '@av/sky/math';
import { blank, lackOf, LOADING, mapReading, ready, valueOf, worstLack, type Reading } from '../reading.ts';
import { isMissedTerrain, NoResponse } from './network.ts';
import { createPairCache } from './paircache.ts';
import type { RequestCache } from './requests.ts';

/** Heights in metres, row by row from the north; null for a broken picture. */
export type ReadHeights = (picture: Blob) => Promise<Int16Array | null>;
export const TILE = 512;
const COARSEST = 2;
const FINEST = 12;
const MAX_TILES = 20;
const KEPT_TILES = 48;
const SEA = new Int16Array(TILE * TILE);
/** The tile does not exist: open sea, or the server has only coarser ones. All of the coarsest ones exist. */
const NONE = new Int16Array(0);
/** Land from a tile that is coarser by more zoom levels is too rough for the height of a launch. */
const MAX_COARSER = 3;
const QUARTERS = [{}, {}, {}, {}] as const;

/** A block of tiles, corners included. */
interface Tiles {
  readonly zoom: number;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}
/** The coarsest tiles with pixels of at most `cell` metres, and the ones that a box needs. */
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
    if (zoom <= COARSEST || (tiles.x1 - tiles.x0 + 1) * (tiles.y1 - tiles.y0 + 1) <= MAX_TILES) return tiles;
  }
}

/** A quarter of a tile as a tile. `right` and `down` are 0 or 1. */
function quarterOf(tile: Int16Array, right: number, down: number): Int16Array {
  const half = TILE / 2;
  const [left, top] = [right * half, down * half];
  const rows = Array.from({ length: half }, (_, j) =>
    tile.subarray((top + j) * TILE + left, (top + j) * TILE + left + half)
  );
  if (rows.every(row => row.every(height => height === 0))) return SEA;
  const out = new Int16Array(TILE * TILE);
  const cached = (v: number): number => Math.max(0, Math.min(TILE - 1, v));
  for (let j = 0; j < TILE; j++)
    for (let i = 0; i < TILE; i++) {
      const [u, v] = [cached(left + i / 2 - 0.25), cached(top + j / 2 - 0.25)];
      const [column, row] = [Math.floor(u), Math.floor(v)];
      const at = (east: number, south: number): number => tile[cached(row + south) * TILE + cached(column + east)]!;
      out[j * TILE + i] = Math.round(mix4(at(0, 0), at(1, 0), at(0, 1), at(1, 1), u - column, v - row));
    }
  return out;
}

/** Heights of a tile; null while it is loading. */
type Part = Int16Array | null;
/** Joined tiles, row by row from the north. Missing tiles have no heights. */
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
      const p = height(i, j);
      const q = height(i + 1, j);
      const r = height(i, j + 1);
      const s = height(i + 1, j + 1);
      return p === null || q === null || r === null || s === null ? (p ?? q ?? r ?? s) : mix4(p, q, r, s, u - i, v - j);
    }
  };
}

export function createGround(
  requests: RequestCache,
  url: (z: number, x: number, y: number) => string,
  read: ReadHeights,
  fetchImpl: typeof fetch
) {
  const once = createPairCache();
  const load = async (path: string, z: number, signal: AbortSignal, publish: (value: Int16Array) => void) => {
    const answer = await fetchImpl(path, { signal });
    if (isMissedTerrain(answer)) {
      /* coarser ones until the server answers */
      publish(NONE);
      throw new NoResponse('Terrain not on the phone');
    }
    if (z > COARSEST && (answer.status === 404 || answer.status === 204)) return NONE;
    if (!answer.ok || answer.status === 204) throw new Error(`ground ${answer.status}`);
    return (await read(await answer.blob())) ?? blank('failed');
  };
  const served = (z: number, x: number, y: number): Reading<Int16Array> => {
    const path = url(z, x, y);
    return requests.read<Int16Array>('ground', path, (signal, publish) => load(path, z, signal, publish), {
      max: KEPT_TILES
    });
  };
  /** The part of a tile that a finer one covers, which is `levels` zoom levels deeper at `x` and `y`. */
  const cutOut = (coarse: Int16Array, levels: number, x: number, y: number): Int16Array => {
    let part = coarse;
    for (let level = levels - 1; level >= 0 && part !== SEA; level--) {
      const [above, right, down] = [part, (x >> level) & 1, (y >> level) & 1];
      part = once(above, QUARTERS[down * 2 + right]!, () => quarterOf(above, right, down));
    }
    return part;
  };
  /** A tile that does not exist is cut out of the finest coarser one. */
  const tile = (z: number, x: number, y: number): Reading<Int16Array> => {
    for (let coarser = 0; coarser <= z - COARSEST; coarser++) {
      const own = served(z - coarser, x >> coarser, y >> coarser);
      const heights = valueOf(own);
      if (heights === NONE) continue;
      const part = heights && cutOut(heights, coarser, x, y);
      return coarser > MAX_COARSER && part && part !== SEA ? blank('failed') : mapReading(own, () => part!);
    }
    return blank('failed');
  };
  /* returns the same relief for the same tiles, so results that depend on it stay valid */
  const reliefs = new Cache<string, Relief>(8);
  const reliefIn = (parts: readonly Part[], tiles: Tiles): Relief =>
    reliefs.of(Object.values(tiles).join(), () => reliefOf(parts, tiles), parts);
  /** Heights in a box, once all tiles are loaded or have failed. Failed ones are gaps. */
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
    return ready(reliefIn(answers.map(valueOf), tiles), lack);
  };
}

/** Terrarium tiles: red counts 256 m, green 1 m, from −32,768 m. */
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
