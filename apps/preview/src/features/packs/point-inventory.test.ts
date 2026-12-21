import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createPacks } from './packs';
import { inventory, nearestHeld } from './point-inventory';
import { markPoint, openPackStore, writePoint, type Pack } from './pack-store';

const here = { lat: 0, lon: 179.99 }, near = { lat: 0, lon: -179.99 }, far = { lat: 0, lon: 179.9 };
const run = { model: 'gfs', buildId: 'held', cycle: '2026-12-16T12:00:00Z', held: true, throughMs: 3_600_000 };
const area: Pack = { id: 'area', name: 'Area', bounds: [179, -1, -179, 1], detail: [], createdAt: 0, builds: [run], points: [here, near, far] };

afterEach(async () => { await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });

it('keeps additions on refresh, deduplicates five-decimal keys and preserves the old set at quota', async () => {
  const db = await openPackStore();
  const old = { ...area, added: [here], points: [here] };
  await db.put('packs', old);
  const caches = {
    open: async () => ({ match: async () => Response.json({ manifest: { frames: [{ id: 'f001' }] } }) }),
    keys: async () => []
  } as unknown as CacheStorage;
  const fetch = vi.fn(async () => { throw new Error('unexpected'); });
  const packs = createPacks({ caches, api: 'https://api.test', origin: 'https://test', now: () => 0,
    storage: { estimate: async () => ({ usage: 100, quota: 100 }) }, fetch });
  try {
    await packs.retitle({ launches: [], recent: [], route: null });
    expect(packs.state.value.packs[0]?.points).toEqual([here]);
    await packs.addPoint(area.id, { ...here, lon: here.lon + 0.000001 });
    await packs.addPoint(area.id, { lat: 0, lon: 0 });
    expect(packs.state.value.failed).toBeNull();
    await packs.addPoint(area.id, near, '0,179.99');
    expect(packs.state.value.failed).toBe('full');
    expect((await db.get('packs', area.id))?.added).toEqual([here]);
    expect(fetch).not.toHaveBeenCalled();
  } finally { packs.dispose(); db.close(); }
});

it('checks the active run and exact frame, skips a rounded self match and crosses the date line', async () => {
  const db = await openPackStore();
  await db.put('packs', area);
  const response = { frames: [{ id: 'f001' }] };
  for (const point of [here, near, far]) {
    await writePoint(db, 'held', 'sample', point, response);
    if (point !== near) await writePoint(db, 'held', 'profile', point, response);
    await markPoint(db, 'held', point);
  }
  const pin = { ...here, lon: here.lon + 0.000001 };
  const find = () => nearestHeld(pin, 'gfs', 'held', 'f001', 0);
  expect((await find())?.point).toEqual(far);
  await writePoint(db, 'held', 'profile', near, response);
  db.close();
  const manifest = { frames: [{ id: 'f001', validTime: run.cycle }] };
  vi.stubGlobal('caches', { open: async () => ({ match: async () => Response.json({ manifest }) }) });
  try {
    const rows = await inventory(area, new Date(run.cycle).toISOString(), 0, 'https://api.test');
    expect(rows[0]?.models[0]?.status).toBe('Ready');
  } finally { vi.unstubAllGlobals(); }
  expect((await find())?.point).toEqual(near);
  expect((await find())?.metres).toBeCloseTo(2224, -1);
  expect(await nearestHeld(pin, 'gfs', 'held', 'f002', 0)).toBeNull();
  expect(await nearestHeld(pin, 'gfs', 'old', 'f001', 0)).toBeNull();
  expect(await nearestHeld(pin, 'gfs', 'held', 'f001', 7_200_000)).toBeNull();
  const store = await openPackStore();
  await store.put('meta', JSON.stringify([['held', run.throughMs]]), 'withdrawn');
  store.close();
  expect(await find()).toBeNull();
  expect((await inventory(area, run.cycle, 0, 'https://api.test'))[0]?.models).toEqual([]);
});
