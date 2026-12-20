/** Decodes the terrain manifest and response tiles for Ridge (apps/batch/src/ridge/README.md). */
import { LEE_MAX_M, leeMargin, TILE_PX } from './ridge-rules';
import type { RidgeWind } from './ridge-render';

export const RIDGE_SIZE = 512, RIDGE_ZOOM = 10;
const N10 = 2 ** RIDGE_ZOOM;
/** Ground spacing of the stored response at the centre of a z10 tile row. */
export const ridgeMetres = (row: number) => 40_075_016.686 / (N10 * RIDGE_SIZE * Math.cosh(Math.PI * (1 - 2 * (row + 0.5) / N10)));
const HEADER_BYTES = 64, MAGIC = 0x47525641 /* 'AVRG' LE */, FORMAT = 2, SIDES = [512, 512, 128, 32] as const;
const PLANE_BYTES = SIDES.reduce((n, side) => n + side * side, 0);

async function inflate(bytes: Uint8Array, offset: number, size: number): Promise<Uint8Array> {
  // Limit each input chunk too: the inflater can expand it all before the reader gets control.
  const stream = new ReadableStream<BufferSource>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      const end = offset + 4096;
      controller.enqueue(bytes.subarray(offset, end) as BufferSource);
      offset = end;
    }
  }).pipeThrough(new DecompressionStream('deflate-raw'));
  const out = new Uint8Array(size), reader = stream.getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) { await reader.cancel(); throw new Error('Oversized ridge data'); }
    out.set(value, at);
    at += value.length;
  }
  if (at !== size) throw new Error('Truncated ridge data');
  return out;
}

interface RidgeManifest { readonly built: Uint8Array; readonly stored: Uint8Array }

export async function readRidgeManifest(bytes: Uint8Array): Promise<RidgeManifest> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 32 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'AVRM' || bytes[4] !== 1
    || bytes[17] !== RIDGE_ZOOM || view.getUint16(18, true) !== N10) throw new Error('Not a ridge manifest');
  const half = N10 * N10 / 8, raw = await inflate(bytes, 32, 2 * half);
  return { built: raw.subarray(0, half), stored: raw.subarray(half) };
}

const bit = (plane: Uint8Array, x: number, y: number) => (plane[(y * N10 + x) >> 3]! >> (x & 7)) & 1;

/** Response tiles under z/x/y plus the upwind margin. Keep columns unwrapped across the antimeridian. */
export function responseTiles(index: RidgeManifest, z: number, x: number, y: number, wind: Pick<RidgeWind, 'u' | 'v'>) {
  const side = TILE_PX * 2 ** (RIDGE_ZOOM - z), px0 = x * side, py0 = y * side;
  const pixelM = Math.min(ridgeMetres(py0 >> 9), ridgeMetres((py0 + side - 1) >> 9));
  const { west, east, south, north } = leeMargin(wind, LEE_MAX_M / pixelM);
  const tiles: { x: number; y: number; state: 'stored' | 'flat' | 'missing' }[] = [];
  const tx1 = Math.floor((px0 + side - 1 + east) / RIDGE_SIZE), ty1 = Math.min(N10 - 1, Math.floor((py0 + side - 1 + south) / RIDGE_SIZE));
  for (let ty = Math.max(0, Math.floor((py0 - north) / RIDGE_SIZE)); ty <= ty1; ty++) {
    for (let tx = Math.floor((px0 - west) / RIDGE_SIZE); tx <= tx1; tx++) {
      const wx = (tx + N10) % N10;
      tiles.push({ x: tx, y: ty, state: !bit(index.built, wx, ty) ? 'missing' : bit(index.stored, wx, ty) ? 'stored' : 'flat' });
    }
  }
  return tiles;
}

export interface RidgeTile {
  readonly x: number; readonly y: number;
  /** w/U per plane pixel in `step`s, for east then north wind. */
  readonly east: Int8Array; readonly north: Int8Array; readonly step: number;
  readonly relief: Float32Array;
  readonly rix: Float32Array;
}

export async function decodeRidgeTile(bytes: Uint8Array, expected?: { x: number; y: number }): Promise<RidgeTile> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < HEADER_BYTES || view.getUint32(0, true) !== MAGIC || view.getUint8(4) !== FORMAT || view.getUint8(22) !== SIDES.length) throw new Error('Not a ridge tile');
  // `ridge.HEADER`, packed little-endian: x and y at 18 and 20, plane count 22, w/U step × 10⁴ at 23, relief steps at 25–30.
  const x = view.getUint16(18, true), y = view.getUint16(20, true), step = view.getUint16(23, true) / 10_000;
  if (bytes[17] !== RIDGE_ZOOM || x >= N10 || y >= N10 || (expected && (x !== expected.x || y !== expected.y))) throw new Error('Invalid ridge tile address');
  const fine = view.getUint16(25, true), knee = view.getUint16(27, true), coarse = view.getUint16(29, true);
  const kneeCode = knee / fine;
  if (!step || !fine || !coarse || !knee || !Number.isInteger(kneeCode) || kneeCode > 254) throw new Error('Invalid ridge tile steps');
  const raw = await inflate(bytes, HEADER_BYTES, PLANE_BYTES);
  let at = 0;
  const planes = SIDES.map(side => { const plane = unpredict(raw.subarray(at, at + side * side), side); at += side * side; return plane; });
  return {
    x, y,
    east: new Int8Array(planes[0]!.buffer), north: new Int8Array(planes[1]!.buffer), step,
    relief: Float32Array.from(planes[2]!, c => c <= kneeCode ? c * fine : knee + (c - kneeCode) * coarse),
    rix: Float32Array.from(planes[3]!, c => c / 255)
  };
}

/** Inverts the left + up − upper-left prediction (mod 256), row by row. */
function unpredict(residual: Uint8Array, side: number): Uint8Array {
  const out = new Uint8Array(side * side);
  for (let r = 0; r < side; r++) {
    let left = 0, upLeft = 0;
    for (let c = 0; c < side; c++) {
      const up = r ? out[(r - 1) * side + c]! : 0, value = (residual[r * side + c]! + left + up - upLeft) & 255;
      out[r * side + c] = value; left = value; upLeft = up;
    }
  }
  return out;
}
