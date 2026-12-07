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
    gfs: '1fe60b6b00cf5e99bb30176340d2fff03d4dfff63b58a90d1833182635b35cdd',
    'icon-eu': 'e1d8cb0b72749008d2eecba1ee889bfaf3d234e753660dcf8827d470904fc11a',
    icon: '01c638a703f3852c455f613a34b05424b721b14e2be90a19e5716f17f9e91e65',
    rrfs: 'fdfcba55e1ccc42ef9de39fd3c9979eb30fd0496bedc22c1be30bffceefb1dad',
    'av-wrf': 'cfb63778efff9fd8431add82d779d484dd3e2a69ad7d82e2d4b2b6280ba4495a',
    'wrf-va-1km': '1da6e8ec4a566b81438cf3a34747e0fd5153a05481808afe1e57e0ebc71c49a9',
    'wrf-nz-alps-1p5km': 'a1baf68d0ab1f03e081cea8e2e6c5daf14aa9fc4b87b8523810d5b898ae37465',
    hrdps: 'fff1ff40842ee5773ee81d39a3822e541654dcf360ddc3e8ae9da4f062fb74b4'
  });
});
