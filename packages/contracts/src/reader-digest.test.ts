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
    gfs: 'b3de52aea7f4776cb1b1f97bf224dd27f7045aee2df377d7b1c14bb5f6847e5c',
    'icon-eu': '382f7c6a1fe3c450923a5718ca592b2daf6d95c9c258f8d89027004c1929754f',
    icon: '32acacb08d7a38fe0cff33c16ac6655b37c9c0650456dba8d9dddbe72c2263f3',
    rrfs: 'd4048871a92a6181a24425cf5b8435ac738c596a55d563929f124ef9a7c4c657',
    'av-wrf': 'b6b58cc8ce35e64abe8bed329b1d026c718d9c7a5f0ebbdf956e62382a4404ed',
    'wrf-va-1km': '51c9befb79f99ed5043ab78fadb05d30f1298ba1d04f42e16a34b700ffd68601',
    'wrf-nz-alps-1p5km': 'fe3252158a4fb5ac5ec29f1ab1b80ba3619759517fed4349904b30dbdb97d691',
    hrdps: 'f094573a42785f5939189c1ef1e6a0282de4724ffff003edba87ea345b7f8ef5'
  });
});
