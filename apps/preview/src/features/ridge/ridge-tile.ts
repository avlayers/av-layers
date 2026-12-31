/** Decodes the terrain manifest and response tiles for Ridge (apps/batch/src/ridge/README.md). */
import { MERCATOR_WORLD_M } from '@av/contracts/geometry';
import { LEE_MAX_M, leeMargin, TILE_PX } from './ridge-rules';
import { RIDGE_BUILD, RIDGE_MAX_ZOOM } from './ridge-release';
import type { RidgeWind } from './ridge-render';

export const RIDGE_SIZE = 512, RIDGE_ZOOM = 10;
const N10 = 2 ** RIDGE_ZOOM, N11 = 2 ** RIDGE_MAX_ZOOM;
/** Ground spacing of the stored response at the centre of a z10 tile row. */
export const ridgeMetres = (row: number) => MERCATOR_WORLD_M / (N10 * RIDGE_SIZE * Math.cosh(Math.PI * (1 - 2 * (row + 0.5) / N10)));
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

function matchesRelease(bytes: Uint8Array, view: DataView, detail: boolean) {
  return String.fromCharCode(...bytes.subarray(5, 13)) === (detail ? 'ridge-v3' : 'ridge-v2') && view.getUint32(13) === Number.parseInt(RIDGE_BUILD.slice(9, 17), 16);
}

export async function readRidgeManifest(bytes: Uint8Array, detail = false): Promise<RidgeManifest> {
  const zoom = detail ? RIDGE_MAX_ZOOM : RIDGE_ZOOM, side = 2 ** zoom;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 32 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'AVRM' || bytes[4] !== 1
    || bytes[17] !== zoom || view.getUint16(18, true) !== side || !matchesRelease(bytes, view, detail)) throw new Error('Not a ridge manifest');
  const half = side * side / 8, raw = await inflate(bytes, 32, 2 * half);
  return { built: raw.subarray(0, half), stored: raw.subarray(half) };
}

const bit = (plane: Uint8Array, x: number, y: number, side = N10) => (plane[(y * side + x) >> 3]! >> (x & 7)) & 1;

export function hasDetail(index: RidgeManifest, x: number, y: number) {
  return x >= 0 && y >= 0 && x < N11 && y < N11 && !!bit(index.built, x, y, N11) && !!bit(index.stored, x, y, N11);
}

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

export interface RidgeDetail {
  readonly x: number; readonly y: number;
  /** w/U per plane pixel in `step`s, for east then north wind. */
  readonly east: Int8Array; readonly north: Int8Array; readonly step: number;
}

export interface RidgeTile extends RidgeDetail {
  readonly relief: Float32Array;
  readonly rix: Float32Array;
}

type Address = Pick<RidgeDetail, 'x' | 'y'>;

function header(bytes: Uint8Array, expected: Address | undefined, detail: boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < HEADER_BYTES || view.getUint32(0, true) !== MAGIC || bytes[4] !== (detail ? 3 : FORMAT)
    || bytes[22] !== (detail ? 2 : SIDES.length) || !matchesRelease(bytes, view, detail)) throw new Error('Not a ridge tile');
  const x = view.getUint16(18, true), y = view.getUint16(20, true), step = view.getUint16(23, true) / 10_000;
  const zoom = detail ? RIDGE_MAX_ZOOM : RIDGE_ZOOM;
  if (bytes[17] !== zoom || x >= 2 ** zoom || y >= 2 ** zoom || (expected && (x !== expected.x || y !== expected.y))) throw new Error('Invalid ridge tile address');
  return { view, x, y, step };
}

function responses(raw: Uint8Array, x: number, y: number, step: number): RidgeDetail {
  const east = unpredict(raw, RIDGE_SIZE), north = unpredict(raw.subarray(RIDGE_SIZE ** 2), RIDGE_SIZE);
  return { x, y, step, east: new Int8Array(east.buffer), north: new Int8Array(north.buffer) };
}

const RESPONSE_BYTES = 2 * RIDGE_SIZE ** 2;

export async function decodeDetail(bytes: Uint8Array, expected: Address): Promise<RidgeDetail> {
  const { x, y, step } = header(bytes, expected, true);
  if (step !== 0.01 || bytes.subarray(25, HEADER_BYTES).some(Boolean)) throw new Error('Invalid ridge tile steps');
  return responses(await inflate(bytes, HEADER_BYTES, RESPONSE_BYTES), x, y, step);
}

export async function decodeRidgeTile(bytes: Uint8Array, expected?: Address): Promise<RidgeTile> {
  const { view, x, y, step } = header(bytes, expected, false);
  const fine = view.getUint16(25, true), knee = view.getUint16(27, true), coarse = view.getUint16(29, true);
  const kneeCode = knee / fine;
  if (!step || !fine || !coarse || !knee || !Number.isInteger(kneeCode) || kneeCode > 254) throw new Error('Invalid ridge tile steps');
  const raw = await inflate(bytes, HEADER_BYTES, PLANE_BYTES);
  const relief = unpredict(raw.subarray(RESPONSE_BYTES), SIDES[2]);
  const rix = unpredict(raw.subarray(RESPONSE_BYTES + relief.length), SIDES[3]);
  return {
    ...responses(raw, x, y, step),
    relief: Float32Array.from(relief, c => c <= kneeCode ? c * fine : knee + (c - kneeCode) * coarse),
    rix: Float32Array.from(rix, c => c / 255)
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
