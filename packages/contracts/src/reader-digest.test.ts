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
    gfs: 'c3e2405c4426fe58636683b85638aa5213ae450953e5a932ac281614067cb291',
    'icon-eu': '23b39fd04d53b30453b4657094ddc9164bae39bc18925e1456913b15c64f9a0e',
    icon: '5cd6e5d3b2ed01c7cd08fc4078bfe385fb289a87e6a95ceb25021a8cdfdbd2b0',
    rrfs: '40974d14cab10c5b915f14d5b14c3b2672ca65ccbafbdd9b0eeaecdb91de077c',
    'av-wrf': 'df906ed51d06cef8636d580d0c2e332b7bdb086f9b35ac572acc8639b2a7b4e8',
    'wrf-va-1km': 'e771391bd9ad7a37489860d8eacebe12151935869955c4ff6c528e8f1db16a33',
    'wrf-nz-alps-1p5km': 'd5c8b2ea91065cd54d8daf956b60b8ab378a028bf8ac1172f71f0a722aaeab29',
    hrdps: 'c5d02ff3668905a47f72b762a036e54a0b4c430ff39dcef6d7ae03a59e2c15fc'
  });
});
