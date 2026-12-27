import { expect, it } from 'vitest';
import { distanceText } from './distance';

it('shows one decimal under 100 and whole above, in the chosen units', () => {
  expect(distanceText(54_800, 'metric')).toBe('54.8 km');
  expect(distanceText(154_800, 'metric')).toBe('155 km');
  expect(distanceText(16_093.44, 'imperial')).toBe('10.0 mi');
});
