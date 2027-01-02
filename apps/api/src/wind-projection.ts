import type { Grid } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { FINE_CELL, FINE_CELL_OUTPUT, WIND_FINE_TILE_SIZE, WIND_TOL, WIND_HEADER_BYTES, WIND_HEIGHTS, WIND_LEVEL_BYTES, WIND_VECTOR_BYTES, decodeLift, decodeTileMask, topWindRatio, validLiftFlags, windColumnBytes, windLayout, windSlot, type WindFrame } from '@av/contracts/wind-data';
import { decodePackedWindChunk } from '@av/records/wind';
import { fail } from './problem';

/** A private response buffer. Never rewrite the shared range bytes. */
function checked(chunk: Uint8Array) {
  try { return decodePackedWindChunk(chunk); }
  catch { return fail(503, 'publication-invalid', 'Invalid wind columns'); }
}

export function projectSurface(chunk: Uint8Array): Uint8Array {
  const { count, levels, view } = checked(chunk);
  view.setUint16(6, 0, true);
  let to = WIND_HEADER_BYTES;
  for (let i = 0; i < count; i++, to += WIND_VECTOR_BYTES) {
    const from = WIND_HEADER_BYTES + i * windColumnBytes(levels);
    chunk.copyWithin(to, from, from + WIND_VECTOR_BYTES);
  }
  return chunk.subarray(0, to);
}

const SIDE = WIND_FINE_TILE_SIZE;
const CELLS = SIDE ** 2;

/**
 * For a wind column, consider the whole stencil of possible fine donors. TOL may use the
 * surface alone, a common MSL height, or both AGL heights around a cloud-limited top.
 * Outside this single authenticated fine tile or with unknown donors, keep every level.
 */
function ceiling(bytes: Uint8Array, x: number, y: number, radius: number): number {
  if (x < radius || x + radius >= SIDE || y < radius || y + radius >= SIDE) return Infinity;
  let ground = -Infinity, lift = -Infinity, depth = -Infinity, risingGround = -Infinity, risingLift = -Infinity;
  for (let j = y - radius; j <= y + radius; j++) for (let i = x - radius; i <= x + radius; i++) {
    const k = j * SIDE + i;
    const flags = bytes[FINE_CELL.mslFlags * CELLS + k]!;
    if (bytes[FINE_CELL.packed * CELLS + k] !== FINE_CELL_OUTPUT || !validLiftFlags(flags) || (flags & STATUS_MASK) >= STATUS_UNAVAILABLE) return Infinity;
    const terrain = (bytes[k]! | bytes[CELLS + k]! << 8) << 16 >> 16;
    const top = FINE_CELL.liftMsl * CELLS + k;
    const msl = decodeLift(bytes[top]! | bytes[top + CELLS]! << 8);
    if ((flags & STATUS_MASK) !== STATUS_NO_LIFT) {
      risingGround = Math.max(risingGround, terrain);
      risingLift = Math.max(risingLift, msl);
    }
    lift = Math.max(lift, msl);
    ground = Math.max(ground, terrain);
    depth = Math.max(depth, msl - terrain);
  }
  if (risingLift === -Infinity) return -Infinity;
  // Native lift reduction selects surface when no-lift weight exceeds 1/2.
  // Every upper-air sample has at least half its weight on rising donors.
  ground = (ground + risingGround) / 2;
  lift = (lift + risingLift) / 2;
  // Lift and terrain use the same bilinear weights on these complete donors. Their
  // difference cannot exceed the deepest donor. Preserve both AGL brackets up to
  // that depth as well as the highest dry MSL target. Leave 1 m for rounding.
  let high = Math.max(lift, ground + WIND_HEIGHTS[0]);
  for (let i = 1; i < WIND_HEIGHTS.length; i++) {
    const lo = WIND_HEIGHTS[i - 1]!, hi = WIND_HEIGHTS[i]!;
    if (depth + 1 < lo) break;
    high = Math.max(high, Math.min(ground + hi, lift + hi - lo));
  }
  return high + 1;
}

interface TopWind {
  fineSlot: number;
  apply(chunk: Uint8Array, fine: Uint8Array, product?: string): void;
}

/** Map the compact wind slot back to its aligned fine tile. Without a safe plan use the full columns. */
export function planTopWind(native: Grid, fine: Grid, frame: Pick<WindFrame, 'tileSize' | 'windMask' | 'fineMask'>): (slot: number) => TopWind | undefined {
  const size = frame.tileSize, ratio = topWindRatio(native, fine);
  if (!ratio || SIDE % (size * ratio)) return () => undefined;
  const mask = decodeTileMask(frame.windMask, windLayout(native.width, native.height, size).total);
  const fineMask = decodeTileMask(frame.fineMask, windLayout(fine.width, fine.height, SIDE).total);
  const across = Math.ceil(native.width / size);
  const tiles = mask && new Uint32Array(mask.count);
  if (tiles && mask) for (let i = 0, slot = 0; i < mask.total; i++) if (mask.slot(i) !== -1) tiles[slot++] = i;
  return slot => {
    const tile = tiles ? tiles[slot] : slot;
    if (tile === undefined) return;
    const column = tile % across * size * ratio, row = Math.floor(tile / across) * size * ratio;
    if (column >= fine.width || row >= fine.height) return;
    const fineSlot = windSlot(fine, SIDE, fineMask, { row, column });
    if (fineSlot < 0) return;
    return {
      fineSlot,
      apply(chunk, bytes, product = WIND_TOL) {
        const [left, right, top, bottom] = product === WIND_TOL ? [0, 3, 0, 3] : product.slice(-4).split('').map(Number);
        const { count, levels, view } = checked(chunk);
        if (count !== size ** 2) fail(503, 'publication-invalid', 'Invalid wind tile size');
        for (let i = 0; i < count; i++) {
          const start = WIND_HEADER_BYTES + i * windColumnBytes(levels);
          if (chunk[start + WIND_VECTOR_BYTES - 1] === STATUS_OUTSIDE) continue;
          const x = i % size, y = Math.floor(i / size);
          const qx = Math.floor(4 * x / size), qy = Math.floor(4 * y / size);
          // Surface is complete, even in quarters with no upper-air donors.
          const outside = qx < left! || qx > right! || qy < top! || qy > bottom!;
          const max = outside ? -Infinity : ceiling(bytes, column % SIDE + x * ratio, row % SIDE + y * ratio, ratio);
          if (max === Infinity) continue;
          const end = start + windColumnBytes(levels);
          let pos = start + WIND_VECTOR_BYTES;
          if (max !== -Infinity) {
            // Keep the first two valid levels for underground detection and the
            // first valid level above the bound, without closing missing gaps.
            let valid = 0;
            while (pos < end) {
              pos += WIND_LEVEL_BYTES;
              if (chunk[pos - 1] === STATUS_VALID && ++valid >= 2 && view.getFloat32(pos - WIND_LEVEL_BYTES, true) > max) break;
            }
          }
          chunk.fill(0, pos, end);
          for (let j = pos + WIND_LEVEL_BYTES - 1; j < end; j += WIND_LEVEL_BYTES) chunk[j] = STATUS_UNAVAILABLE;
        }
      }
    };
  };
}
