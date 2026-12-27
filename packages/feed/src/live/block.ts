/** The square tiles under a view. */
import { WORLD, type Box } from '@av/pilot';

/** Tiles in rows from the north. Columns count on beyond the date line, and `tiles` have them as the server counts them. */
export interface Block {
  readonly left: number;
  readonly top: number;
  readonly wide: number;
  readonly tiles: readonly (readonly [x: number, y: number])[];
}
/** The tiles of a side length, in world units, that a box touches. Null if there are more than `most`. */
export function tilesUnder([x0, y0, x1, y1]: Box, side: number, most: number): Block | null {
  const across = Math.round(WORLD / side);
  const [left, wide] = [Math.floor(x0 / side), Math.floor(x1 / side) - Math.floor(x0 / side) + 1];
  const [top, low] = [y0, y1].map(y => Math.max(0, Math.min(across - 1, Math.floor(y / side)))) as [number, number];
  const count = wide * (low - top + 1);
  if (count > most) return null;
  const tileAt = (_: unknown, i: number) =>
    [(((left + (i % wide)) % across) + across) % across, top + Math.floor(i / wide)] as const;
  return { left, top, wide, tiles: Array.from({ length: count }, tileAt) };
}
