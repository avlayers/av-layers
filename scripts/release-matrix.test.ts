import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { createWholeDomainDescriptors, manifestV5Schema } from '@av/contracts';
import { classify, collectBuilds, matrix, packDaysFor, parseApiBase, readKept } from './release-matrix.js';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import index from '~tests/fixtures/retained-writers/index.json' with { type: 'json' };

it.each(index)('classifies the retained writer $file', entry => {
  const corpus = JSON.parse(gunzipSync(readFileSync(new URL(`../tests/fixtures/retained-writers/${entry.file}`, import.meta.url))).toString()) as {
    model: string; product: object; responses: { manifest: { bytes: string } };
  };
  const manifest = manifestV5Schema.parse(JSON.parse(Buffer.from(corpus.responses.manifest.bytes, 'base64').toString()));
  // `classify` reads the star version from the method id, as device code does.
  expect(classify(manifest, { ...getProduct(corpus.model)!, ...corpus.product })).toMatchObject({ stormLevel: true, star: 'v19' });
});

it.each(['gfs', 'icon'])('reads each %s terrain column only with today\'s clearance caveat', model => {
  const product = getProduct(model)!;
  const manifest = fixtureManifestV5({ model, layers: [...product.layers], descriptors: createWholeDomainDescriptors(product) });
  const method = manifest.descriptors.methods[manifest.descriptors.layers['usable-lift-msl'].methodId]!;
  expect(method.id).toMatch(/-v4$/);
  expect(classify(manifest)).toMatchObject({ model });
  const fallback = method.caveats.findIndex(text => text.includes('native-lift-terrain-clearance-v3'));
  method.caveats[fallback] = method.caveats[fallback]!.replace('clearance-v3', 'clearance-v2');
  expect(() => classify(manifest)).toThrow('descriptors match no variant');
});

const build = (model: string, buildId: string, uses: { star?: string; stormLevel?: boolean; expiresAt?: string; packsUntil?: string }) => ({
  model, buildId, writer: `w${buildId}`, expiresAt: `2026-12-1${buildId}T00:00:00.000Z`, packsUntil: `2026-12-2${buildId}T00:00:00.000Z`, stormLevel: true, ...uses
});

it('tracks star < v8 wind checks as device code', () => {
  const rows = Object.fromEntries(matrix([
    build('gfs', '1', { star: 'v7' }),
    build('gfs', '2', { star: 'v9' }),
    build('gfs', '3', {})
  ], 6).map(row => [row.id, row]));
  expect(rows['star < v8 wind checks']).toMatchObject({
    builds: 1, device: true, models: ['gfs'], lastWriter: 'w1', until: '2026-12-21T00:00:00.000Z',
    code: 'packages/client/src/client-assessment.ts WIND_CHECKS_STAR_METHOD_VERSION'
  });
  // v9 and current builds do not use the pre-v8 client gate, but unused device code still waits packDays.
  const v9Only = matrix([build('gfs', '2', { star: 'v9' }), build('gfs', '3', {})], 6).find(row => row.id === 'star < v8 wind checks');
  expect(v9Only).toMatchObject({ builds: 0, device: true, until: null, packDays: 6 });
  // v9 still uses the pre-v13 low-cloud check fallback, while current (v13+) builds do not.
  expect(rows['star < v13 low-cloud check']).toMatchObject({
    builds: 2, device: true, models: ['gfs'], lastWriter: 'w2', until: '2026-12-22T00:00:00.000Z',
    code: 'packages/client/src/client-assessment.ts LOW_CLOUD_CHECK_STAR_METHOD_VERSION'
  });
  expect(rows['star < v19 cautions and 44 km/h gust hazard']).toMatchObject({
    builds: 2, device: true, models: ['gfs'], lastWriter: 'w2', until: '2026-12-22T00:00:00.000Z',
    code: 'packages/client/src/client-assessment.ts v19Cautions'
  });
});

it('keeps the route weather v3 reader while a build from before v4 is retained (#1987)', () => {
  const at = (buildId: string, expiresAt: string) => ({ model: 'gfs', buildId, writer: 'w', expiresAt, packsUntil: expiresAt, stormLevel: true, star: 'v19' });
  const row = (builds: ReturnType<typeof at>[]) => matrix(builds, 6).find(r => r.id === 'route weather v3');
  expect(row([at('20261231T165219Z-a', '2027-01-02T12:00:00.000Z'), at('20270101T000000Z-b', '2027-01-03T00:00:00.000Z')]))
    .toMatchObject({ builds: 1, device: false, until: '2027-01-02T12:00:00.000Z' });
  expect(row([at('20270101T000000Z-b', '2027-01-03T00:00:00.000Z')])).toMatchObject({ builds: 0, until: null });
});

