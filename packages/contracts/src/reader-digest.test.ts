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
    gfs: '3710610295f52ee91bdc18de4c4124398b388ed70f7116c47bde63cd940a2812',
    'icon-eu': 'cf2582624f54053a4df6b5723783be8429bbb1f7055f21aa6a5f28f22594ff71',
    icon: 'fb58ecba61bcd70835cafc1c2f239bcb9aa5d42bf3204caf8606746a7e3924c0',
    rrfs: '6d60ad723c580e4bbd0b75852f1fb92907d39188a72c60fc24dff8a69320c5a5',
    'av-wrf': '1d092fe4831be4c5d42806dcce894fdadee1cca2dd04579db1821fdb11507b59',
    'wrf-va-1km': 'a772a32977dca6b8a62d1983b02b61abc994de9eb508a7b595a64e0953b20345',
    'wrf-nz-alps-1p5km': '65b3cba1f30cee2394434d9ba62ebf0b8720c4494405e0b64821dfb1f0c941eb',
    hrdps: '9d993e5651cefe91809875afd252753936cfb00f39e6ecfe134345f47d627b47'
  });
});
