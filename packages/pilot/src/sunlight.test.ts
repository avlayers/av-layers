import { expect, it } from 'vitest';
import { towards } from '@av/sky/math';
import { grid } from '../test/grid.ts';
import { sunlight } from './sunlight.ts';

const { ground, cell } = grid(121, 100);
/** One mountain of 1,200 m in the middle. */
const mountain = ground((east, north) => 1200 * Math.exp(-(east * east + north * north) / 1.2e6));

it.each([0, 45, 90, 180, 250])('lights the side of a mountain towards the sun at %i°, and shades the other', from => {
  const light = sunlight(mountain, { height: 25, from });
  const at = (metres: number, azimuth = from): number => light[cell(...towards(azimuth, metres))];
  expect(at(900)).toBeGreaterThan(150);
  expect(at(-800)).toBe(0);
  /* flat ground far from the mountain */
  expect(Math.abs(at(5000, from + 90) - 255 * Math.sin((25 * Math.PI) / 180))).toBeLessThan(3);
});
it('is dark with the sun below the horizon', () => {
  expect(Math.max(...sunlight(mountain, { height: -2, from: 90 }))).toBe(0);
});
