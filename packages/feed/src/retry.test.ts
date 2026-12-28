import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearMissingPart, hasMissingParts, loadWithRetry, markMissingPart } from './retry.ts';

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
  await vi.advanceTimersByTimeAsync(50_000);
  expect(hasMissingParts()).toBe(true);
  await vi.advanceTimersByTimeAsync(150_000);
  expect(hasMissingParts()).toBe(false);
  expect([got, times]).toEqual(['here', [0, 1, 3, 7, 15, 31, 61, 91]]);
});

it('tracks manually marked missing lazy chunks until cleared', () => {
  const token = Symbol('lazy');
  try {
    markMissingPart(token);
    expect(hasMissingParts()).toBe(true);
    clearMissingPart(token);
    expect(hasMissingParts()).toBe(false);
  } finally {
    clearMissingPart(token);
  }
});
