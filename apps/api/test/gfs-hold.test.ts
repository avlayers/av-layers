import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETENTION_DAYS } from '@av/contracts';
import { INDEXED_PRODUCT } from '../../../tests/model-fixtures';
import { servedExpiry } from '../src/publication';
import { MemoryCache, encodeJson, fetchApi, limiter, storeManifest, workerEnv } from './api-env';
import { NOW, attachNativeProfiles, commonPoint, createV5Fixture } from './v5-fixture';

const HOUR = 3_600_000, DAY = 86_400_000, HOLD_LEAD_MS = 30 * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** A manifest stamp: frames at `hours` after a 00Z `cycle`, the first `map` of them mapped, created `createdHours` after the cycle. */
function stamp(hours: number[], map: number, createdHours: number, cycle = NOW) {
  const createdAt = cycle + createdHours * HOUR;
  return { createdAt: iso(createdAt), expiresAt: iso(createdAt + RETENTION_DAYS * DAY), mapFrameCount: map,
    frames: hours.map(hour => ({ id: `f${hour}`, validTime: iso(cycle + hour * HOUR), intervalStart: iso(cycle + (hour - 1) * HOUR), intervalEnd: iso(cycle + hour * HOUR) })) };
}

describe('servedExpiry', () => {
  const full = [24, 48, 72, 96, 120, 168];
  it('ends 6 h before the earliest lifecycle deletion: UTC midnight of createdAt plus 3 days', () => {
    // 00Z run created at +4 h: earliest deletion at cycle + 72 h; the map ends at +72 h.
    expect(servedExpiry(stamp(full, 3, 4))).toBe(iso(NOW + 66 * HOUR));
    // A 06Z run created at +4 h shares the same UTC day, so the same deletion bound.
    expect(servedExpiry(stamp(full, 3, 4, NOW + 6 * HOUR))).toBe(iso(NOW + 66 * HOUR));
  });
  it('ends 1 h past the last map hour when that comes first, ignoring outlook frames', () => {
    expect(servedExpiry(stamp([24, 54, 96, 168], 2, 4))).toBe(iso(NOW + 55 * HOUR));
    expect(servedExpiry({ ...stamp([24, 54, 96, 168], 2, 4), mapFrameCount: undefined })).toBe(iso(NOW + 66 * HOUR));
  });
  it('never shortens the stored expiry', () => {
    // A 48 h build: map end + 1 h is before the stored expiry.
    const short = stamp([24, 48], 2, 4);
    expect(servedExpiry(short)).toBe(short.expiresAt);
    // An 18Z run created at 22Z: its lifecycle bound (next UTC midnight + 66 h) falls before its stored expiry.
    const late = stamp(full, 3, 4, NOW + 18 * HOUR);
    expect(servedExpiry(late)).toBe(late.expiresAt);
  });
});

type Fixture = ReturnType<typeof createV5Fixture>;
const FRAMES = [24, 48, 72, 96, 120];
/** A GFS-shaped build of `model`: maps to +72 h with an outlook to +120 h, created at cycle + 4 h, stored for 2 days. */
function build(model = 'gfs', ordinal = 1, cycleTime = NOW) {
  const product = { ...INDEXED_PRODUCT, modelId: model };
  const fixture = attachNativeProfiles(createV5Fixture({ product, frameHours: FRAMES, mapFrameCount: 3, cycleTime,
    buildId: `20261101T000000Z-00000000-0000-0000-0000-${String(ordinal).padStart(12, '0')}` }));
  fixture.manifest.createdAt = iso(cycleTime + 4 * HOUR);
  fixture.manifest.expiresAt = iso(cycleTime + 52 * HOUR);
  // Named map data with no stored objects: a map-data read past liveness answers 503 `publication-incomplete`.
  fixture.manifest.mapData = { sha256: 'd'.repeat(64), bytes: 100 };
  storeManifest(fixture);
  point(fixture, [fixture]);
  return fixture;
}
/** Points `target`'s catalog at `builds`, the last one latest. */
function point(target: Fixture, builds: Fixture[]) {
  const { model } = target.manifest;
  target.objects.set(`catalog/${model}/latest.json`, encodeJson({ version: 1, model, latestBuildId: builds.at(-1)!.buildId,
    retained: builds.map(({ manifest }) => ({ buildId: manifest.buildId, cycle: manifest.cycle, expiresAt: manifest.expiresAt, mapData: manifest.mapData, manifestKey: `builds/${model}/${manifest.buildId}/manifest.json` })) }));
}
const STORED = NOW + 52 * HOUR, SERVED = NOW + 66 * HOUR;

