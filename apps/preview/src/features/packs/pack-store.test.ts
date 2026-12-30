import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ASSET_CACHE,
  buildCache,
  buildMissing,
  deviceDecisions,
  hasPoint,
  markPoint,
  openPackStore,
  PACK_DATABASE,
  packAge,
  packAssetsCurrent,
  packRetained,
  packWhole,
  pointKey,
  readPoint,
  readTiles,
  selectHeldBuilds,
  servedBuilds,
  storedTiles,
  sweepPackStore,
  trimPacks,
  withdrawn,
  writeFrame,
  writePoint,
  writeTiles,
  type Pack,
  type PackBuild,
  type PackPoint,
  type PackStore
} from './pack-store';

const release = vi.hoisted(() => ({ airspaceTag: '', siteVersion: 'site-v1' }));
vi.mock('../airspace/airspace-release', () => ({ get AIRSPACE_TAG() { return release.airspaceTag; }, AIRSPACE_MIN_ZOOM: 7 }));
vi.mock('@av/client/site-version', () => ({ SITE_TILES: { get version() { return release.siteVersion; } } }));

let db: PackStore;

beforeEach(async () => { db = await openPackStore(); });
afterEach(async () => {
  release.airspaceTag = '';
  release.siteVersion = 'site-v1';
  db.close();
  await new Promise(resolve => { indexedDB.deleteDatabase(PACK_DATABASE).onsuccess = resolve; });
});

it('tracks only committed chunks when a span overrides the default frame', async () => {
  const held = new Set<string>();
  const span = { kind: 'fine', first: 7, span: new Uint8Array([1, 2]), tileBytes: 1 };
  await writeFrame(db, 'a', 'f001', [span, { ...span, frame: 'f002' }], held);
  const stored = await storedTiles(db, 'a');
  expect(stored).toEqual(new Set(['f001/fine/7', 'f001/fine/8', 'f002/fine/7', 'f002/fine/8']));
  expect(held).toEqual(stored);
  db.close();
  await expect(writeFrame(db, 'a', 'f003', [span], held)).rejects.toMatchObject({ name: 'InvalidStateError' });
  expect(held).toEqual(stored);
});

function cacheStorage(names: string[]) {
  const held = new Set(names);
  return {
    held,
    keys: async () => [...held],
    delete: async (name: string) => held.delete(name)
  };
}

it('retains a legacy writer’s exclusion through repetition, later activation and a stored catalog', async () => {
  const now = Date.now(), expiry = now + 5_000;
  await trimPacks(db, now, [['b', expiry, 'gfs', [1, 2], 'a'], ['a', expiry, 'gfs', [1, 2], 'a']]);
  const simple = withdrawn(await db.get('meta', 'withdrawn'));
  expect(simple).toEqual(new Map([['b', expiry]]));
  await db.put('meta', JSON.stringify([...simple]), 'withdrawn');
  await db.put('meta', JSON.stringify({ models: [{ latestBuildId: 'a', rolledBackFrom: ['b'], activation: [1, 2] }] }), 'catalog');
  await trimPacks(db, now, [['b', expiry, 'gfs', [1, 2], 'a'], ['b', expiry, 'gfs', [1, 3], 'b']]);
  expect(withdrawn(await db.get('meta', 'withdrawn'))).toEqual(simple);
  const entries = [...await deviceDecisions(db)];
  expect(entries.find(([id]) => id === 'b')).toEqual(['b', expiry, undefined, undefined, 'a']);
  await trimPacks(db, expiry);
  expect([...await deviceDecisions(db)]).toEqual([]);
});

const gfsBuild = (buildId: string, now: number): PackBuild => ({
  model: 'gfs',
  buildId,
  cycle: '2026-12-03T12:00:00.000Z',
  throughMs: now + 72 * 3_600_000,
  held: true,
  heldAt: now - 60_000
});

