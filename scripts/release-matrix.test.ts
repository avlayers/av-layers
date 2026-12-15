import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { createWholeDomainDescriptors, manifestV5Schema } from '@av/contracts';
import { classify, collectBuilds, matrix, packDaysFor, parseApiBase } from './release-matrix.js';
import index from '../tests/fixtures/retained-writers/index.json' with { type: 'json' };

const WRITERS: Record<string, { star: string; stormLevel: boolean }> = {
  '96ef50ba': { star: 'v3', stormLevel: false },
  '857480b8': { star: 'v3', stormLevel: false },
  f1aac860: { star: 'v5', stormLevel: false },
  bb33d934: { star: 'v5', stormLevel: false },
  ff58380d: { star: 'v6', stormLevel: true },
  '8454aff4': { star: 'v7', stormLevel: true },
  '5772d945': { star: 'v8', stormLevel: true },
  '0dd512a2': { star: 'v9', stormLevel: true }
};

it.each(index)('classifies the retained writer $file', entry => {
  const corpus = JSON.parse(gunzipSync(readFileSync(new URL(`../tests/fixtures/retained-writers/${entry.file}`, import.meta.url))).toString()) as {
    model: string; product: object; responses: { manifest: { bytes: string } };
  };
  const manifest = manifestV5Schema.parse(JSON.parse(Buffer.from(corpus.responses.manifest.bytes, 'base64').toString()));
  const build = classify(manifest, { ...getProduct(corpus.model)!, ...corpus.product }), writer = WRITERS[entry.sourceRevision.slice(0, 8)]!;
  expect(build).toMatchObject({ star: writer.star, stormLevel: writer.stormLevel, liftRaster: true, earlierCoverage: false });
  expect(build.convergence).toBeUndefined();
});

const build = (model: string, buildId: string, uses: { star?: string; liftRaster?: boolean; stormLevel?: boolean; expiresAt?: string; packsUntil?: string }) => ({
  model, buildId, writer: `w${buildId}`, expiresAt: `2026-12-1${buildId}T00:00:00.000Z`, packsUntil: `2026-12-2${buildId}T00:00:00.000Z`,
  earlierCoverage: false, liftRaster: false, stormLevel: true, ...uses
});

it('dates each capability by the builds that still use it', () => {
  const rows = Object.fromEntries(matrix([
    build('gfs', '1', { star: 'v6', liftRaster: true }), build('gfs', '2', { liftRaster: true }),
    build('icon', '1', { star: 'v5' }), build('icon', '3', { star: 'v5' }), build('icon', '4', {})
  ], 6).map(row => [row.id, row]));
  expect(rows['convergence v2 descriptors']).toMatchObject({ builds: 0, until: null });
  // The API reads a legacy star build until it expires; each variant is dated on its own.
  expect(rows['star v6 descriptors']).toMatchObject({ builds: 1, models: ['gfs'], lastWriter: 'w1', until: '2026-12-11T00:00:00.000Z' });
  expect(rows['star v5 descriptors']).toMatchObject({ builds: 2, lastWriter: 'w3', until: '2026-12-13T00:00:00.000Z' });
  // GFS's newest build still has lift rasters.
  expect(rows['lift palette rasters']).toMatchObject({ builds: 2, until: 'newest', code: expect.stringContaining('legacyLiftDelivery') });
  expect(rows['lift palette rasters']?.code).toContain('#478');
});

