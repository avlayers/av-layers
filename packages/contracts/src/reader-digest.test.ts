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
    gfs: '39aa4ea0f9ac8b68860787034e9363bd449cfbd2d8a3845a38b20f99e702d9bb',
    'icon-eu': 'eb6c48ba578c79f7a05bdce59040b160fdd0891d6d6c40c79b5ef3e066f8c6a0',
    icon: '3ea8c686840e218e56e36daa96d0898d17a4f1905a77364085e71c0ff9ea7e54',
    rrfs: '23bd9a5036f1a536ba071dde835102cf7e52011e8fb973703a3b4be5c9c167fb',
    'av-wrf': '4fc69e862f36d60eefc4e03e837a186591480c525c2e7d60ba622f24d5565a8b',
    'wrf-va-1km': '224bcbcfa590f7fb88fa6066adca701406aa5c6809a7bd8b4c5cd3e3ac124d39',
    'wrf-nz-alps-1p5km': '66e66cb2acb67fa1f18c36d81914b5467536dce129e69b700846283b45df1725',
    hrdps: '09e27482890bbeb3da761e5ca0c33d9e2c4d33805bde30f71b99feba6cf057ab'
  });
});