const makePack = (id: string, bounds: Pack['bounds'], points: readonly PackPoint[], builds: readonly PackBuild[], now: number): Pack => ({
  id,
  name: id,
  bounds,
  detail: [],
  points,
  airspaceTag: release.airspaceTag,
  siteVersion: release.siteVersion,
  createdAt: now - 60_000,
  builds
});

it('withdraws held and partial runs across packs and sweeps their data and expired exclusions', async () => {
  const now = Date.UTC(2026, 11, 3, 18);
  const restored = gfsBuild('00Z', now);
  const displaced = { ...gfsBuild('06Z', now), cycle: '2026-12-03T18:00:00.000Z' };
  const both = makePack('both', [0, 0, 1, 1], [], [restored, displaced], now);
  const partial = { ...both, id: 'partial', builds: [{ ...displaced, held: false, throughMs: displaced.throughMs - 3_600_000 }] };
  for (const pack of [both, partial]) await db.put('packs', pack);
  expect(servedBuilds([both], now).get('gfs')).toBe('06Z');
  await trimPacks(db, now, [['06Z', now + 86_400_000, 'gfs']]);
  const blocked = withdrawn(await db.get('meta', 'withdrawn'));
  expect(blocked.get('06Z')).toBe(displaced.throughMs + 3_600_000);
  expect(servedBuilds([both], now, blocked).get('gfs')).toBe('00Z');
  expect(selectHeldBuilds([partial], now, blocked).latest.size).toBe(0);
  expect((await db.get('packs', 'partial'))!.builds).toEqual([]);
  // A tab that started before the rollback can still hold an old copy.
  await db.put('packs', both);
  const caches = cacheStorage([buildCache('00Z'), buildCache('06Z')]);
  await sweepPackStore(db, caches, now);
  expect((await db.get('packs', 'both'))!.builds).toEqual([restored]);
  expect([...caches.held]).toEqual([buildCache('00Z')]);
  await sweepPackStore(db, caches, displaced.throughMs + 3_600_000);
  expect(withdrawn(await db.get('meta', 'withdrawn')).size).toBe(0);
});

const pointBody = (frameIds: readonly string[]) => ({
  model: 'gfs',
  frames: frameIds.map(id => ({ id, layers: { wind: { speed: 5 } } }))
});

it('deleting one disjoint pack sweeps its unreferenced saved-point frames on a shared GFS build while retaining the surviving pack\'s points and tiles', async () => {
  const now = Date.UTC(2026, 11, 3, 18, 0, 0);
  const buildId = 'gfs-20261203T120000Z';
  const build = gfsBuild(buildId, now);
  const nzPoint: PackPoint = { lat: -45.0312, lon: 168.6626 };
  const utahPoint: PackPoint = { lat: 40.4555, lon: -111.9022 };
  const frames = ['f000', 'f003', 'f006'];

  await db.put('packs', makePack('nz', [168, -46, 169, -44], [nzPoint], [build], now));
  await db.put('packs', makePack('utah', [-113, 39, -111, 41], [utahPoint], [build], now));

  for (const pt of [nzPoint, utahPoint]) {
    await writePoint(db, buildId, 'profile', pt, pointBody(frames));
    await writePoint(db, buildId, 'sample', pt, pointBody(frames));
    await markPoint(db, buildId, pt);
  }
  const tileBytes = new Uint8Array(64).fill(7);
  await writeTiles(db, buildId, 'f000', 'lift-2', 0, tileBytes, 64);

  const caches = cacheStorage([ASSET_CACHE, buildCache(buildId)]);

  await db.delete('packs', 'nz');
  await sweepPackStore(db, caches, now);

  expect(await hasPoint(db, buildId, nzPoint)).toBe(false);
  expect(await readPoint(db, buildId, 'profile', nzPoint, frames, ['wind'])).toBeNull();
  expect(await readPoint(db, buildId, 'sample', nzPoint, frames, ['wind'])).toBeNull();

  expect(await hasPoint(db, buildId, utahPoint)).toBe(true);
  expect(await readPoint(db, buildId, 'profile', utahPoint, frames, ['wind'])).not.toBeNull();
  expect(await readPoint(db, buildId, 'sample', utahPoint, frames, ['wind'])).not.toBeNull();

  const remainingPointKeys = await db.getAllKeys('points');
  expect(remainingPointKeys.every(key => key[2] === pointKey(utahPoint))).toBe(true);
  expect(remainingPointKeys).toHaveLength(1 + 2 * (1 + frames.length));

  expect(await readTiles(db, buildId, 'f000', 'lift-2', 0, 0)).toEqual(tileBytes);
  expect([...caches.held].sort()).toEqual([ASSET_CACHE, buildCache(buildId)].sort());
});