it('tracks star < v8 wind checks as device code separate from API descriptors', () => {
  const rows = Object.fromEntries(matrix([
    build('gfs', '1', { star: 'v7' }),
    build('gfs', '2', { star: 'v8' }),
    build('gfs', '3', {})
  ], 6).map(row => [row.id, row]));
  expect(rows['star v7 descriptors']).toMatchObject({ builds: 1, device: false, until: '2026-12-11T00:00:00.000Z' });
  expect(rows['star < v8 wind checks']).toMatchObject({
    builds: 1, device: true, models: ['gfs'], lastWriter: 'w1', until: '2026-12-21T00:00:00.000Z',
    code: 'packages/client/src/client-assessment.ts WIND_CHECKS_STAR_METHOD_VERSION'
  });
  // v8 and current builds do not use the pre-v8 client gate, but unused device code still waits packDays.
  const v8Only = matrix([build('gfs', '2', { star: 'v8' }), build('gfs', '3', {})], 6).find(row => row.id === 'star < v8 wind checks');
  expect(v8Only).toMatchObject({ builds: 0, device: true, until: null, packDays: 6 });
  // v8 still uses the pre-v13 low-cloud check fallback, while current (v13+) builds do not.
  expect(rows['star < v13 low-cloud check']).toMatchObject({
    builds: 2, device: true, models: ['gfs'], lastWriter: 'w2', until: '2026-12-22T00:00:00.000Z',
    code: 'packages/client/src/client-assessment.ts LOW_CLOUD_CHECK_STAR_METHOD_VERSION'
  });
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
    build('gfs', '1', { star: 'v7', expiresAt: '2026-12-11T00:00:00+02:00' }),
    build('gfs', '2', { star: 'v7', expiresAt: '2026-12-10T23:00:00Z' }),
    build('gfs', '3', {})
  ], 6).map(row => [row.id, row]));
  // 2026-12-10T23:00:00Z is later than 2026-12-11T00:00:00+02:00 (22:00Z), even though the string sorts earlier.
  expect(rows['star v7 descriptors']).toMatchObject({ until: '2026-12-10T23:00:00.000Z' });

  // A rolled-back active build (latestBuildId = '1') keeps its capabilities marked 'newest'.
  const rolledBack = Object.fromEntries(matrix(
    [build('gfs', '1', { star: 'v7' }), build('gfs', '2', {})],
    6,
    new Map([['gfs', '1']])
  ).map(row => [row.id, row]));
  expect(rolledBack['star v7 descriptors']).toMatchObject({ until: 'newest' });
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
  const latestFixture = index.find(e => e.sourceRevision.startsWith('5772d945'))!;
  const corpus = JSON.parse(gunzipSync(readFileSync(new URL(`../tests/fixtures/retained-writers/${latestFixture.file}`, import.meta.url))).toString()) as {
    model: string; responses: { manifest: { bytes: string } };
  };
  const rawManifest = manifestV5Schema.parse(JSON.parse(Buffer.from(corpus.responses.manifest.bytes, 'base64').toString()));
  const fixtureManifest = {
    ...rawManifest,
    descriptors: createWholeDomainDescriptors({ ...getProduct(corpus.model)!, layers: rawManifest.layers }, { legacyStar: 'v8', legacyLiftDelivery: true })
  };

  const requested: string[] = [];
  const res = await collectBuilds('https://api.example.com', async url => {
    requested.push(url);
    if (url.endsWith('/v1/catalog')) {
      return {
        models: [
          { model: 'icon', available: false, error: 'publication-unavailable' },
          { model: 'hrrr', available: false, error: 'not-retained' },
          { model: corpus.model, available: false, error: 'not-retained' }
        ]
      };
    }
    if (url.endsWith('/v1/models/hrrr/runs')) return { retained: [] };
    if (url.endsWith(`/v1/models/${corpus.model}/runs`)) return { retained: [{ buildId: fixtureManifest.buildId }] };
    if (url.endsWith(`/v1/models/${corpus.model}/runs/${fixtureManifest.buildId}`)) return fixtureManifest;
    throw new Error(`Unexpected URL: ${url}`);
  });
  expect(requested).not.toContain('https://api.example.com/v1/models/icon/runs');
  expect(res.idle).toEqual(['icon', 'hrrr']);
  expect(res.builds).toHaveLength(1);
  expect(res.builds[0]).toMatchObject({ model: corpus.model, buildId: fixtureManifest.buildId, star: 'v8' });

  for (const error of ['publication-invalid', 'publication-incomplete', undefined]) {
    await expect(collectBuilds('https://api.example.com', async () => ({
      models: [{ model: 'gfs', available: false, ...(error ? { error } : {}) }]
    }))).rejects.toThrow(/gfs: catalog unavailable/);
  }
});
