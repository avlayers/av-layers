import { expect, it, vi } from 'vitest';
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

it('pairs only live matching map and wind fine fills within one service', async () => {
  const services = createServices(), { windCache, mapCache, gustCache, preparationBudget } = services;
  const url = 'https://api.test/v1/models/rrfs/runs/build/data/f008/fine/659', expires = Date.now() + 60_000;
  const first = windCache.take(url, 8, expires);
  const fill = windCache.start([first], async () => null);
  const joined = mapCache.take(url, 8, expires, true, true, 'fine');
  expect(joined).toBe(first);
  mapCache.release(joined);
  for (const other of [url.replace('api.test', 'mirror.test'), url.replace('rrfs', 'gfs'), url.replace('build', 'older'),
    url.replace('f008', 'f016'), url.replace('fine', 'wind'), url.replace('659', '660')]) {
    const isolated = mapCache.take(other, 8, expires, true, true, 'fine');
    expect(isolated).not.toBe(first);
    mapCache.release(isolated);
  }
  for (const isolated of [gustCache.take(url, 8, expires, true, true, 'fine'), mapCache.take(url, 8, expires - 1, true, true, 'fine'),
    mapCache.take(url, 16, expires, true, true, 'fine')]) {
    expect(isolated).not.toBe(first);
    isolated.cache.release(isolated);
  }
  windCache.release(first);
  await fill.promise;
  expect(preparationBudget.used).toBe(0);
  services.forecastScheduler.dispose();
});

it.each(['controlled', 'denied'])('keeps independent fine reads when worker access is %s', async state => {
  const services = createServices(), { windCache, mapCache } = services;
  const expires = Date.now() + 60_000, url = 'https://api.test/v1/models/rrfs/runs/build/data/f008/fine/';
  const entries = [0, 1, 2].map(tile => windCache.take(url + tile, 8, expires));
  const fill = windCache.start(entries, async () => null);
  vi.stubGlobal('navigator', { onLine: true, get serviceWorker() {
    if (state === 'denied') throw new DOMException('Storage denied', 'SecurityError');
    return { controller: {} };
  } });
  try {
    const subset = [0, 1].map(tile => mapCache.take(url + tile, 8, expires, true, true, 'fine'));
    for (const entry of subset) {
      expect(entry.cache).toBe(mapCache);
      mapCache.release(entry);
    }
  } finally {
    vi.unstubAllGlobals();
    for (const entry of entries) windCache.release(entry);
    await fill.promise;
    services.forecastScheduler.dispose();
  }
});
