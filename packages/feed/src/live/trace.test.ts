import { describe, expect, it } from 'vitest';
import { crests, isolines, type Lattice } from './trace.ts';

const grid = (cols: number, rows: number, value: (i: number, j: number) => number): Lattice => ({
  cols,
  rows,
  v: Float64Array.from({ length: cols * rows }, (_, n) => value(n % cols, Math.floor(n / cols)))
});
describe('lines out of a grid', () => {
  it('follow one value all the way round', () => {
    const lines = isolines(
      grid(21, 21, (i, j) => Math.hypot(i - 10, j - 10)),
      6
    );
    expect(lines).toHaveLength(1);
    for (const [x, y] of lines[0]!) expect(Math.hypot(x - 10, y - 10)).toBeCloseTo(6, 1);
    expect(lines[0]![0]).toEqual(lines[0]!.at(-1));
  });
  it('run from edge to edge, one for each value', () => {
    const slope = grid(12, 6, i => i);
    for (const level of [2.5, 7.25]) {
      const [line, ...rest] = isolines(slope, level);
      expect(rest).toHaveLength(0);
      expect(line).toHaveLength(6);
      for (const [x] of line!) expect(x).toBeCloseTo(level, 6);
    }
  });
  it('keep a saddle apart', () => {
    expect(isolines({ cols: 2, rows: 2, v: [1, 0, 0, 1] }, 0.6)).toHaveLength(2);
  });
  it('leave out what is not known', () => {
    expect(
      isolines(
        grid(8, 8, (i, j) => (j > 3 ? NaN : i)),
        3.5
      )[0]
    ).toHaveLength(4);
  });
  it('follow the crest of a ridge, not its sides', () => {
    const ridge = grid(40, 30, (i, j) => Math.exp(-(((j - 15 - 4 * Math.sin(i / 9)) / 2.2) ** 2)));
    const lines = crests(ridge, 0.5);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.length).toBeGreaterThan(28);
    for (const [x, y] of lines[0]!) expect(Math.abs(y - 15 - 4 * Math.sin(x / 9)), `${x}`).toBeLessThan(0.6);
  });
  it('see nothing in flat air or a single spike', () => {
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
