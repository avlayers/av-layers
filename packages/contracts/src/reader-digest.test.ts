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
    gfs: 'aa59d7bf90d4c83931fd77ca9ae8f9fa55dfac116509df89a0539c74c90721b9',
    'icon-eu': '40dba7a273234f7a8fbc7f5a3c903324c654994b9e4fcd9ef1b0fcbca3c1a6af',
    icon: 'e959030c728c55ce220e8caec5f132796fde2bff27a3a8e3fc53870966e4a49a',
    rrfs: 'fddc84f77e26c88fe27821ee82711c08469b1eaebbcd4aecb7c05e0b82e737e1',
    'av-wrf': 'fe68c44e59ec52d4c652bb67271c3a4dba209cb76d6cd503652f59de8faf2063',
    'wrf-va-1km': 'd9441bc5387ee018bff86aa7963760a126fb9d340186f70ea8b6f357301e413f',
    'wrf-nz-alps-1p5km': '73d7af82f7b3f704cc8da640d8089661f9153066ec2111de319c1874c3ab1618',
    hrdps: '4cd05df4367dffdab48d784122d7c47f64d22eb9a1cee3af862b3abfc14bd6d6'
  });
});
