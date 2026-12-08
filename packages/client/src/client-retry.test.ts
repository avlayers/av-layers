import { expect, it, vi } from 'vitest';
import { retryDelayMs, waitForRetry } from './client-retry.ts';

it('uses the larger recovery interval for seconds, HTTP dates and backoff', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  expect(retryDelayMs('10', 400, now)).toBe(10_000);
  expect(retryDelayMs('Tue, 08 Dec 2026 12:00:05 GMT', 400, now)).toBe(5_000);
  for (const value of [null, '', 'bad', '-1', '0', 'Tue, 08 Dec 2026 11:59:59 GMT']) expect(retryDelayMs(value, 400, now)).toBe(400);
});

it('cancels a retry wait without leaving a timer', async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const wait = expect(waitForRetry(10_000, controller.signal)).rejects.toThrow('changed');
    controller.abort(new Error('changed'));
    await wait;
    expect(vi.getTimerCount()).toBe(0);
    await expect(waitForRetry(2 ** 31, new AbortController().signal)).rejects.toThrow('timer budget');
  } finally { vi.useRealTimers(); }
});
