/**
 * Decodes a ridge response tile (format 2, apps/batch/src/ridge/README.md): rising air per 1 m/s of wind at 50 m as
 * east and north planes at 512², relief (m) at 128² and steepness (RIX share) at 32².
 */
export const RIDGE_SIZE = 512, RIDGE_ZOOM = 10;
const HEADER_BYTES = 64, MAGIC = 0x47525641 /* 'AVRG' LE */, FORMAT = 2, SIDES = [512, 512, 128, 32] as const;

export interface RidgeTile {
  readonly x: number; readonly y: number;
  /** w/U per plane pixel in `step`s, for east then north wind. */
  readonly east: Int8Array; readonly north: Int8Array; readonly step: number;
  readonly relief: Float32Array;
  readonly rix: Float32Array;
}

export async function decodeRidgeTile(bytes: Uint8Array): Promise<RidgeTile> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < HEADER_BYTES || view.getUint32(0, true) !== MAGIC || view.getUint8(4) !== FORMAT || view.getUint8(22) !== SIDES.length) throw new Error('Not a ridge tile');
  // `ridge.HEADER`, packed little-endian: x and y at 18 and 20, plane count 22, w/U step × 10⁴ at 23, relief steps at 25–30.
  const x = view.getUint16(18, true), y = view.getUint16(20, true), step = view.getUint16(23, true) / 10_000;
  const fine = view.getUint16(25, true), knee = view.getUint16(27, true), coarse = view.getUint16(29, true);
  const raw = new Uint8Array(await new Response(new Blob([bytes.subarray(HEADER_BYTES) as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  if (raw.length !== SIDES.reduce((n, side) => n + side * side, 0)) throw new Error('Ridge tile planes are truncated');
  let at = 0;
  const planes = SIDES.map(side => { const plane = unpredict(raw.subarray(at, at + side * side), side); at += side * side; return plane; });
  const kneeCode = knee / fine;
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
