import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { SITE_TILES } from '@av/client/site-version';
import { fixtureProfileBuild, fixturePointFetch } from '~tests/client-point-fixture';
import { fixtureLatest } from '~tests/forecast-fixture';
import { NO_SETTINGS } from '~tests/pack-download-fixture';
import { heldWindgrams, inventory, withPointCoverage } from './inventory';
import { createPacks } from './session';
import { hasPoint, markPoint, openPackStore, packWhole, pointKey, servedBuilds, writePoint, type Pack } from './store';

const pinned = fixtureProfileBuild({ frameHours: [1, 2, 3] }), { manifest } = pinned;
const point = { lat: 45, lon: 6 }, second = { lat: 45.3, lon: 6.2 };
const api = 'https://api.test', now = Date.parse(manifest.cycle), hour = 3600000;
const run = { model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle, throughMs: now + hour, held: true, verified: true };
const base: Pack = { id: 'area', name: 'Area', bounds: [5, 44, 7, 46], detail: [], createdAt: now, siteVersion: SITE_TILES.version,
  airspaceTag: '', whole: true, map: true, checkedAt: now, builds: [run], points: [point] };
const caches = {
  open: async () => ({
    keys: async () => [],
    match: async (url: string) => url.startsWith(api) ? Response.json(fixtureLatest(manifest, api)) : undefined
  }),
  keys: async () => []
} as unknown as CacheStorage;
const frame = manifest.frames[0]!;
const status = async (packs: readonly Pack[], at: number) =>
  (await inventory(packs[0]!, packs, frame.validTime, at, api))[0]?.models[0]?.status;

afterEach(async () => {
  vi.unstubAllGlobals();
  await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; });
});

it.each([true, false])('switches the Windgram count and completeness with the served build on expiry (first held: %s)', async first => {
  const db = await openPackStore();
  vi.stubGlobal('caches', caches);
  try {
    const old = { ...run, buildId: 'old', cycle: new Date(now - hour).toISOString(), throughMs: now };
    const ready = first ? old : run;
    await writePoint(db, ready.buildId, 'profile', point, { frames: [{ id: frame.id }] });
    await markPoint(db, ready.buildId, point);
    const one = { ...base, builds: [old, run] }, two = { ...base, id: 'second', points: [], builds: [old] };
    const packs = await withPointCoverage(db.transaction('points').store, [one, two], now);
    for (const at of [now, now + hour]) {
      const served = servedBuilds(packs, at), has = served.get(run.model) === ready.buildId;
      expect(await status(packs, at)).toBe(has ? 'Ready' : 'Queued');
      expect(packWhole(packs[0]!, '', at, served)).toBe(has);
      expect(heldWindgrams(packs[0]!, at, served)).toBe(has ? 1 : 0);
    }
  } finally { db.close(); }
});

it.each(['points', 'wind', 'map', 'moved', 'staged', 'expired', 'unchecked', 'multiple', 'interrupted', 'replaced', 'stale assets'])('persists only verified point repairs (%s)', async what => {
  const db = await openPackStore();
  vi.stubGlobal('caches', caches);
  const targets = what === 'multiple' ? [point, second] : [point];
  const missing = { points: targets.map(pointKey), ...what === 'wind' ? { wind: ['f001'] } : {} };
  const builds = [{ ...run, missing, heldAt: what === 'interrupted' ? now + 1 : now }];
  let at = now;
  const { checkedAt, ...partial } = base;
  const pack = {
    ...partial, ...(what === 'unchecked' ? {} : { checkedAt }), points: targets, whole: false, map: what !== 'map', moved: what === 'moved',
    builds: what === 'staged' ? [...builds, { ...run, buildId: 'staged', held: false }] : builds
  };
  await db.put('packs', pack);
  const packs = createPacks({
    api, origin: 'https://app.test', airspaceTag: what === 'stale assets' ? 'new' : '', caches, settings: NO_SETTINGS, now: () => at,
    fetch: async url => {
      if (what === 'replaced') await db.put('packs', { ...pack, name: 'Replacement' });
      if (what === 'expired') at = now + 3 * hour;
      return Response.json(fixturePointFetch(pinned, String(url)));
    }
  });
  const listed = () => packs.state().packs;
  const whole = () => packWhole(listed()[0]!, '', at, servedBuilds(listed(), at));
  try {
    await packs.retitle({ launches: [], recent: targets, route: null });
    expect(whole()).toBe(false);
    expect(await status(listed(), at)).toBe('Queued');
    await packs.addPoint(pack.id, point);
    expect(whole()).toBe(what === 'points');
    if (what === 'expired') return;
    expect(await hasPoint(db, run.buildId, point)).toBe(true);
    expect(await status(listed(), at)).toBe('Ready');
    const stored = (await db.get('packs', pack.id))!;
    expect(stored.whole).toBe(what === 'points');
    const current = stored.builds.find(b => b.buildId === run.buildId)!;
    if (what === 'replaced') {
      expect(stored.name).toBe('Replacement');
      expect(current.missing?.points).toEqual([pointKey(point)]);
    } else if (what === 'multiple') {
      expect(current.missing?.points).toEqual([pointKey(second)]);
      await packs.addPoint(pack.id, second);
      expect(whole()).toBe(true);
    } else {
      expect(current.missing?.points).toBeUndefined();
      if (what === 'wind') expect(current.missing?.wind).toEqual(['f001']);
    }
  } finally { packs.dispose(); db.close(); }
});
