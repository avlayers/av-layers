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
    gfs: '009b12611e3e854596652469e59f3fe690218ecdad2502758bf0a984ef53f6fb',
    'icon-eu': '4aefd7c5408cfe6f57cf76d0628f6887de08dfa0b7855446c741dff3b2ea322f',
    icon: '956f359598ededa2c5ee88b0121c7f04ea448f931c81942cb06cace194c7e940',
    rrfs: '47ec25da93b2365944f7e72fe8634446f252a873d94c1bab6b84c8c156563a14',
    'av-wrf': 'af61d96f810c37b001b4fa4df947a285b139e0bf4e55db4cd1949b22188ef688',
    'wrf-va-1km': 'c9f26a1ce3de76f1b1f7b13da0458532a14a78479856b99bbef6f722bc978b30',
    'wrf-nz-alps-1p5km': '4a520045e77bb07a1c9ee8a1ac909d225bba8494877f34665af36f9dace487f8',
    hrdps: '9e99fe72039bd3dec33b2a8525304b510f05787ed86ae5c974e0895ac89cafca'
  });
});
