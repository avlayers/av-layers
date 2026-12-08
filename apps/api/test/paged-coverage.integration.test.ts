import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { encodePagedSparseCoverage, sha256Hex } from '@av/contracts';
import { attachNativeProfiles, commonPoint, createV5Fixture, NOW } from './v5-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

async function withPages(fixture: ReturnType<typeof createV5Fixture>) {
  for (const part of [fixture.fine, fixture.native]) {
    const hash = part.surface.coverage.hash;
    const sparse = fixture.objects.get(`coverage/${hash}/sparse.bin`);
    if (!sparse) continue;
    const encoded = await encodePagedSparseCoverage(part.mask.coverage, part.surface.grid, hash, await sha256Hex(sparse));
    (fixture.manifest.tool.pagedCoverage ??= {})[hash] = { sha256: await sha256Hex(encoded.rootBytes), bytes: encoded.rootBytes.length };
    fixture.objects.set(`coverage/${hash}/paged-v1/root.json`, encoded.rootBytes);
    for (const [index, page] of encoded.pages.entries()) fixture.objects.set(`coverage/${hash}/paged-v1/p${index}.bin`, page);
  }
  fixture.objects.set(`builds/${fixture.manifest.model}/${fixture.buildId}/manifest.json`, new TextEncoder().encode(JSON.stringify(fixture.manifest)));
  return fixture;
}

it('serves sample, profile, and route values from paged coverage without sparse.bin', async () => {
  const paged = await withPages(createV5Fixture({ nativeLayers: ['precip-rate'] }));
  attachNativeProfiles(paged);
  const plain = createV5Fixture({ nativeLayers: ['precip-rate'] });
  attachNativeProfiles(plain);
  const sampleQuery = `&frame=${paged.manifest.frames[0]!.id}&layers=usable-lift-msl`;
  paged.get.mockClear();
  const pagedResponse = await paged.sample(commonPoint.lat, commonPoint.lon, sampleQuery);
  const coverageReads = paged.get.mock.calls.map(([key]) => String(key)).filter(key => key.startsWith('coverage/'));
  expect(coverageReads.some(key => key.endsWith('/sparse.bin'))).toBe(false);
  const directoryBytes = [...new Set(coverageReads)].reduce((sum, key) => sum + (paged.objects.get(key)?.byteLength ?? 0), 0);
  expect(directoryBytes).toBeLessThanOrEqual(128 * 1024);
  expect(await pagedResponse.json()).toEqual(await (await plain.sample(commonPoint.lat, commonPoint.lon, sampleQuery)).json());
  expect(await (await paged.sample(-50, 0, sampleQuery)).json()).toEqual(await (await plain.sample(-50, 0, sampleQuery)).json());
  const samples = `/v1/models/gfs/runs/${paged.buildId}/samples?points=${commonPoint.lat},${commonPoint.lon};8,0&frame=${paged.manifest.frames[0]!.id}&layers=usable-lift-msl`;
  expect(await (await paged.request(samples)).json()).toEqual(await (await plain.request(samples)).json());
  const profile = `/v1/models/gfs/runs/${paged.buildId}/profile?lat=${commonPoint.lat}&lon=${commonPoint.lon}&frame=${paged.manifest.frames[0]!.id}&layers=precip-rate`;
  expect(await (await paged.request(profile)).json()).toEqual(await (await plain.request(profile)).json());
  const route = `/v1/models/gfs/runs/${paged.buildId}/route-pack?block=0,0&day=0`;
  const pagedRoute = await paged.request(route), plainRoute = await plain.request(route);
  expect(pagedRoute.status).toBe(200);
  expect(new Uint8Array(await pagedRoute.arrayBuffer())).toEqual(new Uint8Array(await plainRoute.arrayBuffer()));
  expect(paged.get.mock.calls.some(([key]) => String(key).endsWith('/sparse.bin'))).toBe(false);
});

it('falls back to sparse.bin when the paged sidecar is absent', async () => {
  const fixture = createV5Fixture();
  const response = await fixture.sample(commonPoint.lat, commonPoint.lon, '&layers=usable-lift-msl');
  expect(response.status).toBe(200);
  expect(fixture.get.mock.calls.some(([key]) => String(key).endsWith('/sparse.bin'))).toBe(true);
});

it('keeps published sample values when a replaced paged root points at different cells', async () => {
  const fixture = await withPages(createV5Fixture({ nativeLayers: ['precip-rate'], nativeValue: (_layer, _frame, x) => x }));
  const plain = createV5Fixture({ nativeLayers: ['precip-rate'], nativeValue: (_layer, _frame, x) => x });
  const hash = fixture.native.surface.coverage.hash, rootKey = `coverage/${hash}/paged-v1/root.json`, pageKey = `coverage/${hash}/paged-v1/p0.bin`;
  const root = JSON.parse(new TextDecoder().decode(fixture.objects.get(rootKey)!));
  const page = fixture.objects.get(pageKey)!.slice();
  new DataView(page.buffer).setUint32(4, 1, true);
  root.pages[0].sha256 = await sha256Hex(page);
  fixture.objects.set(pageKey, page);
  fixture.objects.set(rootKey, new TextEncoder().encode(JSON.stringify(root)));
  const query = '&layers=precip-rate';
  const response = await fixture.sample(commonPoint.lat, commonPoint.lon, query);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(await (await plain.sample(commonPoint.lat, commonPoint.lon, query)).json());
  expect(fixture.get.mock.calls.some(([key]) => key === `coverage/${hash}/sparse.bin`)).toBe(true);
});

it('uses verified sparse coverage for retained manifests without a paged root pin', async () => {
  const fixture = await withPages(createV5Fixture());
  delete fixture.manifest.tool.pagedCoverage;
  fixture.objects.set(`builds/${fixture.manifest.model}/${fixture.buildId}/manifest.json`, new TextEncoder().encode(JSON.stringify(fixture.manifest)));
  const response = await fixture.sample(commonPoint.lat, commonPoint.lon, '&layers=usable-lift-msl');
  expect(response.status).toBe(200);
  expect(fixture.get.mock.calls.some(([key]) => key.includes('/paged-v1/'))).toBe(false);
  expect(fixture.get.mock.calls.some(([key]) => key.endsWith('/sparse.bin'))).toBe(true);
});
