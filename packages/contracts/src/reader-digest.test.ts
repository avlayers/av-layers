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
    gfs: '718f50c949d2c7ff4d61d92918e355ec738210ad2233a45492b6c7939dbc55ef',
    'icon-eu': '851ab85f7bd9773a789599f638e4134a755c7508e3f51b51f47e6d70e3863d94',
    icon: 'dc6c452a2d4be6b7806983c0e612e97a610fb2ded3a44703586972c6122f8648',
    rrfs: '85cc74d439b5422bc687c45e2335c534249c35a852ed87b0c17c80f99814c213',
    'av-wrf': '55b93e4f50b5b8d0daf7cc18422a0b7b7d7f30aa8c7c0c56b9486ae32b3bcd9f',
    'wrf-va-1km': '21625aeaced778154d6219a70babcb5b26b72cc5d8a923c90bd494c25341d7ee',
    'wrf-nz-alps-1p5km': '33c86fd905f44f75b183014b6694b52c5c41db5965398f445d94678b7743d4fa',
    hrdps: 'd98163b2928f7fa056849e0eb85b61d460df7f4e67067592c1ddbf1b92512039'
  });
});
