import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadWithRetry } from './retry.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('tries again until it succeeds, with increasing pauses', async () => {
  const times: number[] = [];
  const start = Date.now();
  let got = '';
  void loadWithRetry(async () => {
    times.push((Date.now() - start) / 1000);
    if (times.length < 8) throw new Error('gone');
    return 'here';
  }).then(value => {
    got = value;
  });
  await vi.advanceTimersByTimeAsync(200_000);
  expect([got, times]).toEqual(['here', [0, 1, 3, 7, 15, 31, 61, 91]]);
});
