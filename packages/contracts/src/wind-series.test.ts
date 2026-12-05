import { expect, it } from 'vitest';
import { seriesPartSlots, seriesWindow } from './wind-series.ts';

it('sizes windows to half a frame pack and parts to 32 MiB of whole chunks', () => {
  // Fine, field, lift and overview chunks as published, then the largest chunk a frame may hold.
  expect([40_960, 12_288, 6_144, 5_120, 256 * 1024].map(seriesWindow)).toEqual([6, 12, 12, 12, 1]);
  expect([40_960, 12_288, 6_144, 5_120, 256 * 1024].map(seriesPartSlots)).toEqual([136, 227, 455, 512, 128]);
  for (const bytes of [40_960, 12_288, 256 * 1024]) expect(seriesPartSlots(bytes) * seriesWindow(bytes) * bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
});
