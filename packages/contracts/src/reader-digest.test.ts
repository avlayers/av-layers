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
    gfs: '7d68448d81a9fdb2f75cf1157437c452669f051b9770bcd757824def9d90d982',
    'icon-eu': '627c2a3fcb71d2ef6c535cc24bb79512cbd712f20589968b59f6e7e400d082fc',
    icon: '5182a9434a2c28135be69a6fda816444b9e4a3f9a5d35e6a78ae93b6151c5028',
    rrfs: 'c6d8767d97b1fbfadaf3d3b0b04d42d6d802584dfaae2eddd304b69dd5fecacb',
    'av-wrf': 'c5cff8bf4af4bb10e727329fa29948586e02e517a6954a5420f31abbde25061b',
    'wrf-va-1km': '0c64af88b7094399df7b8c4df83f6f1deb1d4802cdfec9da9b7589c6f2dbdfa4',
    'wrf-nz-alps-1p5km': 'ebe7ed1ff0976c00f7cf0690c261313bddb2892bf8f7b3bd3d59ea2173d45465',
    hrdps: 'da3c8ed9cf62da07447c60015fdbbad259b4d018ff0422d986d779800e1b167e'
  });
});
