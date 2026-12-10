import { expect, it } from 'vitest';
import { createServices } from './services';

it('gives the launch gust its own 2 MiB cache, emptied with the wind and map caches', () => {
  const services = createServices(), caches = [services.windCache, services.mapCache, services.gustCache];
  const ready = () => caches.map(cache => cache.hasReady('https://api.test/chunk', 8));
  expect([services.gustCache.capacityBytes, new Set(caches).size]).toEqual([2 * 1024 * 1024, 3]);
  for (const cache of caches) cache.seedReady('https://api.test/chunk', new Uint8Array(8), Date.now() + 60_000);
  expect(ready()).toEqual([true, true, true]);
  services.clearCaches();
  expect(ready()).toEqual([false, false, false]);
  services.forecastScheduler.dispose();
});
