/** A tile of the batch job with the updraft at slopes per unit of wind (apps/batch/src/ridge/README.md). */
import { latLon, WORLD } from '@av/pilot';

export const ZOOM = 10;
/** Number of tiles around the world. */
export const ACROSS = 2 ** ZOOM;
/** Pixels per side of a tile, and of its two coarser planes. */
export const SIDE = 512;
const RELIEF_SIDE = 128;
const STEEP_SIDE = 32;
/** Size of the header, bytes. */
const TILE_HEAD = 64;
const INDEX_HEAD = 32;

/** The values at a place. */
export interface Face {
  /** Updraft 50 m above the ground in a wind of 1 m/s to the east, and in one to the north, m/s. */
  readonly east: number;
  readonly north: number;
  /** Difference between the highest and the lowest ground around the place, m. */
  readonly relief: number;
  /** Share of steep terrain around the place, 0 to 1. */
  readonly steep: number;
}
/** The slopes of one tile. */
export type Tile = (column: number, row: number) => Face;

const isMarked = (bytes: Uint8Array, mark: string, zoom: number): boolean =>
  String.fromCharCode(...bytes.subarray(0, mark.length)) === mark && zoom === ZOOM;
async function unpack(bytes: Uint8Array<ArrayBuffer>, head: number, size: number): Promise<Uint8Array> {
  const stream = new Blob([bytes.subarray(head)]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  if (raw.length !== size) throw new Error('A ridge file has the wrong size');
  return raw;
}
/** Decodes a plane. Each byte is the difference from the sum of the left and the upper value minus the value between them. */
function planeOf(raw: Uint8Array, start: number, side: number): Uint8Array<ArrayBuffer> {
  const plane = raw.slice(start, start + side * side);
  for (let i = 0; i < plane.length; i++) {
    const isFirst = i % side === 0;
    const left = isFirst ? 0 : plane[i - 1]!;
    const above = plane[i - side] ?? 0;
    const between = isFirst ? 0 : (plane[i - side - 1] ?? 0);
    plane[i] = plane[i]! + left + above - between;
  }
  return plane;
}

export async function readTile(bytes: Uint8Array<ArrayBuffer>, x: number, y: number): Promise<Tile> {
  const head = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numberAt = (at: number): number => head.getUint16(at, true);
  if (!isMarked(bytes, 'AVRG\u0002', bytes[17]!) || numberAt(18) !== x || numberAt(20) !== y)
    throw new Error('The server sent another ridge tile');
  const step = numberAt(23) / 10_000;
  /* heights have fine steps up to a limit, and coarse steps above it */
  const [fine, knee, coarse] = [numberAt(25), numberAt(27), numberAt(29)];
  const square = SIDE ** 2;
  const raw = await unpack(bytes, TILE_HEAD, 2 * square + RELIEF_SIDE ** 2 + STEEP_SIDE ** 2);
  const east = new Int8Array(planeOf(raw, 0, SIDE).buffer);
  const north = new Int8Array(planeOf(raw, square, SIDE).buffer);
  const relief = planeOf(raw, 2 * square, RELIEF_SIDE);
  const steep = planeOf(raw, 2 * square + RELIEF_SIDE ** 2, STEEP_SIDE);
  return (column, row) => {
    const at = row * SIDE + column;
    const height = relief[(row >> 2) * RELIEF_SIDE + (column >> 2)]! * fine;
    return {
      east: east[at]! * step,
      north: north[at]! * step,
      relief: height <= knee ? height : knee + ((height - knee) / fine) * coarse,
      steep: steep[(row >> 4) * STEEP_SIDE + (column >> 4)]! / 255
    };
  };
}

/** Greatest latitude of the data. A missing tile beyond it is unknown; below it is sea. */
const POLAR = 70;
const isPolar = (y: number): boolean => Math.abs(latLon([0, ((y + 0.5) * WORLD) / ACROSS]).lat) > POLAR;
/** The state of the tile at a place, with the reason if there is none. */
export type TileIndex = (x: number, y: number) => 'stored' | 'flat' | 'unknown';
export async function readIndex(bytes: Uint8Array<ArrayBuffer>): Promise<TileIndex> {
  if (!isMarked(bytes, 'AVRM\u0001', bytes[17]!)) throw new Error('Not the list of ridge tiles');
  const plane = ACROSS ** 2 / 8;
  const bits = await unpack(bytes, INDEX_HEAD, 2 * plane);
  /* first the bits for calculated tiles, then those for tiles with slopes */
  const isSet = (start: number, x: number, y: number): boolean =>
    ((bits[start + ((y * ACROSS + x) >> 3)]! >> (x & 7)) & 1) === 1;
  return (x, y) => {
    if (isSet(plane, x, y)) return 'stored';
    return isSet(0, x, y) || !isPolar(y) ? 'flat' : 'unknown';
  };
}
