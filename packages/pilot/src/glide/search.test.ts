import { describe, expect, it } from 'vitest';
import { grid, type Height } from '../../test/grid.ts';
import { fly } from './fly.ts';
import { loss, pathTo, reach, type GlideSetup, type Reach, type WindAt } from './search.ts';

const WING = { ratio: 8, speed: 10, sink: 0 };
const CALM: WindAt = () => [0, 0];
const { ground, cell } = grid(121, 100);
const FLAT = ground(() => 0);
const from = (alt: number, wind = CALM, goalHeight = 0): GlideSetup => ({ alt, wing: WING, wind, goalHeight });
const east = (metres: number): readonly [number, number] => [metres, 0];
/** A straight glide to the east, over flat ground unless given. */
const straight = (metres: number, setup: GlideSetup, height: Height = () => 0) =>
  fly([east(0), east(metres)], setup, height);

describe('the glide ratio', () => {
  it('reports an unbounded requirement with 5 m or less to lose above the arrival minimum', () => {
    const required = (drop: number) => straight(60, from(50 + drop, CALM, 50)).neededRatio;
    expect([required(5), required(6)]).toEqual([Infinity, 10]);
  });
  it('is the one of the wing in still air, in every direction', () => {
    expect(1 / loss(WING, 0, 0, 1, 0)).toBeCloseTo(8, 9);
    expect(1 / loss(WING, 0, 0, 0.6, 0.8)).toBeCloseTo(8, 9);
  });
  it('is less in a headwind and more in a tailwind', () => {
    expect(1 / loss(WING, -5, 0, 1, 0)).toBeCloseTo(4, 9);
    expect(1 / loss(WING, 5, 0, 1, 0)).toBeCloseTo(12, 9);
  });
  it('is zero if the wind across or ahead is as strong as the airspeed', () => {
    expect(loss(WING, 0, 11, 1, 0)).toBe(Infinity);
    expect(loss(WING, -10, 0, 1, 0)).toBe(Infinity);
  });
});

describe('the range', () => {
  it('is a circle over flat ground', () => {
    const { height } = reach(FLAT, from(500));
    const way = [-1, 0, 1].flatMap(x => [-1, 0, 1].map(y => [x * 2100, y * 2100] as const));
    for (const [x, y] of way)
      expect(Math.abs(height[cell(x, y)] - (500 - Math.hypot(x, y) / 8)), `${x},${y}`).toBeLessThan(2);
    expect(height[cell(3900, 0)]).toBeLessThan(15);
    expect(height[cell(4500, 0)]).toBeLessThan(0);
  });
  it('is shifted by the wind', () => {
    const { height } = reach(
      FLAT,
      from(500, () => [5, 0])
    );
    expect(height[cell(4500, 0)]).toBeGreaterThan(0);
    expect(height[cell(-2500, 0)]).toBeLessThan(0);
  });
  it('goes around the end of a ridge, with less height than on a straight line', () => {
    const range = reach(
      ground((x, y) => (x > 900 && x < 1200 && y < 700 ? 600 : 0)),
      from(500)
    );
    const behind = cell(2000, 0);
    expect(range.height[behind]).toBeGreaterThan(0);
    expect(range.height[behind]).toBeLessThan(500 - 2000 / 8 - 20);
    const path = pathTo(range, behind)!;
    expect(path.length).toBeGreaterThan(2);
    expect(path[0]).toEqual([0, 0]);
  });
  it('has no path to a cell out of range or outside of the grid', () => {
    const range = reach(FLAT, from(500));
    expect([pathTo(range, cell(5800, 5800)), pathTo(range, -1)]).toEqual([null, null]);
  });
  it('traces winding paths with more than 80 corners all the way to the start', () => {
    const n = 11;
    const mid = n >> 1;
    const start = mid * n + mid;
    const height = new Float32Array(n * n).fill(-Infinity);
    const fromCell = new Int32Array(n * n).fill(-1);
    const order = [start, ...Array.from({ length: n * n }, (_, k) => k).filter(k => k !== start)].slice(0, 95);
    fromCell[start] = start;
    height[start] = 500;
    for (let i = 1; i < order.length; i++) {
      fromCell[order[i]!] = order[i - 1]!;
      height[order[i]!] = 500 - i;
    }
    const synthetic: Reach = { ground: { n, cell: 100, z: new Float32Array(n * n) }, height, from: fromCell };
    const goal = order.at(-1)!;
    const path = pathTo(synthetic, goal);
    expect(path).not.toBeNull();
    expect(path).toHaveLength(95);
    expect(path![0]).toEqual([0, 0]);
    expect(path!.at(-1)).toEqual([((goal % n) - mid) * 100, (mid - ((goal / n) | 0)) * 100]);
  });
  it('returns null when parent pointers form a cycle or point outside the grid', () => {
    const n = 5;
    const base = (): Reach => ({
      ground: { n, cell: 100, z: new Float32Array(n * n) },
      height: new Float32Array(n * n).fill(500),
      from: new Int32Array(n * n).fill(-1)
    });
    const cyclic = base();
    cyclic.from[0] = 1;
    cyclic.from[1] = 0;
    expect(pathTo(cyclic, 0)).toBeNull();

    const negative = base();
    negative.from[2] = 3;
    negative.from[3] = -1;
    expect(pathTo(negative, 2)).toBeNull();

    const overflow = base();
    overflow.from[2] = n * n;
    expect(pathTo(overflow, 2)).toBeNull();
  });
});

