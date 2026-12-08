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
    gfs: '5268e6272fa0e7f0b0756ec3810f186e42ada996cc438cf95cf897e18809e970',
    'icon-eu': '6170d0f16810434791f77c94dc03a41434b4347ae471b442894723c7ea8b01ea',
    icon: '117c0edc5cb0f2d4f01224432852a4b7ab7d0cace446159f7149dc8f0290560a',
    rrfs: '1e8ad81535acd7f42b5285a16cf1f6bcd345fe65cca28fd426f8a6fdf7ad3473',
    'av-wrf': 'd1445bd1d6e6234cde9900316b8ff845f8ce02a8751dafd721c9d14b5334ddb1',
    'wrf-va-1km': 'ce6f3af67ced457844c7944e865f4aaa6115cc91495978b3458a754431c434a5',
    'wrf-nz-alps-1p5km': '4188cf692f4311024cec70a99eca5e3b257d904c2ca8cad2ecc360dfbf0cc832',
    hrdps: '2a397b8c1c0f81c772b9e6a014af27413aace65c64b77f969cdd1761d282f732'
  });
});
