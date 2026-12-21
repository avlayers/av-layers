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
    gfs: '8504314e84d7f76143bea4372a4461eec0d03aebd151d5e5fc0d8b9e568416bc',
    'icon-eu': 'bb35b59a94f7a8c07c00d38d66409e8279a844482857537a52a37d396e700d3a',
    icon: '333b2c0c781e27a3e2624707145d42710ea5af95ce075cc5eca07cc5c426b6bb',
    rrfs: 'd82e6b150212a683fa5871ef0e3f872451242fda76ca33976ee6b7a2b760f8d3',
    'av-wrf': 'a5607f48769019164f29cbdb6c33ad86c2828e91ba2232b37861344117b13281',
    'wrf-va-1km': 'bbf9f5a72f0cc913cded1670949c97765fc796fee69b3df2b98b35d47651c1c9',
    'wrf-nz-alps-1p5km': '0e53c366bbcd008ddf1b97e71648ab0a1a7276802e0db881229e767d1bbf960f',
    hrdps: '73677fee8c957040e54fbe7b1494ec24823dfa3ecdc3e587e7943afa088e1359'
  });
});
