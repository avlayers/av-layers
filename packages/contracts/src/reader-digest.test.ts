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
    gfs: '9260d29389ff61b9df07015541a297b00492497c9fa084ff21c6307db5f760ea',
    'icon-eu': '5849c6ab10e2156082f41fcf3cb35fe8d5d2983f7d603ea81622dc4fa6a226c5',
    icon: '1b59ace1fdf4b0146c08587df62314356d8010f4cfa2e0b431317222c9485969',
    rrfs: '37393a3fb9ee2c84ef3c4801e79b80f32dbead0d43318c8b050330677df47757',
    'av-wrf': 'ff4df505b6c7e7c5d90c4314b09308d4b9ac30e42c5669f98f33eec6e0030970',
    'wrf-va-1km': '98c0a2207039aa5cd82f8f37b5e1cf1be91892f85dc5e9c49db05c9db38b7696',
    'wrf-nz-alps-1p5km': '09ba022d71eeacff9c8f6643df3ea1ce8fed685bbfab255c4f64c39a59f7a2a8',
    hrdps: '40223420cfe045dcbecbf8ca339bfe201b2f0e30865c500f6498aacb81b2c1ce'
  });
});