it('retains a point whose coordinate key shares a string prefix with a swept point', async () => {
  const now = Date.UTC(2026, 11, 3, 18, 0, 0);
  const buildId = 'gfs-20261203T120000Z';
  const build = gfsBuild(buildId, now);
  const shorter: PackPoint = { lat: 45.5, lon: 6.5 };
  const longer: PackPoint = { lat: 45.5, lon: 6.51 };
  const frames = ['f000', 'f003'];

  await db.put('packs', makePack('keep', [6, 45, 7, 46], [longer], [build], now));
  for (const pt of [shorter, longer]) {
    await writePoint(db, buildId, 'profile', pt, pointBody(frames));
    await markPoint(db, buildId, pt);
  }

  await sweepPackStore(db, cacheStorage([buildCache(buildId)]), now);

  expect(await hasPoint(db, buildId, shorter)).toBe(false);
  expect(await readPoint(db, buildId, 'profile', shorter, frames, ['wind'])).toBeNull();
  expect(await hasPoint(db, buildId, longer)).toBe(true);
  expect(await readPoint(db, buildId, 'profile', longer, frames, ['wind'])).not.toBeNull();
});

it('retains shared points while another pack references them and sweeps everything once the last pack goes', async () => {
  const now = Date.UTC(2026, 11, 3, 18, 0, 0);
  const buildId = 'gfs-20261203T120000Z';
  const build = gfsBuild(buildId, now);
  const shared: PackPoint = { lat: 46.2, lon: 7.1 };
  const exclusive: PackPoint = { lat: 45.9, lon: 6.9 };
  const frames = ['f000'];

  await db.put('packs', makePack('a', [6, 45, 8, 47], [shared, exclusive], [build], now));
  await db.put('packs', makePack('b', [6, 45, 8, 47], [shared], [build], now));
  for (const pt of [shared, exclusive]) {
    await writePoint(db, buildId, 'profile', pt, pointBody(frames));
    await markPoint(db, buildId, pt);
  }
  await writeTiles(db, buildId, 'f000', 'fine', 0, new Uint8Array(64).fill(3), 64);
  const caches = cacheStorage([ASSET_CACHE, buildCache(buildId)]);

  await db.delete('packs', 'a');
  await sweepPackStore(db, caches, now);

  expect(await hasPoint(db, buildId, exclusive)).toBe(false);
  expect(await hasPoint(db, buildId, shared)).toBe(true);

  await db.delete('packs', 'b');
  await sweepPackStore(db, caches, now);

  expect(await db.getAllKeys('points')).toEqual([]);
  expect(await db.getAllKeys('tiles')).toEqual([]);
  expect([...caches.held]).toEqual([]);
});

