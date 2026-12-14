import { expect, it } from 'vitest';
import { getProduct, PRODUCTS } from './products.js';
import { readerDigest } from './reader-digest.js';

it('changes with what the reader compares and not with the prose it takes from the build', async () => {
  const gfs = getProduct('gfs')!, digest = await readerDigest(gfs);
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  expect(await readerDigest({ ...gfs, label: 'Renamed', attribution: 'Someone else' })).toBe(digest);
  expect(await readerDigest({ ...gfs, layers: gfs.layers.filter(layer => layer !== 'star-rating-reason') })).not.toBe(digest);
  expect(await readerDigest({ ...gfs, terrainSubdivisionFactor: (gfs.terrainSubdivisionFactor ?? 1) + 1 })).not.toBe(digest);
  expect(await readerDigest({ ...gfs, source: { ...gfs.source, configurationId: 'other' } })).not.toBe(digest);
});

// Builds in flight publish only while the deployed API's digest equals theirs; a change here strands them.
it('pins every product reader digest', async () => {
  expect(Object.fromEntries(await Promise.all(PRODUCTS.map(async product => [product.modelId, await readerDigest(product)])))).toEqual({
    gfs: '3d60b72d412558045114778ff11f58e6e4920963e2d66aad9750675e5ffcf588',
    'icon-eu': 'c60c03af83af75939449e2dae0607c3d005c392cbe25194ab2238c51f8a76a44',
    icon: 'd112140eafe1f99e0368ebf8d2f9b864fc709cc6ebb052957c380592044558c7',
    rrfs: 'd68e9c9ea6838041c9cf8471911cc3a274b12d9efe4705eb20baf51aba8cc843',
    'av-wrf': 'a8dbcffbf72ab2b978253a890ad9bdaa6e38606a95b4e4341581d5b66bff61df',
    'wrf-va-1km': '61da8b4aafa374c103516e1125793602555db71bf160c6a9170e79155e963f03',
    'wrf-nz-alps-1p5km': '1ec07c1a5b94e6b88d73d44aaf5630394ccfd0aceeedbb476d9db28e83d6ca0a',
    hrdps: '2f7b238c95ad71f276193677065a418c3eae36422555d587ad3a4a8d7f9a8fbb'
  });
});
