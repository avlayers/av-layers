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
    gfs: '6b44bdfe0c6b0ee91db0347c34c254a650f37d0b3d174c33ad77ce4cc5342778',
    'icon-eu': '899e41c6f4da8a80088b7bcfb1f22264a2c054088d5f68e120c097d3672c2868',
    icon: '547d165187c514b066ee37d3d53586d35cfc70a024bd7251eead1b7c53b1bf83',
    rrfs: '55c9f29adc7a01268ae4d25fdf9c42a35fcadaf6d44571bc90ff8a139365d66a',
    'av-wrf': '13fd9babb7cad78dc58f3b7069731a1ed78d34fb4a3d3fbc68a0f7f58732171a',
    'wrf-va-1km': 'ab206cb350b7834fe35c0add31852cb7ba89c283339ccf7697b24de2209754f3',
    'wrf-nz-alps-1p5km': 'ccc758e01e895a1ca59ab6da50591ad521239d53ba2f7037b2f9768d235e3f8d',
    hrdps: 'ee2f789e17cf1322fd5135724888f537af3b5ac7e41482b65e55aeada7a81316'
  });
});
