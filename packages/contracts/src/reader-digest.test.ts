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
    gfs: '561cb2ce64a9bfe8bf1d2757e48fe17446465cb384754053037acf51ef0ec1eb',
    'icon-eu': 'e9e0bb5ba8519d16c498821dfbedf8b6030d946bda0738bcfe1bd812a8aebaec',
    icon: 'c57bb7ad816380814463e08b1646fdc517d6aea534a3921b586e6504e0f2f0f3',
    rrfs: 'fec7c35562e79732065c2682edfbd4732f2ce85381afb5b05b9c82bac3f64cc4',
    'av-wrf': '8370d149ebbc8e890e99f0aea223d0caed8c7f954810b0ab5f1a9df6921bac40',
    'wrf-va-1km': 'da6ea71462dfee016db260d800e95763d4e949b2c91c547cbdd7a0cd69174702',
    'wrf-nz-alps-1p5km': 'ee08fe40861e0664eeb54fbc1ac878be419eb8b8d1bc79f3894bd2ba0ff50a7d',
    hrdps: '26fab9e4a41741b48d5ff4dcf29676519ae2aa5c4c8ed0482f2fef464ad8978a'
  });
});
