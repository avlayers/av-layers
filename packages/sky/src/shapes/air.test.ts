import { expect, it } from 'vitest';
import type { Zone } from '../hour.ts';
import { airspace } from './air.ts';

it('airspace shows its floor, or its ceiling if it starts at the ground', () => {
  const y = (z: number) => 300 - z / 10;
  const zone = (from: number, to: number, kind: Zone['kind'] = 'ctl'): Zone[] => [{ name: 'Test', from, to, kind }];
  const drawn = (zones: Zone[] | undefined) => airspace(zones, y, 390, 600, 2600);
  expect(drawn(zone(1500, 3000))).toMatch(/M0 150(\.0)?H390/);
  expect(drawn(zone(0, 1200))).toMatch(/M0 180(\.0)?H390/);
  /* above the picture, and none */
  expect([drawn(zone(4000, 5000)), drawn(undefined)]).toEqual(['', '']);
});
