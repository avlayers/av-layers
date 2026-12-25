import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fly, loss, pathTo, reach, sunlight, type Ground, type WindAt } from '../src/index.ts';

const N = 121;
const CELL = 100;
const MID = N >> 1;
const ground = (z: (east: number, north: number) => number): Ground => {
  const g = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) g[j * N + i] = z((i - MID) * CELL, (MID - j) * CELL);
  return { n: N, cell: CELL, z: g };
};
const FLAT = ground(() => 0);
const CALM: WindAt = () => [0, 0];
const WING = { ratio: 8, speed: 10, sink: 0 };
const cell = (east: number, north: number) => (MID - Math.round(north / CELL)) * N + MID + Math.round(east / CELL);
const near = (a: number, b: number, off: number) =>
  assert.ok(Math.abs(a - b) <= off, `${a} is not within ${off} of ${b}`);

test('in still air the glide is the glide of the wing', () => {
  near(loss(WING, 0, 0, 1, 0), 1 / 8, 1e-9);
  near(1 / loss(WING, 0, 0, 0.6, 0.8), 8, 1e-9);
});
test('headwind costs, tailwind gives, too much wind across stops you', () => {
  near(1 / loss(WING, -5, 0, 1, 0), 4, 1e-9);
  near(1 / loss(WING, 5, 0, 1, 0), 12, 1e-9);
  assert.equal(loss(WING, 0, 11, 1, 0), Infinity);
  assert.equal(loss(WING, -10, 0, 1, 0), Infinity);
});
test('over flat ground the reach is a circle of height times glide', () => {
  const r = reach(FLAT, 500, WING, CALM);
  for (const [e, n] of [
    [3000, 0],
    [0, -3000],
    [2100, 2100]
  ]) {
    near(r.height[cell(e, n)], 500 - Math.hypot(e, n) / 8, 2);
  }
  assert.ok(r.height[cell(3900, 0)] < 0 || r.height[cell(3900, 0)] < 15);
  assert.ok(r.height[cell(4500, 0)] < 0);
  near(Math.sqrt(r.area / Math.PI), 3.6, 0.3);
});
test('wind from the west pushes the reach to the east', () => {
  const r = reach(FLAT, 500, WING, () => [5, 0]);
  assert.ok(r.height[cell(4500, 0)] > 0);
  assert.ok(r.height[cell(-2500, 0)] < 0);
});
test('a ridge throws a shadow, and paths bend round its end', () => {
  const g = ground((e, n) => (e > 900 && e < 1200 && n < 700 ? 600 : 0));
  const r = reach(g, 500, WING, CALM);
  const behind = cell(2000, 0);
  assert.ok(r.height[behind] > 0, 'round the end you still get there');
  assert.ok(r.height[behind] < 500 - 2000 / 8 - 20, 'but lower than in a straight line');
  const p = pathTo(r, behind)!;
  assert.ok(p.length > 2);
  assert.deepEqual(p[0], [0, 0]);
  assert.equal(pathTo(r, cell(5800, 5800)), null);
  assert.equal(pathTo(r, -1), null);
});
test('flying the path gives the height the reach promised', () => {
  const wind: WindAt = (_, __, z) => [z / 150, -1.5];
  const r = reach(FLAT, 600, WING, wind);
  const k = cell(2600, 1200);
  const f = fly(pathTo(r, k)!, 600, WING, () => 0, wind);
  near(f.arrive, r.height[k], 12);
  near(f.metres, Math.hypot(2600, 1200), 30);
  assert.equal(f.hit, null);
  assert.ok(f.push > 0 && f.have > 8);
  const still = fly(
    [
      [0, 0],
      [2400, 0]
    ],
    500,
    WING,
    () => 0,
    CALM,
    50
  );
  near(still.need, 2400 / 450, 0.01);
  near(still.have, 8, 0.01);
  near(still.minutes, 4, 0.05);
  near(still.arrive, 200, 0.5);
});
test('whatever is in reach can be flown to, over any hills and in any wind', () => {
  /* hills 500 m high and 1.9 km apart, a launch on one of them */
  const hills = (east: number, north: number) => 300 + 250 * Math.cos(east / 300) * Math.cos(north / 300);
  const wind: WindAt = (east, north, z) => [z / 200, north / 3000 - east / 4000];
  const alt = 900;
  const r = reach(ground(hills), alt, WING, wind);
  let count = 0;
  for (let k = 0; k < r.height.length; k += 7) {
    const path = pathTo(r, k);
    if (!path) continue;
    const { hit, clears, arrive } = fly(path, alt, WING, hills, wind);
    const [east, north] = path.at(-1)!;
    assert.deepEqual([hit, clears], [null, true], `${east}, ${north}`);
    near(arrive + hills(east, north), r.height[k], 16);
    count++;
  }
  assert.ok(count > 300, `${count}`);
});
test('too low is said in metres, with the place where you land', () => {
  const f = fly(
    [
      [0, 0],
      [4000, 0]
    ],
    300,
    WING,
    () => 0,
    CALM
  );
  assert.ok(f.arrive < -150);
  assert.ok(f.hit && f.hit.m > 2300 && f.hit.m < 2700);
});
/** Flat ground with one step of another height, m east of the start, and a straight glide over it to the east. */
const over = (from: number, to: number, high: number, { alt = 500, goal = 3000 } = {}) =>
  fly(
    [
      [0, 0],
      [goal, 0]
    ],
    alt,
    WING,
    east => (east > from && east < to ? high : 0),
    CALM
  );
