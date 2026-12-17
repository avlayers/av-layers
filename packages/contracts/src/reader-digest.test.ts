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
    gfs: '3e047c9cb38ace898cdf27617898b46a07c09f1840ae66f74d1ddefff1e911f7',
    'icon-eu': '81ad7fd424a308271cb081fab0f9a688d7f5e1f71d04372696d9aaf294824b2a',
    icon: '892b498b36203334dc72a4c3c34af7198fe3a774b71a49954463100cab3a87a4',
    rrfs: '3160d11e061ae0112c0c6959c21e7c0a9900ecfbd5c8c091c030d2a9aab78af7',
    'av-wrf': '41a543fe0d3aeba90e156afb349f3c34f855b4fe3d8c2fe7f28c4608b5d7bc47',
    'wrf-va-1km': '45eb5e6357a3a3656c7ae29d12a8076a18374fb0efa8239941c2fea4382beac4',
    'wrf-nz-alps-1p5km': '8d3445f56bd69eae2759f4d55e294dfa1c0e0265feeb51debca4d0bcb96cc51d',
    hrdps: '8e5765f6ebfded5e700c6f375978b8d47190370d4a5dd1b8e27a08ce3d0dbf90'
  });
});