it('withholds packWhole when a live build records missing lift chunks or route blocks', () => {
  const now = Date.UTC(2026, 11, 3, 18, 0, 0);
  const buildId = 'gfs-20261203T120000Z';
  const complete = gfsBuild(buildId, now);
  const missingLift: PackBuild = { ...complete, missing: { lift: ['f000/lift-2/0'] } };
  const missingRoute: PackBuild = { ...complete, missing: { route: ['0,0@0'] } };
  const emptyMissing: PackBuild = { ...complete, missing: { lift: [], route: [] } };

  expect(buildMissing(complete)).toBe(false);
  expect(buildMissing(emptyMissing)).toBe(false);
  expect(buildMissing(missingLift)).toBe(true);
  expect(buildMissing(missingRoute)).toBe(true);

  const wholePack = { ...makePack('route', [6, 45, 7, 46], [], [complete], now), whole: true };
  const liftIncomplete = { ...wholePack, builds: [missingLift] };
  const routeIncomplete = { ...wholePack, builds: [missingRoute] };
  const legacyRouteIncomplete = makePack('route', [6, 45, 7, 46], [], [missingRoute], now);
  const served = servedBuilds([wholePack], now);

  expect(packWhole(wholePack, now, served)).toBe(true);
  expect(packWhole({ ...wholePack, builds: [emptyMissing] }, now, served)).toBe(true);
  expect(packWhole(liftIncomplete, now)).toBe(false);
  expect(packWhole(liftIncomplete, now, served)).toBe(false);
  expect(packWhole(routeIncomplete, now)).toBe(false);
  expect(packWhole(routeIncomplete, now, served)).toBe(false);
  expect(packWhole(legacyRouteIncomplete, now, served)).toBe(false);
});

const H = 3_600_000, at = Date.UTC(2026, 11, 6, 12);
const run = (heldAt: number | undefined, more: Partial<PackBuild> = {}): PackBuild => ({ model: 'gfs', buildId: `b${heldAt}`, cycle: '2026-12-06T06:00:00.000Z', throughMs: at, held: true, heldAt, ...more });
const synced = (ago: number) => ({ createdAt: 0, syncedAt: at - ago, builds: [run(0)] });
it.each([
  ['20 s after its sync', synced(20_000), 'just now'],
  ['a minute after', synced(60_000), '1 min ago'],
  ['59 min 59 s after', synced(59 * 60_000 + 59_000), '59 min ago'],
  ['an hour after', synced(H), '1 h ago'],
  ['47 h after', synced(47 * H), '47 h ago'],
  ['48 h after', synced(48 * H), '2 d ago'],
  ['9 days after', synced(216 * H), '9 d ago'],
  ['no timed sync: its newest held run', { createdAt: 0, builds: [run(at - 2 * H), run(at - 600_000), run(at - 1_000, { held: false })] }, '10 min ago'],
  ['a run stored after its last finished sync', { createdAt: 0, syncedAt: at - 48 * H, builds: [run(at - 300_000)] }, '5 min ago'],
  ['a run without heldAt: the pack\'s creation', { createdAt: at - 72 * H, builds: [run(undefined)] }, '3 d ago'],
  ['no held run', { createdAt: at, syncedAt: at, builds: [run(at, { held: false })] }, null],
  ['a clock set back', { createdAt: at, syncedAt: at + 5_000, builds: [run(at)] }, 'just now'],
  // A retained run (its model dropped out) gives its own age, whatever the sync stamp or a fresher model beside it.
  ['a retained run checked now', { createdAt: 0, syncedAt: at, builds: [run(at - 6 * H, { retained: true })] }, '6 h ago'],
  ['a retained run beside a fresh model', { createdAt: 0, syncedAt: at, builds: [run(at - 6 * H, { retained: true }), run(at, { model: 'icon-eu' })] }, '6 h ago'],
  ['a retained run without heldAt: its cycle', { createdAt: 0, syncedAt: at, builds: [run(undefined, { retained: true, cycle: new Date(at - 6 * H).toISOString() })] }, '6 h ago']
] as const)('packAge: %s', (_label, pack, age) => {
  expect(packAge(pack, at)).toBe(age);
});

it('marks a pack retained while any of its runs is', () => {
  const pack = (...builds: PackBuild[]) => makePack('alps', [6, 45, 7, 46], [], builds, at);
  expect(packRetained(pack(run(at - 6 * H, { retained: true }), run(at, { model: 'icon-eu' })))).toBe(true);
  expect(packRetained(pack(run(at)))).toBe(false);
});