test('a ridge on the way is passed with half of the usual room, brushed, or hit', () => {
  /* the wing is 302.6 m high over it */
  const at = (high: number) => over(1510, 1650, high);
  assert.deepEqual([at(277).clears, at(278).clears], [true, false]);
  assert.deepEqual([at(310).hit, at(311).hit === null], [null, false]);
  const { low } = at(277);
  near(low!.height, 25.6, 0.1);
  near(low!.east, 1579, 1);
});
test('low over the goal is where one wants to be', () => {
  /* the last 500 m count as final glide, and the last 60 m as the landing */
  assert.equal(over(2600, 2700, 170).clears, true);
  assert.equal(over(2400, 2480, 190).clears, false);
  assert.notEqual(over(2600, 2700, 200).hit, null);
  assert.equal(over(2945, 3100, 400).hit, null);
});
test('a launch on the map lies a little beside the real one, but not behind a hill', () => {
  /* the ground beside the launch, and how far out it falls away */
  const leaving = (high: number, edge: number) => {
    const beside = (east: number): number => (east < edge ? high : -600);
    const path = [
      [0, 0],
      [2000, 0]
    ] as const;
    return fly(path, 10, WING, east => (east < 70 ? 0 : beside(east)), CALM).hit;
  };
  assert.equal(leaving(15, 250), null);
  assert.notEqual(leaving(16, 250), null);
  /* 420 m out it is over, and before that a line may lie 45 m too low */
  assert.equal(leaving(0, 410), null);
  assert.notEqual(leaving(0, 500), null);
  assert.notEqual(leaving(10, 410), null);
});
test('the wind along the way is an average over its length', () => {
  const half: WindAt = east => (east > 1000 ? [4, 0] : [0, 0]);
  const flown = fly(
    [
      [0, 0],
      [1000, 0],
      [2000, 0]
    ],
    900,
    WING,
    () => 0,
    half
  );
  near(flown.push, 2, 0.01);
  /* the second half is flown at 14 m/s over the ground */
  near(flown.minutes, (1000 / 10 + 1000 / 14) / 60, 0.01);
});
test('mountains throw their shadow away from the sun', () => {
  const g = ground((e, n) => 1200 * Math.exp(-(e * e + n * n) / 1.2e6));
  const at = (o: Uint8Array, e: number, n: number) => o[cell(e, n)];
  for (const from of [0, 45, 90, 180, 250]) {
    const o = sunlight(g, { height: 25, from });
    const s = Math.sin((from * Math.PI) / 180);
    const c = Math.cos((from * Math.PI) / 180);
    assert.ok(at(o, 900 * s, 900 * c) > 150, 'sunny side');
    assert.equal(at(o, -800 * s, -800 * c), 0, 'far side');
    near(at(o, 5000 * c, -5000 * s), 255 * Math.sin((25 * Math.PI) / 180), 3);
  }
  assert.equal(Math.max(...sunlight(g, { height: -2, from: 90 })), 0, 'no light at night');
});
