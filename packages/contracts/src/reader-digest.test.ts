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
    gfs: 'a3697ee2c1280cdfa3690b00efde846c007b152d23f32817b528bd643e5acda9',
    'icon-eu': '8a0eb1d884ca1eaa9d18e8f0bb64fc5b6a74e53920345de582372db6f2f19bb6',
    icon: '1fcb14358f6dd258be47be0976aea8b64eec24f0831893b15654bd112922f7d6',
    rrfs: '5c3b19492f062615a1a000c6bcdbf2442c364e5311546a499735f3f860f947e3',
    'av-wrf': 'bc0060c0363323f2a2828a66e14db46bed7f3f92e03f66fae043a490405cca2f',
    'wrf-va-1km': '1cfc9c9628ab420b8fe85cf394273b227a285dab63341c2d558faf1ed19665ce',
    'wrf-nz-alps-1p5km': 'a7f69cd9fcab76e90b75167a0501eeba328c6821238b178c2a84baf95150caa1',
    hrdps: '6d1e5ebc3478728961eccd884f616eea2465d720520767377848517f70f788c7'
  });
});
