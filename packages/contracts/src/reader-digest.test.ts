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
    gfs: '9bea5dd4c48921edf8c10794c20e6dc647768e8b05615a0d42534708d99c7f96',
    'icon-eu': 'ad3dd8fe17d28a07f13109a1162dfc3a4c649b58499ecd318e3eb37c766bacae',
    icon: '72c3d9f2f67cabfb5db5f9444d2c8a7d27f1c41fa00ee9a24783ae117107efd9',
    rrfs: '8fc80f9660dc7488c3f6a5e84c653771824278dbb81b486c5982d61dca6177d9',
    'av-wrf': '6cf90ade7a0dced9d5cee82ce992c2c47ba94b77476b503ca6a7646f6b335aa5',
    'wrf-va-1km': 'f715091fd4ec4a163b7480f9e21f3cc5340c95a7079cd76a844d3ada9b15a679',
    'wrf-nz-alps-1p5km': '62e86037f5e9adb651d7843f5711947726dbff50e8f3d36373829da67274bcea',
    hrdps: 'bf0137be12d9e6646c7cc9aa95119d0d2e7fd731a1fec9d7d770407106fdbe34'
  });
});
