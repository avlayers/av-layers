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

it('cancels retry timers and clears missing-part tracking when aborted', async () => {
  const controller = new AbortController();
  const onFail = vi.fn();
  const load = vi.fn(async () => {
    throw new Error('offline');
  });
  const pending = loadWithRetry(load, onFail, controller.signal);
  await vi.advanceTimersByTimeAsync(10);
  expect([load.mock.calls.length, onFail.mock.calls.length, hasMissingParts()]).toEqual([1, 1, true]);
  expect(vi.getTimerCount()).toBe(1);

  const reason = new Error('disposed');
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect([hasMissingParts(), vi.getTimerCount()]).toEqual([false, 0]);

  await vi.advanceTimersByTimeAsync(60_000);
  expect(load).toHaveBeenCalledTimes(1);
});

it('rejects immediately on a pre-aborted signal without calling load or onFail', async () => {
  const controller = new AbortController();
  const reason = new Error('already gone');
  controller.abort(reason);
  const load = vi.fn(async () => 'ok');
  const onFail = vi.fn();
  await expect(loadWithRetry(load, onFail, controller.signal)).rejects.toBe(reason);
  expect([load.mock.calls.length, onFail.mock.calls.length, hasMissingParts(), vi.getTimerCount()]).toEqual([
    0,
    0,
    false,
    0
  ]);
});
