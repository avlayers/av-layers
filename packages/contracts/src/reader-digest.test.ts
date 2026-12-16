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
    gfs: '818725431a40ac4977d5796affa53e243c6158e3c6605ce9b938b4203b3eed9d',
    'icon-eu': '5e384af8363414e5be00cfc138e38ce5531c1ece3de54bc696fa508d08bc75dd',
    icon: '890f55a19d8b252141acd6409d392d2011c1557c5560cc834a017b796a4ca8e1',
    rrfs: 'd45d0f707d08d4196b2198877d3a4cf972b68c942e9314d2b72560142c9d3165',
    'av-wrf': '793eb4e7ebb78b1b72c8055c4b0d608dc40538a6d832ebbe6c91e473313fdbd4',
    'wrf-va-1km': '6f57cfeb14a05bad408af326ea16032b5e3c9bdb0070e3e7f6d597ddad53d683',
    'wrf-nz-alps-1p5km': '574c54eb67c099d2a15c93721c23f90d33225796cafb452c24ec9b4b60e3d1a2',
    hrdps: 'a41b21b87170a72f7e472bbb3dd60c0a5a62d8b67f315be5665ce4b317edaeb0'
  });
});