it('invalidates packWhole when AIRSPACE_TAG or SITE_TILES.version changes and handles empty AIRSPACE_TAG', () => {
  const now = Date.UTC(2026, 11, 3, 18, 0, 0);
  const complete = gfsBuild('gfs-20261203T120000Z', now);
  release.airspaceTag = 'airspace-2026-12-14-7';
  release.siteVersion = 'site-v1';

  const currentPack: Pack = { ...makePack('alps', [6, 45, 7, 46], [], [complete], now), whole: true };
  const served = servedBuilds([currentPack], now);
  expect(packAssetsCurrent(currentPack)).toBe(true);
  expect(packWhole(currentPack, now, served)).toBe(true);

  // Changing AIRSPACE_TAG invalidates readiness.
  release.airspaceTag = 'airspace-2026-12-20-1';
  expect(packAssetsCurrent(currentPack)).toBe(false);
  expect(packWhole(currentPack, now)).toBe(false);
  expect(packWhole(currentPack, now, served)).toBe(false);

  // Restoring AIRSPACE_TAG and changing SITE_TILES.version invalidates readiness.
  release.airspaceTag = 'airspace-2026-12-14-7';
  release.siteVersion = 'site-v2';
  expect(packAssetsCurrent(currentPack)).toBe(false);
  expect(packWhole(currentPack, now)).toBe(false);
  expect(packWhole(currentPack, now, served)).toBe(false);

  // Pre-upgrade packs missing siteVersion or airspaceTag are not whole.
  release.siteVersion = 'site-v1';
  const legacyNoIds: Pack = { ...currentPack, airspaceTag: undefined, siteVersion: undefined };
  expect(packWhole(legacyNoIds, now, served)).toBe(false);
  expect(packWhole({ ...currentPack, airspaceTag: undefined }, now, served)).toBe(false);
  expect(packWhole({ ...currentPack, siteVersion: undefined }, now, served)).toBe(false);

  // Empty AIRSPACE_TAG matches packs synced without airspace ('' or omitted) and rejects mismatched tags.
  release.airspaceTag = '';
  const noAirspacePack: Pack = { ...currentPack, airspaceTag: '' };
  const omittedAirspacePack: Pack = { ...currentPack, airspaceTag: undefined };
  expect(packWhole(noAirspacePack, now, served)).toBe(true);
  expect(packWhole(omittedAirspacePack, now, served)).toBe(true);
  expect(packWhole(currentPack, now, served)).toBe(false);

  // Upgrading from empty AIRSPACE_TAG to a deployed tag invalidates readiness.
  release.airspaceTag = 'airspace-2026-12-20-1';
  expect(packWhole(noAirspacePack, now, served)).toBe(false);
  expect(packWhole(omittedAirspacePack, now, served)).toBe(false);
});

