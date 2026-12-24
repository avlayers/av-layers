import { test } from 'vitest';
import assert from 'node:assert/strict';
import { air as A, type Level } from '../src/index.ts';

const near = (a: number, b: number, off: number, what = '') =>
  assert.ok(Math.abs(a - b) <= off, `${what} ${a} is not within ${off} of ${b}`);

test('vapour pressure and humidity match the tables', () => {
  near(A.overWater(0), 6.11, 0.01);
  near(A.overWater(20), 23.37, 0.1);
  near(A.overIce(-10), 2.6, 0.02);
  near(A.overIce(0), 6.11, 0.01);
  near(A.liquidRh(20, 10), 0.525, 0.005);
  assert.equal(A.liquidRh(10, 12), 1);
  assert.ok(A.cloudRh(-30, -33) > A.liquidRh(-30, -33), 'cold cloud is measured against ice');
});
test('wet-bulb temperature lies between dew point and air temperature', () => {
  near(A.wetBulb(20, 10, 1013), 14, 0.4);
  near(A.wetBulb(5, 5, 1000), 5, 0.02);
  const w = A.wetBulb(1, -4, 900);
  assert.ok(w > -4 && w < 1);
});
test('pressure falls with height as in the standard atmosphere', () => {
  near(A.pressureAt(0), 1013.25, 0.01);
  near(A.pressureAt(1500), 845.6, 1);
  near(A.pressureAt(5500), 505, 2);
});

const L = (z: number, temp: number | null): Level => ({ z, temp, dew: null, u: null, v: null, up: null });
test('a value between two levels is on the straight line; a gap stays a gap', () => {
  const list = [L(500, 10), L(1000, 5), L(1500, null), L(2000, -5), L(4000, -20)];
  assert.equal(A.at(list, 'temp', 750), 7.5);
  assert.equal(A.at(list, 'temp', 1500), 0);
  assert.equal(A.at(list, 'temp', 3000), null, 'levels more than 1500 m apart are not joined');
  assert.equal(A.at(list, 'temp', 100), null);
  assert.equal(A.at(list, 'temp', 300), 10);
  assert.equal(A.at(list, 'temp', 4300), null);
  assert.equal(A.at([], 'temp', 500), null);
  assert.equal(A.at(list, 'dew', 750), null);
});
