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
    gfs: '7dab13e501916124eb8ef3500714d0db2258ca429188f3dcaa64921f2c0ee41d',
    'icon-eu': 'ad403ba6a74d3aeef9bf73e316cfb7825d67b41c53f9f6eaf69b4a75c883f83c',
    icon: '819765b476f1ee507b526853bb7f07d434d7e6add9e477a3a0cf8e767f8eeebf',
    rrfs: 'e9587c2b636eca6e42b44a8a63063ecb5e5f76eedd368283bb02f2c27b7437bc',
    'av-wrf': '93298a7d2b4e32e8cb030edcd655632a31ea3423368d3451ecc3ca54ebe5e5fd',
    'wrf-va-1km': 'a689464c2907bf0d3dda0d22b4a517ebf80a6e519bd69e2349fd7e8fb1f143f6',
    'wrf-nz-alps-1p5km': '051e6bd32ae7c3e330dbd92e9bc5b54dcb2fda6cc2bce8e38a34b51651a34383',
    hrdps: '9235746515bb3ae3a1c77f1b3b55cc84fd76a1ec6ecaa2d552fa4021be7be8e0'
  });
});
