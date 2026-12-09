import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createWholeDomainDescriptors, type LegacyConvergence, type LegacyStar } from './descriptors.js';
import { CONVERGENCE_LAYER_IDS } from './layers.js';
import { PRODUCTS } from './products.js';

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
it.each(['gfs', 'icon', 'hrdps'].flatMap(modelId => (['v5', 'v3'] as const).map(generation => [modelId, generation] as const)))(
  'regenerates the %s star descriptors that %s builds published', (modelId, generation) => {
    const descriptors = createWholeDomainDescriptors(PRODUCTS.find(item => item.modelId === modelId)!, { legacyStar: generation });
    const methodId = descriptors.layers['star-rating']!.methodId;
    expect({ layers: { 'star-rating': descriptors.layers['star-rating'], 'star-rating-reason': descriptors.layers['star-rating-reason'] }, method: descriptors.methods[methodId] })
      .toEqual(publishedStar(generation)[modelId]);
    expect(createWholeDomainDescriptors(PRODUCTS.find(item => item.modelId === modelId)!).layers['star-rating']!.methodId)
      .toBe(`native-star-rating${modelId === 'icon' ? '-model-levels' : ''}-v6`);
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

it('lists bl-w last in every product, where a client from before the layer can drop it', () => {
  // `projectClientManifest` drops unknown layers only as a suffix of a manifest's and a surface's layers; elsewhere it rejects the build and the catalog.
  const carrying = PRODUCTS.filter(product => product.layers.includes('bl-w'));
  expect(carrying.map(product => [product.id, product.layers.at(-1)])).toEqual(carrying.map(product => [product.id, 'bl-w']));
  expect(carrying.length).toBeGreaterThan(0);
});