it('prefers a complete eligible build over a newer incomplete replacement while keeping withdrawn quarantine unconditional', async () => {
  const now = Date.UTC(2026, 11, 3, 18, 0, 0);
  const completeA = gfsBuild('build-a', now);
  const stagedB: PackBuild = {
    ...gfsBuild('build-b', now),
    cycle: '2026-12-03T18:00:00.000Z',
    held: false,
    missing: { overview: ['f000/overview-2/0'], field: ['f000/field-precip-rate/0'], points: ['45.5,6.5'] }
  };
  const incompleteHeldB: PackBuild = { ...stagedB, held: true };

  expect(buildMissing(stagedB)).toBe(true);
  expect(buildMissing({ ...completeA, missing: { overview: ['f000/overview-2/0'] } })).toBe(true);
  expect(buildMissing({ ...completeA, missing: { field: ['f000/field-precip-rate/0'] } })).toBe(true);
  expect(buildMissing({ ...completeA, missing: { points: ['45.5,6.5'] } })).toBe(true);

  // Staged B (held: false) never displaces complete A; sweep keeps both A and staged B.
  const stagedPack = makePack('staged', [6, 45, 7, 46], [], [completeA, stagedB], now);
  await db.put('packs', stagedPack);
  expect(servedBuilds([stagedPack], now).get('gfs')).toBe('build-a');
  expect(selectHeldBuilds([stagedPack], now).latest.get('gfs')?.buildId).toBe('build-a');
  expect([...selectHeldBuilds([stagedPack], now).builds.keys()]).toEqual(['build-a']);
  const caches = cacheStorage([buildCache('build-a'), buildCache('build-b')]);
  await sweepPackStore(db, caches, now);
  expect((await db.get('packs', 'staged'))!.builds.map(b => [b.buildId, b.held])).toEqual([['build-a', true], ['build-b', false]]);
  expect([...caches.held].sort()).toEqual([buildCache('build-a'), buildCache('build-b')].sort());

  // Even if an incomplete replacement is held: true, servedBuilds still prefers complete A and trimPacks keeps A.
  const bothHeld = makePack('both-held', [6, 45, 7, 46], [], [completeA, incompleteHeldB], now);
  await db.put('packs', bothHeld);
  expect(servedBuilds([bothHeld], now).get('gfs')).toBe('build-a');
  await trimPacks(db, now);
  expect((await db.get('packs', 'both-held'))!.builds.map(b => b.buildId)).toEqual(['build-a', 'build-b']);

  // Withdrawing A quarantines A unconditionally even when B is incomplete.
  await trimPacks(db, now, [['build-a', now + 86_400_000, 'gfs']]);
  const blocked = withdrawn(await db.get('meta', 'withdrawn'));
  expect(blocked.has('build-a')).toBe(true);
  expect((await db.get('packs', 'staged'))!.builds.map(b => b.buildId)).toEqual(['build-b']);
  expect((await db.get('packs', 'both-held'))!.builds.map(b => b.buildId)).toEqual(['build-b']);
  expect(servedBuilds([bothHeld], now, blocked).get('gfs')).toBe('build-b');
});

it('keeps legacy withdrawn decisions when meta/catalog is corrupt and keeps withdrawn() fail-closed', async () => {
  const expiry = Date.now() + 5_000;
  await db.put('meta', JSON.stringify([['legacy-displaced', expiry]]), 'withdrawn');
  for (const corrupt of ['{not-json', 'null', '[]', '{}', '{"models":"bad"}', '{"models":[null]}']) {
    await db.put('meta', corrupt, 'catalog');
    expect([...await deviceDecisions(db)]).toEqual([['legacy-displaced', expiry]]);
  }
  // Guardrail: withdrawn() must never fail-open on corrupt rollback metadata.
  expect(() => withdrawn('{not-json')).toThrow(SyntaxError);
});

it('concatenates multi-chunk readTiles spans with exact byte parity for deflated and raw tiles', async () => {
  const buildId = 'gfs-20261203T120000Z';
  const tileBytes = 64;
  const span = new Uint8Array(tileBytes * 4);
  for (let i = 0; i < span.length; i++) span[i] = (i * 37 + 13) & 0xff;
  await writeTiles(db, buildId, 'f000', 'lift-2', 2, span, tileBytes);

  expect(await readTiles(db, buildId, 'f000', 'lift-2', 2, 5)).toEqual(span);
  expect(await readTiles(db, buildId, 'f000', 'lift-2', 3, 4)).toEqual(span.subarray(tileBytes, tileBytes * 3));
  expect(await readTiles(db, buildId, 'f000', 'lift-2', 4, 4)).toEqual(span.subarray(tileBytes * 2, tileBytes * 3));
  expect(await readTiles(db, buildId, 'f000', 'lift-2', 2, 6)).toBeNull();

  // Raw (uncompressed) variable-length chunks stored without rawBytes.
  const rawParts = [
    Uint8Array.from([1, 2, 3]),
    Uint8Array.from([4, 5, 6, 7, 8]),
    Uint8Array.from([9, 10])
  ];
  for (const [index, part] of rawParts.entries()) {
    await db.put('tiles', { bytes: part.slice().buffer }, [buildId, 'f003', 'raw', index]);
  }
  expect(await readTiles(db, buildId, 'f003', 'raw', 0, 2)).toEqual(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
});