it('keeps the coverage descriptor v2 reader while a build from before v3 is retained (#2113)', () => {
  const at = (buildId: string, expiresAt: string) => ({ model: 'gfs', buildId, writer: 'w', expiresAt, packsUntil: expiresAt, stormLevel: true, star: 'v19' });
  const row = (builds: ReturnType<typeof at>[]) => matrix(builds, 6).find(r => r.id === 'coverage descriptor v2');
  expect(row([at('20270101T082228Z-a', '2027-01-03T08:22:28.000Z'), at('20270101T101500Z-b', '2027-01-03T10:15:00.000Z')]))
    .toMatchObject({ builds: 1, device: false, until: '2027-01-03T08:22:28.000Z' });
  expect(row([at('20270101T101500Z-b', '2027-01-03T10:15:00.000Z')])).toMatchObject({ builds: 0, until: null });
});

it('dates device code by the later of expiry and offline packs', () => {
  const rows = (packsUntil: string) => matrix([build('gfs', '2', {}), build('gfs', '1', { stormLevel: false, packsUntil })], 6);
  expect(rows('2026-12-20T00:00:00.000Z').find(row => row.id === 'no storm level')).toMatchObject({ builds: 1, device: true, until: '2026-12-20T00:00:00.000Z' });
  expect(rows('2026-12-10T00:00:00.000Z').find(row => row.id === 'no storm level')).toMatchObject({ until: '2026-12-11T00:00:00.000Z' });
  // Unused device code still waits for expired builds' packs.
  expect(matrix([build('gfs', '1', {})], 6).find(row => row.id === 'no storm level')).toMatchObject({ builds: 0, until: null, device: true, packDays: 6 });
});

it('compares timestamps numerically and treats a rolled-back latestBuildId as active', () => {
  const rows = Object.fromEntries(matrix([
    build('gfs', '1', { star: 'v7', expiresAt: '2026-12-11T00:00:00+02:00', packsUntil: '2026-12-11T00:00:00+02:00' }),
    build('gfs', '2', { star: 'v7', expiresAt: '2026-12-10T23:00:00Z', packsUntil: '2026-12-10T23:00:00Z' }),
    build('gfs', '3', {})
  ], 6).map(row => [row.id, row]));
  // 2026-12-10T23:00:00Z is later than 2026-12-11T00:00:00+02:00 (22:00Z), even though the string sorts earlier.
  expect(rows['star < v8 wind checks']).toMatchObject({ until: '2026-12-10T23:00:00.000Z' });

  // A rolled-back active build (latestBuildId = '1') keeps its capabilities marked 'newest'.
  const rolledBack = Object.fromEntries(matrix(
    [build('gfs', '1', { star: 'v7' }), build('gfs', '2', {})],
    6,
    new Map([['gfs', '1']])
  ).map(row => [row.id, row]));
  expect(rolledBack['star < v8 wind checks']).toMatchObject({ until: 'newest' });
});

it('guards packDays against empty catalogs and short horizons', () => {
  expect(Object.is(packDaysFor([]), 0)).toBe(true);
  expect(Object.is(packDaysFor([{ model: 'unknown-model' }]), 0)).toBe(true);
});

it('parses --api flags cleanly', () => {
  expect(parseApiBase(['--api', 'https://api.example.com/'], {})).toBe('https://api.example.com');
  expect(parseApiBase(['--api=https://api.example.com/'], {})).toBe('https://api.example.com');
  expect(parseApiBase([], { AV_API_BASE: 'https://env.example.com/' })).toBe('https://env.example.com');
  expect(() => parseApiBase(['--api'], { AV_API_BASE: 'https://env.example.com' })).toThrow('--api requires a URL');
  expect(() => parseApiBase(['--api', '--help'], { AV_API_BASE: 'https://env.example.com' })).toThrow('--api requires a URL');
  expect(() => parseApiBase(['--api='], { AV_API_BASE: 'https://env.example.com' })).toThrow('--api requires a URL');
  expect(() => parseApiBase([], {})).toThrow('Set --api <url> or AV_API_BASE');
});

