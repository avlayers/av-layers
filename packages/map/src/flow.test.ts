import { expect, it } from 'vitest';
import { Flow, type FlowPen } from './flow.ts';

/** A pen that writes down where lines go. */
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
/** The same wind everywhere on 300 × 300 pixels, none left of `from`. */
const grid = (right: number, down: number, from = 0) => {
  const fill = (value: number) => Float32Array.from({ length: SIDE * SIDE }, (_, i) => (i % SIDE < from ? NaN : value));
  return { nx: SIDE, ny: SIDE, gap: 30, u: fill(right), v: fill(down) };
};
const linesIn = (wind: ReturnType<typeof grid>): readonly number[][] => {
  const flow = new Flow(300, 300, LOOK);
  const { c, lines } = pen();
  flow.setGrid(wind);
  flow.step(c);
  return lines;
};

it('moves every line with the wind, a strong one farther, and none in calm air', () => {
  const mean = (lines: readonly number[][]): readonly number[] =>
    [0, 1].map(axis => lines.reduce((sum, line) => sum + line[axis + 2]! - line[axis]!, 0) / lines.length);
  const light = mean(linesIn(grid(2, 0)));
  const strong = mean(linesIn(grid(0, 10)));
  expect(light).toEqual([expect.closeTo(0.78, 5), expect.closeTo(0, 5)]);
  expect(strong).toEqual([expect.closeTo(0, 5), expect.closeTo(1.9, 5)]);
  expect(linesIn(grid(0.1, 0.1))).toHaveLength(0);
});
it('draws nothing where nobody knows the wind', () => {
  const lines = linesIn(grid(4, 0, 5));
  expect(lines.length).toBeGreaterThan(20);
  expect(lines.every(([x]) => x! >= 150)).toBe(true);
});
it('stands still in the same picture every time', () => {
  const still = (): readonly number[][] => {
    const flow = new Flow(300, 300, LOOK);
    const { c, lines } = pen();
    flow.setGrid(grid(3, 1));
    flow.still(c);
    return lines;
  };
  expect(still()).toEqual(still());
});
