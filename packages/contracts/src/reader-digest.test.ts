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
    gfs: 'ba0509410f941881d211db3736bc7f76fef3020b80c81b528dd72c78e9bd6533',
    'icon-eu': 'bfe8180538a01da94c603809882a3f3db0ca7c48774d260b3c000bbd61a7edb9',
    icon: 'ea6e35c7820bddbd14413962b745fc8b25efdcd3964348cdb2d06a8cc62461f8',
    rrfs: '7e7f7ddbf24588b85e42d847b7f9680807f813acf23b4ff7f477999655636586',
    'av-wrf': 'f25a9aeb63c1edf35fdc2456f7d3e5e44b1aa9b071fbd806449491882d96b24f',
    'wrf-va-1km': '1bf9e26a25770e5876c57f3d1181a11e6e66bddd66994fd7db164b2f25a39428',
    'wrf-nz-alps-1p5km': '338cf171892134ccc100b650387c3a27e09bc1a746303231fa387a16a4edab1e',
    hrdps: '323e608ec53aff30c120855952fd950a63e7168c3e2d5d40090f7aa5188a1a89'
  });
});
