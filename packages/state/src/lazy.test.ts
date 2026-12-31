import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { lazy, lazyUntilLoaded, loaded } from './lazy.ts';
import { S } from './state.ts';

vi.mock('./frames.ts', () => ({ render: () => {} }));
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const failsOnce = () =>
  vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('part');

it('leaves the view of a part that has not loaded, and tries again at the next use', async () => {
  const [part, close] = [lazy(failsOnce()), vi.fn()];
  expect(loaded(part, close)).toBeNull();
  await vi.advanceTimersByTimeAsync(0);
  expect([close.mock.calls.length, S.message?.words, part.isLoading]).toEqual([1, 'Not loaded', false]);
  loaded(part, close);
  await vi.advanceTimersByTimeAsync(0);
  expect(loaded(part, close)).toBe('part');
});
it('keeps a view that does without its part, which is tried again by itself', async () => {
  const load = failsOnce();
  const part = lazyUntilLoaded(load);
  loaded(part);
  await vi.advanceTimersByTimeAsync(0);
  expect([loaded(part), load.mock.calls.length, S.message?.words]).toEqual([null, 1, 'Not loaded']);
  await vi.advanceTimersByTimeAsync(2000);
  expect([loaded(part), load.mock.calls.length]).toEqual(['part', 2]);
});