it('handles catalog unavailability: skips publication-unavailable, checks not-retained runs, and aborts on invalid/incomplete', async () => {
  const product = getProduct('gfs')!, model = product.modelId;
  const fixtureManifest = fixtureManifestV5({
    model, layers: [...product.layers], descriptors: createWholeDomainDescriptors(product)
  });

  const requested: string[] = [];
  const res = await collectBuilds('https://api.example.com', async url => {
    requested.push(url);
    if (url.endsWith('/v1/catalog')) {
      return {
        models: [
          { model: 'icon', available: false, error: 'publication-unavailable' },
          { model: 'hrrr', available: false, error: 'not-retained' },
          { model, available: false, error: 'not-retained' }
        ]
      };
    }
    if (url.includes('/v1/history/')) return undefined;
    if (url.endsWith('/v1/models/hrrr/runs')) return { retained: [] };
    if (url.endsWith(`/v1/models/${model}/runs`)) return { retained: [{ buildId: fixtureManifest.buildId }] };
    if (url.endsWith(`/v1/models/${model}/runs/${fixtureManifest.buildId}`)) return fixtureManifest;
    throw new Error(`Unexpected URL: ${url}`);
  });
  expect(requested).not.toContain('https://api.example.com/v1/models/icon/runs');
  expect(res.idle).toEqual(['icon', 'hrrr']);
  expect(res.builds).toHaveLength(1);
  expect(res.builds[0]).toMatchObject({ model, buildId: fixtureManifest.buildId, star: 'v19' });

  for (const error of ['publication-invalid', 'publication-incomplete', undefined]) {
    await expect(collectBuilds('https://api.example.com', async () => ({
      models: [{ model: 'gfs', available: false, ...(error ? { error } : {}) }]
    }))).rejects.toThrow(/gfs: catalog unavailable/);
  }
});

it('keeps device code that the first kept run of a past day uses, also for a star version the API no longer reads', () => {
  const live = [build('gfs', '2', {}), build('gfs', '3', {})];
  const rows = (kept: Parameters<typeof matrix>[3]) => Object.fromEntries(matrix(live, 6, new Map(), kept).map(row => [row.id, row]));
  const v7 = { model: 'gfs', buildId: '0', star: 'v7', stormLevel: false };
  expect(rows([])['star < v8 wind checks']).toMatchObject({ builds: 0, until: null, past: [] });
  expect(rows([v7])['star < v8 wind checks']).toMatchObject({ builds: 0, until: 'past days', past: ['gfs'] });
  expect(rows([v7])['no storm level']).toMatchObject({ until: 'past days', past: ['gfs'] });
  expect(rows([{ ...v7, star: 'v19', stormLevel: true }])['star < v19 cautions and 44 km/h gust hazard']).toMatchObject({ until: null, past: [] });

  // A kept run's star version is read from its method id, without matching a descriptor variant.
  const product = getProduct('gfs')!;
  const manifest = fixtureManifestV5({ model: 'gfs', layers: [...product.layers], descriptors: createWholeDomainDescriptors(product) });
  manifest.descriptors.layers['star-rating']!.methodId = 'native-star-rating-v6';
  expect(() => classify(manifest)).toThrow('descriptors match no variant');
  expect(readKept(manifest)).toMatchObject({ model: 'gfs', star: 'v6' });
});

it('reads the first kept run of each model by month, and accepts an API without history', async () => {
  const product = getProduct('gfs')!;
  const kept = fixtureManifestV5({ model: 'gfs', layers: [...product.layers], descriptors: createWholeDomainDescriptors(product) });
  const requested: string[] = [];
  const fetchJson = (history: (url: string) => unknown) => async (url: string, missing?: 'skip') => {
    requested.push(url);
    if (url.endsWith('/v1/catalog')) return { models: [{ model: 'gfs', available: false, error: 'publication-unavailable' }, { model: 'icon', available: false, error: 'publication-unavailable' }] };
    if (url.includes('/v1/history/')) return history(url) ?? (missing ? undefined : Promise.reject(new Error(url)));
    throw new Error(`Unexpected URL: ${url}`);
  };
  const res = await collectBuilds('https://api.example.com', fetchJson(url => {
    if (url.endsWith('/history/gfs/runs?month=2026-12')) return { first: '2027-02-03T00:00:00.000Z', runs: [] };
    if (url.endsWith('/history/gfs/runs?month=2027-02')) return { first: '2027-02-03T00:00:00.000Z', runs: [{ buildId: kept.buildId }, { buildId: 'later' }] };
    if (url.endsWith(`/history/gfs/runs/${kept.buildId}`)) return kept;
    if (url.endsWith('/history/icon/runs?month=2026-12')) return { runs: [] };
    return undefined;
  }));
  expect(res.kept).toEqual([{ model: 'gfs', buildId: kept.buildId, star: 'v19', stormLevel: kept.surfaces.some(surface => surface.layers.includes('storm-level')) }]);
  expect(requested.filter(url => url.includes('/history/'))).toHaveLength(4);
  // A 404 from an API without the history route.
  expect((await collectBuilds('https://api.example.com', fetchJson(() => undefined))).kept).toEqual([]);
  // A first run withdrawn between the list and the read leaves the oldest format unknown.
  await expect(collectBuilds('https://api.example.com', fetchJson(url => url.endsWith('runs?month=2026-12') ? { runs: [{ buildId: 'gone' }] } : undefined)))
    .rejects.toThrow('gfs gone: kept run withdrawn since listed');
});
