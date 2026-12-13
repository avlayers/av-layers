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
    gfs: 'b01725149da4fe8c26fa418daf2d5869f8f59fa0950e4c08a5bf35c835c0e509',
    'icon-eu': 'e70a565cc35c94e44ddd984c0e8421399fe6c756ec763575027f707e94716cf4',
    icon: 'fe2e877dcc4fb94817b31346d6fde8fea62ef76986cf5ad5ddad2a38330b5bb6',
    rrfs: '50e69abd2e831c0ff20bfbdf580bd2ce6b99d28c1dcdc80934d1199193cb095e',
    'av-wrf': 'fc1a51b6cae7f5445c7b1bd2c3db8fe22debf5cd9b2da074efe2eb4a155757bd',
    'wrf-va-1km': 'cbc4c4d277fa547f0fc786a55e78d864c48b305c803285bc20a550cf7a0f8fa3',
    'wrf-nz-alps-1p5km': '6f640cd7b7d525c57fce4ae2e5947224861409af5118047a84b19930339ff094',
    hrdps: 'd49484e7090626a61e66091225f0fb301fd9b651a635e357e25a5443c2079933'
  });
});
