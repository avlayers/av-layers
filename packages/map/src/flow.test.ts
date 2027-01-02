import { expect, it } from 'vitest';
import { Flow, type FlowPen } from './flow.ts';

/** A canvas that logs the ends of lines, and the widths they are drawn with. */
function pen() {
  const lines: number[][] = [];
  const widths = new Set<number>();
  let from: readonly [number, number] = [0, 0];
  const nothing = (): void => {};
  const c = {
    lineWidth: 0,
    moveTo: (x: number, y: number) => {
      from = [x, y];
    },
    lineTo: (x: number, y: number) => lines.push([...from, x, y]),
    fillRect: nothing,
    clearRect: nothing,
    beginPath: nothing,
    stroke: () => widths.add(c.lineWidth)
  };
  return { c: c as unknown as FlowPen, lines, widths };
}
const LOOK = { color: 'line', edge: 'edge', width: 1, edgeWidth: 2 };
const SIDE = 11;
/** The same wind everywhere on 300 × 300 px, without data left of `from`. */
const grid = (right: number, down: number, from = 0) => {
  const fill = (value: number) => Float32Array.from({ length: SIDE * SIDE }, (_, i) => (i % SIDE < from ? NaN : value));
  return { nx: SIDE, ny: SIDE, gap: 30, u: fill(right), v: fill(down) };
};
const drawn = (wind: ReturnType<typeof grid>, ms = 20) => {
  const flow = new Flow(300, 300, LOOK);
  const { c, ...log } = pen();
  flow.setGrid(wind);
  flow.step(c, ms);
  return log;
};
const linesIn = (wind: ReturnType<typeof grid>, ms?: number): readonly number[][] => drawn(wind, ms).lines;

it('moves trails with the wind, five times as fast for five times the wind, and not in calm air', () => {
  const mean = (lines: readonly number[][]): readonly number[] =>
    [0, 1].map(axis => lines.reduce((sum, line) => sum + line[axis + 2]! - line[axis]!, 0) / lines.length);
  const [light, strong] = [mean(linesIn(grid(2, 0))), mean(linesIn(grid(0, 10)))];
  expect(light).toEqual([expect.closeTo(0.32, 5), expect.closeTo(0, 5)]);
  expect(strong).toEqual([expect.closeTo(0, 5), expect.closeTo(1.6, 5)]);
  expect(mean(linesIn(grid(2, 0), 10))[0]).toBeCloseTo(light[0]! / 2, 5);
  expect(linesIn(grid(0.1, 0.1))).toHaveLength(0);
});
it('shows a new direction at the existing tips before the next step', () => {
  const flow = new Flow(300, 300, LOOK);
  const { c, lines } = pen();
  flow.setGrid(grid(5, 0));
  flow.step(c, 0);
  const [from, y, x] = lines[0]!;
  expect(x! - from!).toBeCloseTo(5);
  lines.length = 0;
  flow.step(c, 20);
  expect(lines[0]!.slice(0, 2)).toEqual([expect.closeTo(x!, 10), expect.closeTo(y!, 10)]);
  expect(linesIn(grid(0, 0), 0)).toHaveLength(0);
});

it('has thinner trails in light wind', () => {
  const widest = (speed: number): number => Math.max(...drawn(grid(speed, 0)).widths);
  expect(widest(1)).toBeLessThan(widest(2.5));
  expect(widest(2.5)).toBeLessThan(widest(5));
  expect(widest(5)).toBe(LOOK.edgeWidth);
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

it('reuses exiting tips in both exposed strips with the local wind on the first step', () => {
  const flow = new Flow(300, 300, LOOK);
  const { c, lines } = pen();
  flow.setGrid(grid(5, 0));
  flow.step(c, 20);
  const before = lines.splice(0);
  flow.shift(-120, 90);
  flow.setGrid(grid(0, -2));
  flow.step(c, 20);
  expect(lines.some(([x]) => x! >= 180)).toBe(true);
  expect(lines.some(([, y]) => y! < 90)).toBe(true);
  for (const [x, y, endX, endY] of lines) {
    expect(endX).toBeCloseTo(x!, 5);
    expect(endY).toBeCloseTo(y! - 0.32, 5);
  }
  const kept = before.find(([, , x, y]) => x! > 120 && y! < 210)!;
  expect(lines.some(([x, y]) => x === kept[2]! - 120 && y === kept[3]! + 90)).toBe(true);
});

it('waits for the moved grid and leaves unknown and calm ground empty', () => {
  const flow = new Flow(300, 300, LOOK);
  const { c, lines } = pen();
  flow.setGrid(grid(-4, 0));
  flow.shift(150, 0);
  flow.step(c, 20);
  expect(lines).toHaveLength(0);
  flow.setGrid(grid(0.1, 0));
  flow.step(c, 20);
  expect(lines).toHaveLength(0);
  flow.setGrid(grid(3, 0, 5));
  flow.step(c, 20);
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.every(([x]) => x! >= 150)).toBe(true);
});
