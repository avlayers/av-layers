import { expect, it } from 'vitest';
import type { PointCardValues } from '@av/client';
import { roseLabel } from './point-card';

const values = { windFromDeg: 270, windMps: 5, gustMps: 9 } as PointCardValues;

it('says the ground wind and the launch sectors, and when the sectors come from terrain', () => {
  const sectors = 2 | 1 << 2 | 2 << 14;
  expect(roseLabel(values, 'metric')).toBe('Wind from the west, 18 km/h, gusts 32');
  expect(roseLabel(values, 'metric', sectors)).toBe('Wind from the west, 18 km/h, gusts 32. Good wind N, NW · possible NE');
  expect(roseLabel(values, 'metric', sectors, true)).toBe('Wind from the west, 18 km/h, gusts 32. Good wind N, NW · possible NE (from terrain)');
  expect(roseLabel(null, 'metric', 2)).toBe('Ground wind unavailable. Good wind N');
});
