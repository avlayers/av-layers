import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createWholeDomainDescriptors, type LegacyConvergence, type LegacyStar } from './descriptors.js';
import { cloudBandTops, CONVERGENCE_LAYER_IDS, lowCloudBandTop, renderedLayers } from './layers.js';
import { weatherFieldDefinition } from './field-definitions.js';
import { methodDescriptorSchema } from './method-schemas.js';
import { getProduct, PRODUCTS } from './products.js';

// The convergence layers and method of every earlier generation, as the code that published them described them.
const published: Record<string, unknown> = JSON.parse(readFileSync(new URL('./fixtures/convergence-legacy-descriptors.json', import.meta.url), 'utf8'));

it.each(['gfs', 'icon-eu'].flatMap(modelId => (['v2', 'v1', 'pre-upfit'] as const).map(generation => [modelId, generation] as const)))(
  'regenerates the %s convergence descriptors that %s builds published', (modelId, generation: LegacyConvergence) => {
    // Those builds carried no `bl-w`.
    const product = PRODUCTS.find(item => item.modelId === modelId)!, layers = product.layers.filter(layer => layer !== 'bl-w');
    const descriptors = createWholeDomainDescriptors({ ...product, layers }, { legacyConvergence: generation });
    const methodId = descriptors.layers['bl-convergence']!.methodId;
    expect({ layers: Object.fromEntries(CONVERGENCE_LAYER_IDS.filter(id => id !== 'bl-w').map(id => [id, descriptors.layers[id]])), method: descriptors.methods[methodId] })
      .toEqual(published[`${modelId}/${generation}`]);
  });

// The star layers and method as earlier builds published them, from the code that published them.
const publishedStar = (generation: LegacyStar): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`./fixtures/star-${generation}-descriptors.json`, import.meta.url), 'utf8'));
it.each(['gfs', 'icon', 'hrdps'].flatMap(modelId => (['v12', 'v11', 'v10', 'v9', 'v8', 'v7', 'v6', 'v5', 'v3'] as const).map(generation => [modelId, generation] as const)))(
  'regenerates the %s star descriptors that %s builds published', (modelId, generation) => {
    const descriptors = createWholeDomainDescriptors(PRODUCTS.find(item => item.modelId === modelId)!, { legacyStar: generation });
    const methodId = descriptors.layers['star-rating']!.methodId;
    expect({ layers: { 'star-rating': descriptors.layers['star-rating'], 'star-rating-reason': descriptors.layers['star-rating-reason'] }, method: descriptors.methods[methodId] })
      .toEqual(publishedStar(generation)[modelId]);
    expect(createWholeDomainDescriptors(PRODUCTS.find(item => item.modelId === modelId)!).layers['star-rating']!.methodId)
      .toBe(`native-star-rating${modelId === 'icon' ? '-model-levels' : ''}-v13`);
  });

it('describes today\'s method apart from every earlier generation', () => {
  const descriptors = createWholeDomainDescriptors(PRODUCTS.find(product => product.modelId === 'gfs')!);
  const method = descriptors.methods[descriptors.layers['bl-convergence']!.methodId]!;
  expect(method.id).toBe('native-convergence-v4');
  expect(method.parameters).toMatchObject({ minimumFilterSigmaM: 1500, windConvergenceFilterSigmaM: 6000, aloftReachCells: 1 });
  expect(method.requiredInputs.length).toBeLessThanOrEqual(16);
});

it('lists bl-w as a convergence output only for a build that carries it', () => {
  const product = PRODUCTS.find(item => item.modelId === 'gfs')!, outputs = (layers: typeof product.layers) => {
    const descriptors = createWholeDomainDescriptors({ ...product, layers });
    return descriptors.methods[descriptors.layers['bl-convergence']!.methodId]!.outputs;
  };
  expect(outputs(product.layers)).toContain('bl-w');
  expect(outputs(product.layers.filter(layer => layer !== 'bl-w'))).toEqual(['bl-convergence', 'bl-terrain-w', 'bl-wind-convergence']);
});

it('lists bl-w, storm-level then the cloud bands last in every product, where a client from before those layers can drop them', () => {
  // `projectClientManifest` drops unknown layers only as a suffix of a manifest's and a surface's layers; elsewhere it rejects the build and the catalog.
  const added = ['bl-w', 'storm-level', 'cloud-cover-mid', 'cloud-cover-high'];
  const carried = (layers: readonly string[]) => added.filter(layer => layers.includes(layer));
  expect(PRODUCTS.map(product => [product.id, product.layers.slice(-carried(product.layers).length)]))
    .toEqual(PRODUCTS.map(product => [product.id, carried(product.layers)]));
  expect(PRODUCTS.map(product => product.layers.slice(-1)[0])).toEqual(PRODUCTS.map(product => product.layers.includes('cloud-cover-high') ? 'cloud-cover-high' : 'storm-level'));
});

