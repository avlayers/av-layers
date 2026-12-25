/** Files of the ridge layer as the batch writes them (apps/batch/src/ridge/README.md), for tests. */
import { deflateRawSync } from 'node:zlib';
import { ACROSS, SIDE, ZOOM, type Face } from '../src/live/maps/ridge/tile.ts';

const packed = (head: Uint8Array, raw: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array([...head, ...deflateRawSync(raw)]);
const mark = (bytes: Uint8Array, text: string): void => {
  bytes.set([...text].map(letter => letter.charCodeAt(0)));
};
/** What each byte adds to its neighbours. */
function residual(side: number, codeAt: (column: number, row: number) => number): Uint8Array {
  const code = (column: number, row: number): number => (column < 0 || row < 0 ? 0 : codeAt(column, row));
  return Uint8Array.from({ length: side * side }, (_, i) => {
    const [column, row] = [i % side, Math.floor(i / side)];
    return code(column, row) - code(column - 1, row) - code(column, row - 1) + code(column - 1, row - 1);
  });
}
const STEP = 0.01;
/** Heights go up in fine steps to the knee, and in coarse ones over it, m. */
const [FINE, KNEE, COARSE] = [2, 254, 16];
const reliefCode = (metres: number): number =>
  metres <= KNEE ? metres / FINE : KNEE / FINE + Math.round((metres - KNEE) / COARSE);
/** A tile with the face `faceAt` gives for each pixel. */
export function ridgeTile(x: number, y: number, faceAt: (column: number, row: number) => Face) {
  const head = new Uint8Array(64);
  mark(head, 'AVRG\u0002');
  head[17] = ZOOM;
  const view = new DataView(head.buffer);
  const numbers = { 18: x, 20: y, 23: STEP * 10_000, 25: FINE, 27: KNEE, 29: COARSE };
  for (const [at, value] of Object.entries(numbers)) view.setUint16(Number(at), value, true);
  const planes = [
    residual(SIDE, (column, row) => Math.round(faceAt(column, row).east / STEP)),
    residual(SIDE, (column, row) => Math.round(faceAt(column, row).north / STEP)),
    residual(128, (column, row) => reliefCode(faceAt(column * 4, row * 4).relief)),
    residual(32, (column, row) => Math.round(faceAt(column * 16, row * 16).steep * 255))
  ];
  return packed(head, new Uint8Array(planes.flatMap(plane => [...plane])));
}
/** The list of tiles: those that were worked out, and those with slopes in them. */
export function ridgeIndex(worked: (x: number, y: number) => boolean, stored: (x: number, y: number) => boolean) {
  const head = new Uint8Array(32);
  mark(head, 'AVRM\u0001');
  head[17] = ZOOM;
  const plane = ACROSS ** 2 / 8;
  const bits = new Uint8Array(2 * plane);
  for (let y = 0; y < ACROSS; y++)
    for (let x = 0; x < ACROSS; x++) {
      const [at, bit] = [(y * ACROSS + x) >> 3, 1 << (x & 7)];
      if (worked(x, y)) bits[at]! |= bit;
      if (stored(x, y)) bits[plane + at]! |= bit;
    }
  return packed(head, bits);
}