let cache: MemoryCache;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); cache = new MemoryCache(); vi.stubGlobal('caches', { default: cache }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const get = (fixture: Fixture, path: string, init?: RequestInit) => fetchApi(fixture.app, path, workerEnv(fixture.bucket, { NUMERIC_RATE_LIMITER: limiter() }), { init });
const run = (fixture: Fixture, buildId = fixture.buildId) => `/v1/models/${fixture.manifest.model}/runs/${buildId}`;
const readJson = async (response: Response) => { expect(response.status).toBe(200); return response.json() as Promise<Record<string, unknown>>; };

/** The expiry every discovery and point route reports for `buildId`, which must agree. */
async function reported(fixture: Fixture, buildId = fixture.buildId): Promise<string> {
  const model = fixture.manifest.model, path = run(fixture, buildId);
  const latest = await readJson(await get(fixture, `/v1/models/${model}/latest?expand=manifest`)) as {
    pointer: { latestBuildId: string; retained: { buildId: string; expiresAt: string }[] }; manifest: { expiresAt: string }; freshness: { expiresAt: string } };
  const catalog = (await readJson(await get(fixture, '/v1/catalog')) as { models: { expiresAt: string; freshness: { expiresAt: string } }[] }).models[0]!;
  const runs = (await readJson(await get(fixture, `/v1/models/${model}/runs`)) as { retained: { buildId: string; expiresAt: string }[] }).retained;
  const manifest = await readJson(await get(fixture, path)) as { expiresAt: string };
  const sample = await readJson(await get(fixture, `${path}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}`)) as { expiresAt: string };
  const profile = await readJson(await get(fixture, `${path}/profile?lat=8.8&lon=-115.3125&frame=h024`)) as { expiresAt: string };
  const values = {
    latestPointer: latest.pointer.retained.find(item => item.buildId === buildId)!.expiresAt, latestManifest: latest.manifest.expiresAt,
    latestFreshness: latest.freshness.expiresAt, catalog: catalog.expiresAt, catalogFreshness: catalog.freshness.expiresAt,
    runs: runs.find(item => item.buildId === buildId)!.expiresAt, manifest: manifest.expiresAt, sample: sample.expiresAt, profile: profile.expiresAt
  };
  const expected = values.manifest;
  expect(values).toEqual(Object.fromEntries(Object.keys(values).map(key => [key, expected])));
  return expected;
}
const maxAge = (response: Response) => Number(/max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1]);

