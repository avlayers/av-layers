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
    gfs: 'cf5ca5b40d28c5dbcbc86ddac9ea1d3f42800406f74731b6adadff18dcc2f708',
    'icon-eu': 'e793aecb0192e8013d2cd90fcd2c5f30d8ada685e3b3f4c97d95b4f767f4985f',
    icon: '8f51f16cad01a9861645beaa787be7f100caa4cdadd5661192f4c48b49770df9',
    rrfs: '6060c034792ad30fe9dd1f41f4360fc5abcdca9daf48dfec6a7a96bd4525b271',
    'av-wrf': '76f23442db828871d60271e3bea12a145382d13ed2dd4c13e4859ab56a072808',
    'wrf-va-1km': '7c69ae03ab5b97b596d7f5464ba38dda1366906e05d559f5aa38be153077cb9b',
    'wrf-nz-alps-1p5km': 'c5712f85d4823012400601ade6e75f6faf91928b7ee8512089e7885dc7f86c5a',
    hrdps: '105a5d048b1ae1b178ace801accdbbd4db57b5d2650115eea7601060a2dbadd6'
  });
});
