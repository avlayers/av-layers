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
    gfs: '8e1b482c125ed1dfdb96069dfaf26c7afadc692565b74e2fa9c70807485f0e39',
    'icon-eu': '620a251c16e5d6965b434e5812b183280a4f79fecff71fa60e00c5fd4584db61',
    icon: '7cfce0a5e7149bf3b1f6a7bea80dc45f1572fca23fc475030ed9af9e11f65adc',
    rrfs: '2d25544a821b3c6bd153a0858f7720b68006db11764b8022b3abb100e7857863',
    'av-wrf': '6fc6d215e13341b89fd95e27b0df03aea191513bf41f81faa914afb88df53758',
    'wrf-va-1km': '9ae99f6741111d0a0b8e7b7493378acc0a8039363a5773c58f1d996391d8016f',
    'wrf-nz-alps-1p5km': '237be8a464d046d5c1cd93cce456896ac811a0a327faa5f35243deb62947efb1',
    hrdps: 'adc24fe3b91a474367a63da589f00243ae001ec175a0d46104ac7ef03dd9ae95'
  });
});