describe('GFS hold', () => {
  it('serves the stored expiry until 30 min before it, then the served expiry on every route, through a warm cache', async () => {
    const fixture = build();
    vi.setSystemTime(STORED - HOLD_LEAD_MS - 1000);
    expect(await reported(fixture)).toBe(iso(STORED));
    const before = await get(fixture, run(fixture));
    const sampleBefore = await get(fixture, `${run(fixture)}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}`);
    // The window opens: cached bodies from before carry the stored expiry and must not be served or revalidated.
    vi.setSystemTime(STORED - HOLD_LEAD_MS);
    expect(await reported(fixture)).toBe(iso(SERVED));
    for (const [path, etag] of [[run(fixture), before.headers.get('etag')!], [`${run(fixture)}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}`, sampleBefore.headers.get('etag')!]] as const) {
      const revalidated = await get(fixture, path, { headers: { 'if-none-match': etag } });
      expect(revalidated.status).toBe(200);
      expect(revalidated.headers.get('etag')).not.toBe(etag);
      expect(await revalidated.json()).toMatchObject({ expiresAt: iso(SERVED) });
      expect((await get(fixture, path, { headers: { 'if-none-match': revalidated.headers.get('etag')! } })).status).toBe(304);
    }
  });

  it('keeps every route live past the stored expiry until the served one, with lifetimes bounded by it', async () => {
    const fixture = build(), tile = `/tiles/gfs/${fixture.buildId}/usable-lift-agl/h024/0/0/0.webp`;
    vi.setSystemTime(STORED + HOUR);
    expect(await reported(fixture)).toBe(iso(SERVED));
    // The held manifest stays in memory past its stored expiry: warm requests read no manifest from R2.
    const manifestReads = () => fixture.get.mock.calls.filter(([key]) => key.endsWith('/manifest.json')).length, warm = manifestReads();
    const tileResponse = await get(fixture, tile);
    expect(manifestReads()).toBe(warm);
    expect(tileResponse.status).toBe(200);
    expect(maxAge(tileResponse)).toBe((SERVED - (STORED + HOUR)) / 1000);
    // Map data checks liveness against the pinned entry, which carries the served expiry.
    expect(await (await get(fixture, `${run(fixture)}/data/h024`)).json()).toMatchObject({ title: 'publication-incomplete' });
    vi.setSystemTime(SERVED - 1000);
    expect(await reported(fixture)).toBe(iso(SERVED));
    expect(maxAge(await get(fixture, run(fixture)))).toBeLessThanOrEqual(1);
    vi.setSystemTime(SERVED);
    for (const path of [`${run(fixture)}/data/h024`, run(fixture), `${run(fixture)}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}`, `${run(fixture)}/profile?lat=8.8&lon=-115.3125&frame=h024`, tile]) {
      expect((await get(fixture, path)).status).toBe(404);
    }
    expect(await readJson(await get(fixture, '/v1/catalog'))).toMatchObject({ models: [{ model: 'gfs', available: false, error: 'not-retained' }] });
    expect(await readJson(await get(fixture, '/v1/models/gfs/runs'))).toEqual({ model: 'gfs', retained: [] });
  });

  it('holds only the latest build', async () => {
    const older = build(), newer = build('gfs', 2, NOW + 6 * HOUR);
    for (const [key, value] of older.objects) if (!key.startsWith('catalog/')) newer.objects.set(key, value);
    point(newer, [older, newer]);
    // Inside its lead window, a superseded build keeps its stored expiry everywhere.
    vi.setSystemTime(STORED - HOLD_LEAD_MS + 1000);
    const runs = (await readJson(await get(newer, '/v1/models/gfs/runs')) as { retained: { buildId: string; expiresAt: string }[] }).retained;
    expect(runs.find(item => item.buildId === older.buildId)!.expiresAt).toBe(iso(STORED));
    expect(await readJson(await get(newer, run(newer, older.buildId)))).toMatchObject({ expiresAt: iso(STORED) });
    vi.setSystemTime(STORED);
    expect((await get(newer, run(newer, older.buildId))).status).toBe(404);
    expect((await get(newer, `${run(newer, older.buildId)}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}`)).status).toBe(404);
    expect(await readJson(await get(newer, run(newer)))).toMatchObject({ expiresAt: iso(STORED + 6 * HOUR) });
  });

  it('leaves other models on their stored expiry', async () => {
    const fixture = build('icon-eu'), path = run(fixture);
    vi.setSystemTime(STORED - 1000);
    expect(await reported(fixture)).toBe(iso(STORED));
    vi.setSystemTime(STORED);
    expect((await get(fixture, path)).status).toBe(404);
    expect((await get(fixture, `${path}/sample?lat=${commonPoint.lat}&lon=${commonPoint.lon}`)).status).toBe(404);
    expect(await readJson(await get(fixture, '/v1/catalog'))).toMatchObject({ models: [{ model: 'icon-eu', available: false }] });
  });
});
