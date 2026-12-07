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
    gfs: 'fed23fe2a811a7041f4acc14e20ec637f70b4b3ca7c751486ba86c5ef13fba75',
    'icon-eu': '3fe35e34aec4860fc4a4b0bd7a3ee26955fe2520bc6cb16dc80818a444fa61a2',
    icon: 'e080876415df5563f8f3c9335d641c34fc8ae2bde9da2e1fe602a6b73f214f1c',
    rrfs: '7a50e0f8270ee4a355cbfe5686e1b331b279a439fcdb2004f687eb641634f548',
    'av-wrf': '11dee69945634ad009b7ef38f2892f6293ca73f798402e4c0467aba187f53098',
    'wrf-va-1km': 'c86af28e84b756d1d19cbdcfb6f24bd9b6170e44f052b5f21210eed84dba362c',
    'wrf-nz-alps-1p5km': 'c53b044caf50258d6caeecd5cd8a0458d811d8a6896b52ae6eb92369e9da2505',
    hrdps: 'b88ef454a0532c784f74f8de022b765b44c6c4bc2ee72dcfecdc9c72af94897c'
  });
});
