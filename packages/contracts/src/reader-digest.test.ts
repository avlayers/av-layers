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
    gfs: '094a80d54cc9c9e5eeb79b580b1c7c66796526ab0da4fcf9d9867dd89c5148c2',
    'icon-eu': '4bd982babacffe2b5f108491c9b235845944d620a04dd49d319fbbf8dfdab3a6',
    icon: '855c5af7d9347a986906e2567699749b4e34617218c77625e15d08e4736a1f0e',
    rrfs: '474ba155988b95b20efe377824ced45631916a6fe017704750dea5ddb6a0f49b',
    'av-wrf': '9bffc4ab56902169e21528b0446d778bbfa2acc40c32dc7db1f9a7415b5cb211',
    'wrf-va-1km': '6b2026e9a213348e50dcb9fbe1b311e6d4983e9a261a199ce4226eab37649774',
    'wrf-nz-alps-1p5km': '9fd2654acfb03efbc5f5bd2f4ce521ad42a4856afc98eeed4cbc25cc0164cb95',
    hrdps: 'c8522b9a801f0b378a92f31686cb4a355daf1e2d32322658bce5fc5a8f7dc48b'
  });
});
