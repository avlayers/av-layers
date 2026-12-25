import assert from 'node:assert/strict';
import { test } from 'vitest';
import { sunlight } from '../src/index.ts';
import { fly, loss, pathTo, reach, type GlideSetup, type Ground, type WindAt } from './glide.ts';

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
const from = (alt: number, wind = CALM, goalHeight = 0): GlideSetup => ({ alt, wing: WING, wind, goalHeight });
const cell = (east: number, north: number) => (MID - Math.round(north / CELL)) * N + MID + Math.round(east / CELL);
const near = (a: number, b: number, off: number) =>
  assert.ok(Math.abs(a - b) <= off, `${a} is not within ${off} of ${b}`);

test('has the glide ratio of the wing in still air', () => {
  near(loss(WING, 0, 0, 1, 0), 1 / 8, 1e-9);
  near(1 / loss(WING, 0, 0, 0.6, 0.8), 8, 1e-9);
});
test('is shorter in a headwind, longer in a tailwind, and stops in too much crosswind', () => {
  near(1 / loss(WING, -5, 0, 1, 0), 4, 1e-9);
  near(1 / loss(WING, 5, 0, 1, 0), 12, 1e-9);
  assert.equal(loss(WING, 0, 11, 1, 0), Infinity);
  assert.equal(loss(WING, -10, 0, 1, 0), Infinity);
});
test('has a circular range over flat ground', () => {
  const r = reach(FLAT, from(500));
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
test('has a range that is shifted by the wind', () => {
  const r = reach(
    FLAT,
    from(500, () => [5, 0])
  );
  assert.ok(r.height[cell(4500, 0)] > 0);
  assert.ok(r.height[cell(-2500, 0)] < 0);
});
test('goes around the end of a ridge', () => {
  const g = ground((e, n) => (e > 900 && e < 1200 && n < 700 ? 600 : 0));
  const r = reach(g, from(500));
  const behind = cell(2000, 0);
  assert.ok(r.height[behind] > 0, 'round the end you still get there');
  assert.ok(r.height[behind] < 500 - 2000 / 8 - 20, 'but lower than in a straight line');
  const p = pathTo(r, behind)!;
  assert.ok(p.length > 2);
  assert.deepEqual(p[0], [0, 0]);
  assert.equal(pathTo(r, cell(5800, 5800)), null);
  assert.equal(pathTo(r, -1), null);
});
test('arrives along a path at the height of the search', () => {
  const wind: WindAt = (_, __, z) => [z / 150, -1.5];
  const r = reach(FLAT, from(600, wind));
  const k = cell(2600, 1200);
  const f = fly(pathTo(r, k)!, from(600, wind), () => 0);
  near(f.arrivalHeight, r.height[k], 12);
  near(f.metres, Math.hypot(2600, 1200), 30);
  assert.equal(f.contact, null);
  assert.ok(f.tailwind > 0 && f.wingRatio > 8);
  const still = fly(
    [
      [0, 0],
      [2400, 0]
    ],
    from(500, CALM, 50),
    () => 0
  );
  near(still.neededRatio, 2400 / 450, 0.01);
  near(still.wingRatio, 8, 0.01);
  near(still.minutes, 4, 0.05);
  near(still.arrivalHeight, 200, 0.5);
});
test('can reach every cell in range, over any terrain and in any wind', () => {
  /* hills 500 m high and 1.9 km apart, a launch on one of them */
  const hills = (east: number, north: number) => 300 + 250 * Math.cos(east / 300) * Math.cos(north / 300);
  const wind: WindAt = (east, north, z) => [z / 200, north / 3000 - east / 4000];
  const alt = 900;
  const r = reach(ground(hills), from(alt, wind));
  let count = 0;
  for (let k = 0; k < r.height.length; k += 7) {
    const path = pathTo(r, k);
    if (!path) continue;
    const { contact, clears, arrivalHeight } = fly(path, from(alt, wind), hills);
    const [east, north] = path.at(-1)!;
    assert.deepEqual([contact, clears], [null, true], `${east}, ${north}`);
    near(arrivalHeight + hills(east, north), r.height[k], 16);
    count++;
  }
  assert.ok(count > 300, `${count}`);
});
test('reports the missing height and the point of contact', () => {
  const f = fly(
    [
      [0, 0],
      [4000, 0]
    ],
    from(300),
    () => 0
  );
  assert.ok(f.arrivalHeight < -150);
  assert.ok(f.contact && f.contact.m > 2300 && f.contact.m < 2700);
});
/** Flat ground with one step in height, m east of the start, and a straight glide over it to the east. */
const over = (start: number, end: number, high: number, { alt = 500, goal = 3000 } = {}) =>
  fly(
    [
      [0, 0],
      [goal, 0]
    ],
    from(alt),
    east => (east > start && east < end ? high : 0)
  );
test('passes a ridge at half of the least height, touches it, or is blocked', () => {
  /* the wing is 302.6 m above it */
  const at = (high: number) => over(1510, 1650, high);
  assert.deepEqual([at(277).clears, at(278).clears], [true, false]);
  assert.deepEqual([at(310).contact, at(311).contact === null], [null, false]);
  const { lowest } = at(277);
  near(lowest!.height, 25.6, 0.1);
  near(lowest!.east, 1579, 1);
});
test('may be low near the goal', () => {
  /* the last 500 m are the final glide, and the last 60 m the landing */
  assert.equal(over(2600, 2700, 170).clears, true);
  assert.equal(over(2400, 2480, 190).clears, false);
  assert.notEqual(over(2600, 2700, 200).contact, null);
  assert.equal(over(2945, 3100, 400).contact, null);
});
test('tolerates a launch slightly beside its position, but not behind a hill', () => {
  /* the height of the ground beside the launch, and the distance at which it falls away */
  const leaving = (high: number, edge: number) => {
    const beside = (east: number): number => (east < edge ? high : -600);
    const path = [
      [0, 0],
      [2000, 0]
    ] as const;
    return fly(path, from(10), east => (east < 70 ? 0 : beside(east))).contact;
  };
  assert.equal(leaving(15, 250), null);
  assert.notEqual(leaving(16, 250), null);
  /* 420 m from the launch the tolerance ends; before that a path may be 45 m too low */
  assert.equal(leaving(0, 410), null);
  assert.notEqual(leaving(0, 500), null);
  assert.notEqual(leaving(10, 410), null);
});
test('has the mean wind along the path', () => {
  const half: WindAt = east => (east > 1000 ? [4, 0] : [0, 0]);
  const flown = fly(
    [
      [0, 0],
      [1000, 0],
      [2000, 0]
    ],
    from(900, half),
    () => 0
  );
  near(flown.tailwind, 2, 0.01);
  /* the second half is flown at a ground speed of 14 m/s */
  near(flown.minutes, (1000 / 10 + 1000 / 14) / 60, 0.01);
});
test('mountains cast shadows away from the sun', () => {
  const g = ground((e, n) => 1200 * Math.exp(-(e * e + n * n) / 1.2e6));
  const at = (o: Uint8Array, e: number, n: number) => o[cell(e, n)];
  for (const azimuth of [0, 45, 90, 180, 250]) {
    const o = sunlight(g, { height: 25, from: azimuth });
    const s = Math.sin((azimuth * Math.PI) / 180);
    const c = Math.cos((azimuth * Math.PI) / 180);
    assert.ok(at(o, 900 * s, 900 * c) > 150, 'sunny side');
    assert.equal(at(o, -800 * s, -800 * c), 0, 'far side');
    near(at(o, 5000 * c, -5000 * s), 255 * Math.sin((25 * Math.PI) / 180), 3);
  }
  assert.equal(Math.max(...sunlight(g, { height: -2, from: 90 })), 0, 'no light at night');
});
