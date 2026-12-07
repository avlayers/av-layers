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
    gfs: '3b1fa850b21d6254ac7b191c8fb5f181797b359a27fab527e27684680fd29eea',
    'icon-eu': '14cf4401290330c96d58198beca10699ef0f0f35b444df2da2cafebe2db5e698',
    icon: '89b2fd3e3804b79043b8c9fabe9caf50a925d7046a00dbdcf6ebed1528744896',
    rrfs: '85f85e0b5c3a311d9161dcc0393f0e89170c1b6a1f807842d3364a6a2dee7d49',
    'av-wrf': 'f19de0a57fdbea420f1e52d0cf8ab1294c2a1c734f9cf647fca5061165aed8ed',
    'wrf-va-1km': '365197cbec77c5c46272a6f8cd01434407567e17b3ad859b68b54a8dd0e391e0',
    'wrf-nz-alps-1p5km': 'f89b29985e653accc94104faf6fca1ecd1ef8fdf6adb270a9d1c286bcc9c1178',
    hrdps: '9021eee6786de54e9d87fd0a47417e294b7ca5885801335b5a4ba46379799374'
  });
});