it('describes the cloud bands with their own method, leaving every other method of the product as a build without them has it', () => {
  for (const model of ['gfs', 'icon-eu', 'icon']) {
    const product = getProduct(model)!, descriptors = createWholeDomainDescriptors(product);
    const before = createWholeDomainDescriptors({ ...product, layers: product.layers.filter(layer => layer !== 'cloud-cover-mid' && layer !== 'cloud-cover-high') });
    const bands = descriptors.layers['cloud-cover-mid']!.methodId;
    expect([bands, descriptors.layers['cloud-cover-high']!.methodId, descriptors.methods[bands]!.inputs.cloudHighPct?.verticalReference]).toEqual(['native-cloud-bands-v1', bands, 'source high-cloud layer']);
    expect(Object.keys(before.methods)).toEqual(Object.keys(descriptors.methods).filter(id => id !== bands));
    expect({ ...descriptors.methods, [bands]: undefined }).toEqual({ ...before.methods, [bands]: undefined });
    expect([descriptors.layers['cloud-cover-mid']!.definition?.id, descriptors.layers['cloud-cover-high']!.definition?.id]).toEqual(model === 'gfs'
      ? ['noaa-gfs-mcdc-mid-v1', 'noaa-gfs-hcdc-high-v1'] : [`dwd-${model}-clcm-v1`, `dwd-${model}-clch-v1`]);
  }
  for (const model of ['rrfs', 'hrdps', 'av-wrf', 'wrf-va-1km', 'wrf-nz-alps-1p5km']) {
    expect(Object.keys(createWholeDomainDescriptors(getProduct(model)!).methods).some(id => id.includes('cloud-bands'))).toBe(false);
  }
  // The Meteogram places the bands by these tops: a model has them exactly where it publishes and defines the bands.
  expect(PRODUCTS.map(product => [product.modelId, cloudBandTops(product.modelId) !== null, product.layers.includes('cloud-cover-high'), !!weatherFieldDefinition(product.modelId, 'cloud-cover-mid')]))
    .toEqual(PRODUCTS.map(product => { const has = ['gfs', 'icon-eu', 'icon'].includes(product.modelId); return [product.modelId, has, has, has]; }));
  // Every model with `cloud-cover-low` publishes its low-band top in `lowCloudBandTop`; HRDPS publishes none.
  expect(PRODUCTS.map(product => [product.modelId, lowCloudBandTop(product.modelId) !== null, product.layers.includes('cloud-cover-low')]))
    .toEqual(PRODUCTS.map(product => [product.modelId, product.modelId !== 'hrdps', product.modelId !== 'hrdps']));
});

it('gives the storm level the most-unstable CAPE and lightning inputs each product lists', () => {
  const inputs = (model: string) => {
    const descriptors = createWholeDomainDescriptors(getProduct(model)!), method = descriptors.methods[descriptors.layers['storm-level']!.methodId]!;
    expect(methodDescriptorSchema.safeParse(method).success).toBe(true);
    return Object.fromEntries(Object.entries(method.inputs).map(([id, input]) => [id, input.timeSupport]));
  };
  expect(inputs('gfs')).toEqual({ precipitationMmPerHour: 'interval-mean', capeJkg: 'valid-time', capeMostUnstableJkg: 'valid-time' });
  expect(inputs('rrfs')).toEqual({ precipitationMmPerHour: 'interval-mean', capeJkg: 'valid-time', capeMostUnstableJkg: 'valid-time', lightningThreat: 'interval-maximum' });
  for (const model of ['icon', 'icon-eu', 'hrdps', 'av-wrf', 'wrf-va-1km', 'wrf-nz-alps-1p5km']) expect(Object.keys(inputs(model))).toEqual(['precipitationMmPerHour', 'capeJkg']);
});

it('admits a build published before the storm level against today\'s descriptors', () => {
  const rrfs = getProduct('rrfs')!, before = { ...rrfs, layers: rrfs.layers.filter(layer => layer !== 'storm-level') };
  const descriptors = createWholeDomainDescriptors(before);
  expect(Object.keys(descriptors.layers)).not.toContain('storm-level');
  expect(Object.keys(descriptors.methods).some(id => id.includes('storm-level'))).toBe(false);
});

it('publishes lift layers as samples-only with lift palette kept, and reproduces legacy raster delivery when requested', () => {
  const gfs = getProduct('gfs')!;
  const current = createWholeDomainDescriptors(gfs);
  expect(current.layers['usable-lift-msl']).toMatchObject({ delivery: 'samples-only', palette: 'lift' });
  expect(current.layers['usable-lift-agl']).toMatchObject({ delivery: 'samples-only', palette: 'lift' });
  expect(current.palettes.map(palette => palette.id)).toEqual(['lift']);
  expect(renderedLayers(gfs.layers)).toEqual([]);
  expect(renderedLayers(gfs.layers, current.layers)).toEqual([]);

  const legacy = createWholeDomainDescriptors(gfs, { legacyLiftDelivery: true });
  expect(legacy.layers['usable-lift-msl']?.delivery).toBeUndefined();
  expect(legacy.layers['usable-lift-agl']?.delivery).toBeUndefined();
  expect(legacy.palettes.map(palette => palette.id)).toEqual(['lift']);
  expect(renderedLayers(gfs.layers, legacy.layers)).toEqual(['usable-lift-msl', 'usable-lift-agl']);
});
