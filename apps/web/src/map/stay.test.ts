import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createStay } from './stay.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it('clears its pending timer when end() is called before expiry', () => {
  const stay = createStay();
  const redraw = vi.fn();
  expect(stay.mayGoOn(redraw)).toBe(true);
  expect(vi.getTimerCount()).toBe(1);
  stay.end();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(500);
  expect(redraw).not.toHaveBeenCalled();
});

it('expires without re-arming during the expiry redraw, and allows grace on the next cycle', () => {
  const stay = createStay();
  const calls: boolean[] = [];
  const redraw = vi.fn(() => {
    calls.push(stay.mayGoOn(redraw));
  });
  expect(stay.mayGoOn(redraw)).toBe(true);
  expect(vi.getTimerCount()).toBe(1);

  vi.advanceTimersByTime(300);
  expect(redraw).toHaveBeenCalledTimes(1);
  expect(calls).toEqual([false]);
  expect(vi.getTimerCount()).toBe(0);

  /* advancing further does not loop */
  vi.advanceTimersByTime(1000);
  expect(redraw).toHaveBeenCalledTimes(1);

  /* a subsequent unrelated load gets a fresh grace period */
  expect(stay.mayGoOn(redraw)).toBe(true);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(300);
  expect(redraw).toHaveBeenCalledTimes(2);
  expect(calls).toEqual([false, false]);
  expect(vi.getTimerCount()).toBe(0);
});

it('expires cleanly even if setTimeout fires before performance.now() reaches until', () => {
  const stay = createStay();
  let now = 1000;
  const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const calls: boolean[] = [];
    const redraw = vi.fn(() => {
      calls.push(stay.mayGoOn(redraw));
    });
    expect(stay.mayGoOn(redraw)).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    /* simulate 0.5 ms early timer jitter: setTimeout fires at 300 ms while performance.now() is still < 1300 */
    now = 1299.5;
    vi.advanceTimersByTime(300);
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([false]);
    expect(vi.getTimerCount()).toBe(0);

    /* next cycle still expires when redraw is deferred (e.g., rAF), then re-enables grace */
    const deferred = vi.fn();
    expect(stay.mayGoOn(deferred)).toBe(true);
    vi.advanceTimersByTime(300);
    expect(deferred).toHaveBeenCalledTimes(1);
    /* deferred rAF runs later: still observes expiry without re-arming */
    expect(stay.mayGoOn(deferred)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    /* subsequent cycle gets a fresh grace period */
    expect(stay.mayGoOn(deferred)).toBe(true);
    stay.end();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    spy.mockRestore();
  }
});
