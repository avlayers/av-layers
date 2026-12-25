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