describe('flying along a path', () => {
  it('arrives at the height of the search', () => {
    const setup = from(600, (_, __, z) => [z / 150, -1.5]);
    const range = reach(FLAT, setup);
    const goal = cell(2600, 1200);
    const flown = fly(pathTo(range, goal)!, setup, () => 0);
    expect(Math.abs(flown.arrivalHeight - range.height[goal])).toBeLessThan(12);
    expect(Math.abs(flown.metres - Math.hypot(2600, 1200))).toBeLessThan(30);
    expect(flown.contact).toBeNull();
    expect(flown.tailwind).toBeGreaterThan(0);
    expect(flown.wingRatio).toBeGreaterThan(8);
  });
  it('measures the glide in still air', () => {
    const flown = straight(2400, from(500, CALM, 50));
    expect(flown.neededRatio).toBeCloseTo(2400 / 450, 2);
    expect(flown.wingRatio).toBeCloseTo(8, 2);
    expect(flown.minutes).toBeCloseTo(4, 2);
    expect(flown.arrivalHeight).toBeCloseTo(200, 0);
  });
  it('can reach every cell in range, over any terrain and in any wind', () => {
    /* hills 500 m high and 1.9 km apart, a launch on one of them */
    const hills: Height = (x, y) => 300 + 250 * Math.cos(x / 300) * Math.cos(y / 300);
    const setup = from(900, (x, y, z) => [z / 200, y / 3000 - x / 4000]);
    const range = reach(ground(hills), setup);
    const paths = Array.from(range.height, (height, k) => ({ height, path: k % 7 ? null : pathTo(range, k) }));
    const checked = paths.filter(({ path }) => path !== null);
    expect(checked.length).toBeGreaterThan(300);
    for (const { height, path } of checked) {
      const { contact, clears, arrivalHeight } = fly(path!, setup, hills);
      const goal = path!.at(-1)!;
      expect([contact, clears], goal.join()).toEqual([null, true]);
      expect(Math.abs(arrivalHeight + hills(...goal) - height), goal.join()).toBeLessThan(16);
    }
  });
  it('reports the missing height and the point of contact', () => {
    const { arrivalHeight, contact } = straight(4000, from(300));
    expect(arrivalHeight).toBeLessThan(-150);
    expect(contact!.m).toBeGreaterThan(2300);
    expect(contact!.m).toBeLessThan(2700);
  });
  it('has the mean wind along the path', () => {
    const half = from(900, x => (x > 1000 ? [4, 0] : [0, 0]));
    const { tailwind, minutes } = fly([east(0), east(1000), east(2000)], half, () => 0);
    expect(tailwind).toBeCloseTo(2, 2);
    /* the second half is flown at a ground speed of 14 m/s */
    expect(minutes).toBeCloseTo((1000 / 10 + 1000 / 14) / 60, 2);
    const eastWind = from(900, () => [4, 0]);
    expect(fly([east(0), east(630), [630, 2100]], eastWind, () => 0).tailwind).toBeCloseTo((4 * 630) / 2730, 2);
  });
  it('takes the same time with extra sink, and loses more height', () => {
    const { minutes, arrivalHeight } = straight(2400, { ...from(900), wing: { ...WING, sink: 0.5 } });
    expect([minutes, arrivalHeight]).toEqual([expect.closeTo(4, 2), expect.closeTo(900 - 300 - 120, 0)]);
  });
});

describe('height over the ground', () => {
  /** Over a step of this height between two distances, from 500 m to a goal at 3 km. */
  const over = (start: number, end: number, high: number) =>
    straight(3000, from(500), x => (x > start && x < end ? high : 0));
  it('must be half of the least height over a ridge', () => {
    /* the wing is 302.6 m above it */
    expect([277, 278].map(high => over(1510, 1650, high).clears)).toEqual([true, false]);
    expect([302, 303].map(high => over(1510, 1650, high).contact === null)).toEqual([true, false]);
    const { height, east: at } = over(1510, 1650, 277).lowest!;
    expect(height).toBeCloseTo(25.6, 1);
    expect(at).toBeCloseTo(1579, -1);
  });
  it('may be less near the goal, by half of the height above it', () => {
    /** Over a step from 2,600 to 2,700 m, for a wing that is 85 m above the goal there and arrives 45 m above it. */
    const low = (high: number) => straight(3000, from(420), x => (x > 2600 && x < 2700 ? high : 0));
    expect([60, 65].map(high => low(high).clears)).toEqual([true, false]);
    expect([80, 86].map(high => low(high).contact === null)).toEqual([true, false]);
    /* on the last 60 m the ground is the landing */
    expect(straight(3000, from(420), x => (x > 2945 ? 400 : 0)).contact).toBeNull();
  });
  it('may be missing at a launch slightly beside its position, but not behind a hill', () => {
    /** Ground beside the launch of this height, which falls away at a distance. */
    const isLeft = (high: number, edge: number): boolean => {
      const beside = (x: number): number => (x < edge ? high : -600);
      return straight(2000, from(10), x => (x < 70 ? 0 : beside(x))).contact === null;
    };
    expect([isLeft(15, 250), isLeft(16, 250)]).toEqual([true, false]);
    /* 420 m from the launch the tolerance ends; before that a path may be 45 m too low */
    expect([isLeft(0, 410), isLeft(0, 500), isLeft(10, 410)]).toEqual([true, false, false]);
  });
});
