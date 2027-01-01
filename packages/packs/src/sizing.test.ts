import { expect, it } from 'vitest';
import { hasRoom } from './sizing';

it('accounts for map, weather, and overlapping-run headroom in hasRoom and allows unknown quota', () => {
  const size = { map: 10_000_000, weather: 20_000_000, headroom: 20_000_000 };
  // Fits with headroom (50 MB < 60 MB free).
  expect(hasRoom(size, 40_000_000, 100_000_000)).toBe(true);
  // Steady-state (30 MB) would fit in 40 MB free, but overlapping-run headroom (50 MB) does not.
  expect(hasRoom(size, 60_000_000, 100_000_000)).toBe(false);
  // Safari < 17 without storage.estimate (null usage/quota) does not block downloads.
  expect(hasRoom(size, null, null)).toBe(true);
  expect(hasRoom(null, 99_000_000, 100_000_000)).toBe(true);
});
