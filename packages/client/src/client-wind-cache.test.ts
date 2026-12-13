import { expect, it } from 'vitest';
import { WindDataCache } from './client-wind-cache.ts';

const url = 'https://api.test/v1/models/m/runs/b/data/f001/field-star-rating/7', bytes = 4096, later = () => Date.now() + 60_000;

it('serves a fresh entry for a chunk whose cancelled fill is still settling, and keeps it when that fill ends', async () => {
  const cache = new WindDataCache();
  const first = cache.take(url, bytes, later());
  let finish!: () => void;
  const pending = cache.start([first], () => new Promise(resolve => { finish = () => resolve(null); }));
  cache.release(first);
  expect(pending.controller.signal.aborted).toBe(true);
  // A quick jump back asks for the same chunk before the cancelled read has settled.
  const second = cache.take(url, bytes, later());
  expect(second).not.toBe(first);
  expect(cache.allocatedBytes).toBe(bytes);
  await Promise.resolve(); finish(); await pending.promise;
  second.used = bytes;
  expect(cache.hasReady(url, bytes)).toBe(true);
  expect(cache.allocatedBytes).toBe(bytes);
  cache.release(second);
  expect(cache.take(url, bytes, later())).toBe(second);
});

it('finds ready chunks by URL and forgets removed ones', () => {
  const cache = new WindDataCache();
  const entry = cache.take(url, bytes, later());
  expect(cache.hasReady(url, bytes)).toBe(false);
  entry.used = bytes; cache.release(entry);
  expect(cache.hasReady(url, bytes)).toBe(true);
  expect(cache.hasReady(url, bytes * 2)).toBe(false);
  expect(cache.evictUnreferenced()).toBe(bytes);
  expect(cache.hasReady(url, bytes)).toBe(false);
  expect(cache.allocatedBytes).toBe(0);
});
