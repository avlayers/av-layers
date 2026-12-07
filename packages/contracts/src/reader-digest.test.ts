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
    gfs: '7eba7953bc365487374cde3545d7202204c219f39d2acb1345d1173373fde986',
    'icon-eu': 'caf36cf3060c58185b6e2e75205487cc880e569428beeb67f4ffd2125a2d87bf',
    icon: 'a7727f0fdb5b98be2cb8d4c4803396a577be95222a71dbcf5c88e989e49d2fad',
    rrfs: 'c9d579ad39b23bc5deccacab383efd9633d69af5ae1eca26a1f229fe94069882',
    'av-wrf': '14cf4b4738fef0b243a9b7b646b644bf5fa0066b54b4f1a83cc610f69d8334ee',
    'wrf-va-1km': '7d69bb0ff92a765f7350d5e62d24c30b4405624f3fbcf8808ca41a3348b4a51e',
    'wrf-nz-alps-1p5km': '6c89461a99dc83b4a0a381d5439a3fd739b9565eee9300d167327bce0b1d6553',
    hrdps: 'e42cc72c095ab111e323d8a268e705a79db40659e9971b975ae3d16cca0c5d22'
  });
});
