import { expect, it } from 'vitest';
import { buildIntervalDaylightTimestampsMs } from './daylight.js';

it('rejects a non-finite daylight interval end timestamp', () => {
  expect(() => buildIntervalDaylightTimestampsMs(0, NaN)).toThrow('Daylight interval requires a finite end timestamp');
  expect(() => buildIntervalDaylightTimestampsMs(NaN, Date.UTC(2026, 5, 21, 12))).not.toThrow();
});
