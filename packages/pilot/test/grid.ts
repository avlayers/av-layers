/** A square of ground for tests of the glide and of the sunlight. */
import type { Ground } from '../src/index.ts';

/** Height at a position, m east and north of the middle. */
export type Height = (east: number, north: number) => number;
export function grid(n: number, size: number) {
  const mid = n >> 1;
  return {
    ground(height: Height): Ground {
      const at = (k: number) => height(((k % n) - mid) * size, (mid - Math.floor(k / n)) * size);
      return { n, cell: size, z: Float32Array.from({ length: n * n }, (_, k) => at(k)) };
    },
    /** The index of the cell at a position. */
    cell: (east: number, north: number): number => (mid - Math.round(north / size)) * n + mid + Math.round(east / size)
  };
}
