import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { manifestV5Schema } from '@av/contracts';
import { classify, matrix } from './release-matrix.js';
import index from '../tests/fixtures/retained-writers/index.json' with { type: 'json' };

const WRITERS: Record<string, { star: string; earlier: boolean; stormLevel: boolean }> = {
  '96ef50ba': { star: 'v3', earlier: true, stormLevel: false },
  '857480b8': { star: 'v3', earlier: false, stormLevel: false },
  f1aac860: { star: 'v5', earlier: true, stormLevel: false },
  bb33d934: { star: 'v5', earlier: false, stormLevel: false },
  ff58380d: { star: 'v6', earlier: false, stormLevel: true },
  '8454aff4': { star: 'v7', earlier: false, stormLevel: true }
};

it.each(index)('classifies the retained writer $file', entry => {
  const corpus = JSON.parse(gunzipSync(readFileSync(new URL(`../tests/fixtures/retained-writers/${entry.file}`, import.meta.url))).toString()) as {
    model: string; product: object; responses: { manifest: { bytes: string } };
  };
  const manifest = manifestV5Schema.parse(JSON.parse(Buffer.from(corpus.responses.manifest.bytes, 'base64').toString()));
  const build = classify(manifest, { ...getProduct(corpus.model)!, ...corpus.product }), writer = WRITERS[entry.sourceRevision.slice(0, 8)]!;
  expect(build).toMatchObject({ star: writer.star, stormLevel: writer.stormLevel, liftRaster: true, earlierCoverage: false });
  expect(build.convergence).toBeUndefined();
  expect(build.earlierMethods.length > 0).toBe(writer.earlier);
});

const build = (model: string, buildId: string, uses: { star?: string; liftRaster?: boolean }) => ({
  model, buildId, expiresAt: `2026-12-1${buildId}T00:00:00.000Z`, packsUntil: `2026-12-2${buildId}T00:00:00.000Z`,
  earlierMethods: [], earlierCoverage: false, liftRaster: false, stormLevel: true, ...uses
});

it('dates each capability by the builds that still use it', () => {
  const rows = Object.fromEntries(matrix([
    build('gfs', '1', { star: 'v6', liftRaster: true }), build('gfs', '2', { liftRaster: true }),
    build('icon', '1', { star: 'v5' }), build('icon', '3', {})
  ]).map(row => [row.id, row]));
  expect(rows['legacy convergence descriptors']).toMatchObject({ builds: 0, until: null });
  // The API reads a legacy star build until it expires.
  expect(rows['legacy star descriptors']).toMatchObject({ builds: 2, models: ['gfs', 'icon'], variants: ['v5', 'v6'], until: '2026-12-11T00:00:00.000Z' });
  // GFS's newest build still has lift rasters.
  expect(rows['lift palette rasters']).toMatchObject({ builds: 2, until: 'newest' });
});

it('dates device code by offline packs', () => {
  const row = matrix([build('gfs', '1', {}), { ...build('gfs', '0', {}), stormLevel: false }]).find(row => row.id === 'no storm level');
  expect(row).toMatchObject({ builds: 1, device: true, until: '2026-12-20T00:00:00.000Z' });
});
