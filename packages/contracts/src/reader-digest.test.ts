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
    gfs: '1afcc0e023a5c2edda4c2619dc28f0ba62958997f0e68d57972158ad9e5e2cab',
    'icon-eu': 'bb35b59a94f7a8c07c00d38d66409e8279a844482857537a52a37d396e700d3a',
    'icon-ch1': '82eebaf3bc6e5820cd8567b9932bec249a8d98e7391cb652de582c4fbc81cae4',
    'icon-ch2': '3c977f425f7f7dd11c39fd575c28d78dd5df9a9148db8e6006a24745f988867b',
    icon: '333b2c0c781e27a3e2624707145d42710ea5af95ce075cc5eca07cc5c426b6bb',
    rrfs: '610a46a6d7ef1c734f7fd5cc3c810c355d748860058124a015b91daa057b269a',
    'av-wrf': 'a5607f48769019164f29cbdb6c33ad86c2828e91ba2232b37861344117b13281',
    'wrf-va-1km': 'bbf9f5a72f0cc913cded1670949c97765fc796fee69b3df2b98b35d47651c1c9',
    'wrf-nz-alps-1p5km': '0e53c366bbcd008ddf1b97e71648ab0a1a7276802e0db881229e767d1bbf960f',
    hrdps: '73677fee8c957040e54fbe7b1494ec24823dfa3ecdc3e587e7943afa088e1359'
  });
});
