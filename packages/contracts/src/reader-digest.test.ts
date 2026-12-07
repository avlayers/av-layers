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
    gfs: '2a5fbbadb4786571373bbf056b6897d8350b08f551b3fff42ebae822ba2ca0b0',
    'icon-eu': 'dfe9f89c48dca6d9e080a8d73242d0e37595546cd0e25fe30bbfa06a60b33d54',
    icon: '5b2665c3408e33a9097b2fe2d010e33d315e20d89e0bcda0ce596069f33a975e',
    rrfs: '733397614a70a0c249cab44621241fc9293016f9b14cf09f0010905f62d441f2',
    'av-wrf': '991543446e98f0f3fc0e46d34f4480a80d526e824f54aae51b92c46eb1d59202',
    'wrf-va-1km': 'bb1d256a52a24234d55144f6ae59b0f1348000a2d57cfa318fd83d2c3e70ac99',
    'wrf-nz-alps-1p5km': 'add7665fc4895203416174192eaf716880d0d29ee6fa45e97850d2855cb5756c',
    hrdps: '7ffee9a188c768ac1a06bedd4d6c466fe1d6e5079d1cae49d3a21f474c92b8a3'
  });
});
