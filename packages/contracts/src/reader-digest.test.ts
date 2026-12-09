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
    gfs: '0dbb5d6621c6a9c317a78727dbd70f968b1eb781eef55e065e8b1f83abbe4d33',
    'icon-eu': '0d68029a1f8c0fb118c2cab233d10411855fb26f1d1209d48be6f48fac6d0b08',
    icon: 'fc4800198338eefb92a0961e13ab581e786bf0685769e3377b9188322a43eeff',
    rrfs: '0ffe6db8a80971bccf7deefbc29f15cf136e0796f22edb18fa89e07d2c32fb9d',
    'av-wrf': '5d0b45213b6f387ccf5a93b5ce0219ebe777a69ea1e490ea061a363576d7591e',
    'wrf-va-1km': '96b23ba152cf8fcde17042d6a98664ea42bf56663d10b8e88560bfda5c484bc8',
    'wrf-nz-alps-1p5km': '668db96ad2db1182b14c97ef838906e26a5f1c10aedf6c7963edc602005f43e0',
    hrdps: 'ea1b69e43dc658ecb0d982fcbb9e915599039406dfea0a6c2385ff3e3bebc6f0'
  });
});
