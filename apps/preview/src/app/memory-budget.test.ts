import { expect, it } from 'vitest';
import { preparationBudgetBytes, WIND_CACHE_CAPACITY_BYTES, WIND_FRAME_PREPARED_BYTES, windHorizonProtectedBytes } from './memory-budget';

it('uses conservative device tiers and protects the wind horizon', () => {
  const mib = 1024 * 1024;
  expect(preparationBudgetBytes(2)).toBe(128 * mib);
  expect(preparationBudgetBytes(4, true)).toBe(128 * mib);
  expect(preparationBudgetBytes()).toBe(256 * mib);
  expect(preparationBudgetBytes(NaN, true)).toBe(256 * mib);
  expect(preparationBudgetBytes(8)).toBe(256 * mib);
  expect(preparationBudgetBytes(8, true)).toBe(512 * mib);
  expect(windHorizonProtectedBytes({ totalFrames: 40, readyFrames: 10, numericAllocatedBytes: 8 * mib, processingHeadroomBytes: 8 * mib }))
    .toBe((WIND_CACHE_CAPACITY_BYTES - 8 * mib) + 30 * WIND_FRAME_PREPARED_BYTES + 8 * mib);
  expect(windHorizonProtectedBytes({ totalFrames: 40, readyFrames: 40, numericAllocatedBytes: 12 * mib })).toBe(0);
});
