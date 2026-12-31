import { effectiveCloudHumidityPercent } from '@av/thermodynamics';
import { expect, it } from 'vitest';
import * as A from './air.ts';
import type { Level } from './hour.ts';

const near = (a: number, b: number, off: number, what = '') =>
  expect(Math.abs(a - b), `${what} ${a} is not within ${off} of ${b}`).toBeLessThanOrEqual(off);

it('vapour pressure and humidity match the tables', () => {
  near(A.overWater(0), 6.11, 0.01);
  near(A.overWater(20), 23.37, 0.1);
  near(A.overIce(-10), 2.6, 0.02);
  near(A.overIce(0), 6.11, 0.01);
  near(A.liquidRh(20, 10), 0.525, 0.005);
  expect(A.liquidRh(10, 12)).toBe(1);
  expect(A.cloudRh(-30, -33), 'cold cloud is measured against ice').toBeGreaterThan(A.liquidRh(-30, -33));
});
it('agrees with the forecast on either side of the cloud phase transitions', () => {
  for (const t of [-23.01, -23, -22.99, -15, -0.01, 0, 0.01]) {
    expect(100 * A.cloudRh(t, t - 4)).toBeCloseTo(effectiveCloudHumidityPercent(t, t - 4), 12);
  }
  expect(A.overIce(0)).toBeLessThan(A.overWater(0));
});

it('wet-bulb temperature is between dew point and air temperature', () => {
  near(A.wetBulb(20, 10, 1013), 14, 0.4);
  near(A.wetBulb(5, 5, 1000), 5, 0.02);
  const w = A.wetBulb(1, -4, 900);
  expect(w).toBeGreaterThan(-4);
  expect(w).toBeLessThan(1);
});
it('pressure decreases with height as in the standard atmosphere', () => {
  near(A.pressureAt(0), 1013.25, 0.01);
  near(A.pressureAt(1500), 845.6, 1);
  near(A.pressureAt(5500), 505, 2);
});

const L = (z: number, temp: number | null): Level => ({ z, temp, dew: null, u: null, v: null, up: null });
it('stops at each edge of wind profile support', () => {
  const wind = (z: number, u: number) => ({ ...L(z, null), u });
  const levels = [wind(500, 5), wind(2000, 20), wind(3501, 10)];
  expect([249, 250, 1250, 2750, 3651, 3652].map(z => A.at(levels, 'u', z))).toEqual([null, 5, 12.5, null, 10, null]);
});
it('values between two levels are interpolated, gaps stay gaps', () => {
  const list = [L(500, 10), L(1000, 5), L(1500, null), L(2000, -5), L(4000, -20)];
  expect(A.at(list, 'temp', 750)).toBe(7.5);
  expect(A.at(list, 'temp', 1500)).toBe(0);
  expect(A.at(list, 'temp', 3000), 'levels more than 1500 m apart are not joined').toBeNull();
  expect(A.at(list, 'temp', 100)).toBeNull();
  expect(A.at(list, 'temp', 300)).toBe(10);
  expect(A.at(list, 'temp', 4300)).toBeNull();
  expect(A.at([], 'temp', 500)).toBeNull();
  expect(A.at(list, 'dew', 750)).toBeNull();
});
