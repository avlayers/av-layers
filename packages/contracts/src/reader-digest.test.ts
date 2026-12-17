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
    gfs: 'aadd3d1880ab1e0e5f6cecb90904c194ab664240d88c550578e02ec99bfcac7d',
    'icon-eu': 'bf9b1857156e34988a756be8e6976efd901667cdf66bd0cf602c21ec3c531255',
    icon: '20e01775b54002151364f58a6aba9d7658e8b666d966c645c28fee4149b1a31f',
    rrfs: '4d00b2d066b410d5a8e275c4bc393ddc0c9239e4aeab4c575ea3f6de7ca626d1',
    'av-wrf': '3049c84e352da4b69c53f99a12bc8eb0aa8ec8a9e4183dca43a781fb675985b1',
    'wrf-va-1km': 'b7df33ce7857cdcdba3236658444297345aa2ac79c08b0d192b22a0b61b92d8e',
    'wrf-nz-alps-1p5km': '2ba473494821359427899426b53a1763595f0392ca4e203afc689f5e2da92fff',
    hrdps: '71821fd122a6f7fe62aa625045d324eee4c5fa18f33fa293ed670916275916b7'
  });
});
