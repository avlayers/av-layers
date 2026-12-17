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
    gfs: 'ca7aa71e982ff8debb819ffe37be76d41aea6294d14c2e1f3f8e19a0b2cdc391',
    'icon-eu': '60ba432f32d29354b12791c42d4f23d685b55ff25191a20a0081c5b9ef7843c5',
    icon: 'edecfc4bab707f60dde0dba68b35fd04189336efc49ad969ecadfb894fc0ecf2',
    rrfs: '651debecf840d3274c56b06f40c3599c5114bcbbf111e122c73fc5b47d57ed68',
    'av-wrf': '91545731ce5d425cd2dd02ca26aedccef652298a2215eec307b0a17a2035af99',
    'wrf-va-1km': 'fa42b57869d95ed2b5b7a45cd8a96943cf1f13a6117fdfde549d38ada99b965f',
    'wrf-nz-alps-1p5km': '3581a445c8d708fb876221773ceaa6b7bd684e61116203026621c1b5ae36e6f3',
    hrdps: 'bb636b7c5306af38e8af7c7707e6ddbab46d3270baf77e801fa60c7e388724f6'
  });
});
