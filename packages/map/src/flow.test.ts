import { expect, it } from 'vitest';
import { Flow, type FlowPen } from './flow.ts';

/** A canvas that logs the ends of lines. */
function pen() {
  const lines: number[][] = [];
  let from: readonly [number, number] = [0, 0];
  const nothing = (): void => {};
  const c = {
    moveTo: (x: number, y: number) => {
      from = [x, y];
    },
    lineTo: (x: number, y: number) => lines.push([...from, x, y]),
    fillRect: nothing,
    clearRect: nothing,
    beginPath: nothing,
    stroke: nothing
  };
  return { c: c as unknown as FlowPen, lines };
}
const LOOK = { color: 'line', edge: 'edge', width: 1, edgeWidth: 2 };
const SIDE = 11;
/** The same wind everywhere on 300 × 300 px, without data left of `from`. */
const grid = (right: number, down: number, from = 0) => {
  const fill = (value: number) => Float32Array.from({ length: SIDE * SIDE }, (_, i) => (i % SIDE < from ? NaN : value));
  return { nx: SIDE, ny: SIDE, gap: 30, u: fill(right), v: fill(down) };
};
const linesIn = (wind: ReturnType<typeof grid>, ms = 20): readonly number[][] => {
  const flow = new Flow(300, 300, LOOK);
  const { c, lines } = pen();
  flow.setGrid(wind);
  flow.step(c, ms);
  return lines;
};

it('moves trails with the wind, five times as fast for five times the wind, and not in calm air', () => {
  const mean = (lines: readonly number[][]): readonly number[] =>
    [0, 1].map(axis => lines.reduce((sum, line) => sum + line[axis + 2]! - line[axis]!, 0) / lines.length);
  const [light, strong] = [mean(linesIn(grid(2, 0))), mean(linesIn(grid(0, 10)))];
  expect(light).toEqual([expect.closeTo(0.32, 5), expect.closeTo(0, 5)]);
  expect(strong).toEqual([expect.closeTo(0, 5), expect.closeTo(1.6, 5)]);
  expect(mean(linesIn(grid(2, 0), 10))[0]).toBeCloseTo(light[0]! / 2, 5);
  expect(linesIn(grid(0.1, 0.1))).toHaveLength(0);
});
it('draws nothing without wind data', () => {
  const lines = linesIn(grid(4, 0, 5));
  expect(lines.length).toBeGreaterThan(20);
  expect(lines.every(([x]) => x! >= 150)).toBe(true);
});
it('draws the same still picture every time', () => {
  const still = (): readonly number[][] => {
    const flow = new Flow(300, 300, LOOK);
    const { c, lines } = pen();
    flow.setGrid(grid(3, 1));
    flow.still(c);
    return lines;
  };
  expect(still()).toEqual(still());
});
