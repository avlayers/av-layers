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
    gfs: 'c1e02cbde5dc895c38917ccc702b3863f9effc79b16102e1fe61db9d6795f870',
    'icon-eu': '682464d0d213f6f0fdbe6d5cfac99edcc16b587c500b09ee41ace5c86621eaa8',
    icon: '7bbdff633cd863a554674a654d0a83dbd66fc48cc7ad49468f2bf77aefaef322',
    rrfs: 'cd8fffd615c5cbb33bddc3b184c146378b1b30bcccb0f45f7d0786b99f91d745',
    'av-wrf': '464aa274cfc54aea49ee21ebfe2589b4bb7a3cbce5e90162ab1f8ec40b4bc6c6',
    'wrf-va-1km': 'b2c85d140a378b2322cd28f79ac56ca6fa7888dcb686fe1a8ebab0e0d5f33561',
    'wrf-nz-alps-1p5km': '1fb597ba7ec25bcf0948208f21b712dd64fa7984237af1e819d97ea30f942845',
    hrdps: '9ff31f895041383cb3a58f4a33b2fb5728cc01be01796f0b0bed78b13099f896'
  });
});
