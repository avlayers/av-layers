import { describe, expect, it } from 'vitest';
import { crests, type Lattice } from './trace.ts';

const grid = (cols: number, rows: number, value: (i: number, j: number) => number): Lattice => ({
  cols,
  rows,
  v: Float64Array.from({ length: cols * rows }, (_, n) => value(n % cols, Math.floor(n / cols)))
});
describe('ridges of a grid', () => {
  it('follow the crest of a ridge', () => {
    const ridge = grid(40, 30, (i, j) => Math.exp(-(((j - 15 - 4 * Math.sin(i / 9)) / 2.2) ** 2)));
    const lines = crests(ridge, 0.5);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.length).toBeGreaterThan(28);
    for (const [x, y] of lines[0]!) expect(Math.abs(y - 15 - 4 * Math.sin(x / 9)), `${x}`).toBeLessThan(0.6);
  });
  it('can be closed', () => {
    const ring = grid(40, 40, (i, j) => Math.exp(-((Math.hypot(i - 20, j - 20) - 8) ** 2) / 2));
    const lines = crests(ring, 0.4);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.length).toBeGreaterThan(40);
  });
  it('are empty for a flat field and for a single peak', () => {
    expect(
      crests(
        grid(20, 20, () => 0),
        0.3
      )
    ).toEqual([]);
    expect(
      crests(
        grid(20, 20, (i, j) => (i === 10 && j === 10 ? 5 : 0)),
        0.3
      )
    ).toEqual([]);
  });
});
