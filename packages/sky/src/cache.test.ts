import { expect, it, vi } from 'vitest';
import { Cache } from './cache.ts';

it('makes a result once', () => {
  const cache = new Cache<string, object>(2);
  const make = vi.fn(() => ({}));
  expect(cache.of('a', make)).toBe(cache.of('a', make));
  expect(make).toHaveBeenCalledTimes(1);
  cache.clear();
  cache.of('a', make);
  expect(make).toHaveBeenCalledTimes(2);
});
it('makes it again for other inputs', () => {
  const cache = new Cache<string, object>(2);
  const input = {};
  const first = cache.of('a', () => ({}), [input, 1]);
  expect(cache.of('a', () => ({}), [input, 1])).toBe(first);
  expect(cache.of('a', () => ({}), [input, 2])).not.toBe(first);
  expect(cache.of('a', () => ({}), [{}, 2])).not.toBe(first);
});
it('does not store null or undefined', () => {
  const cache = new Cache<string, number>(2);
  expect(cache.of('a', () => undefined)).toBeUndefined();
  expect(cache.of('a', () => null)).toBeNull();
  expect(cache.of('a', () => 0)).toBe(0);
  expect(cache.of('a', () => 1)).toBe(0);
});
it('keeps the results in use and forgets the others', () => {
  const cache = new Cache<number, number>(3);
  cache.put(-1, -1);
  for (let i = 0; i < 100; i++) {
    cache.put(i, i);
    expect(cache.get(-1)).toBe(-1);
    expect([i, i - 1].map(key => cache.get(Math.max(key, 0)))).toEqual([i, Math.max(i - 1, 0)]);
  }
  expect(Array.from({ length: 94 }, (_, i) => cache.get(i)).every(value => value === undefined)).toBe(true);
});
