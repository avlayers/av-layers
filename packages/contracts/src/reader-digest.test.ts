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
    gfs: '9db9bd75986cf25886263e7e868ffdebac32bb015303fbcffb7a00c434f0d48d',
    'icon-eu': 'e5033f86977068233297d82aac710469434cf42de6c9365fa5b3b493416d3765',
    icon: '2ac0c87a2259ac4ad4722615bbb7ff30c55bd5d12231569f777b96f7b8df7aee',
    rrfs: 'f2f146abb772480e2ce3214e5c4c827ccb7a6ad12c30ea20a71b81fcd60621a0',
    'av-wrf': 'cabaccd092118a41738f9118d8555febc6f8b2cfd3b6c563cfd14a3c7cb15ff9',
    'wrf-va-1km': '4a8b9cc2ca4aff345e0d2341c670f729b67b14b82057fa055c196243c7e50c26',
    'wrf-nz-alps-1p5km': '69ec8bc5f26f1cee6c0c6197fb875ee98b96efd2e2935926a2d85d4be6ae3ebc',
    hrdps: 'c9e3ff514dfc11444592d5da19cc3d5b6e4cbceefe74ebff4a2eff95d7c81ba2'
  });
});
