import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createWholeDomainDescriptors, type LegacyConvergence } from './descriptors.js';
import { CONVERGENCE_LAYER_IDS } from './layers.js';
import { PRODUCTS } from './products.js';

// The convergence layers and method of every earlier generation, as the code that published them described them.
const published: Record<string, unknown> = JSON.parse(readFileSync(new URL('./fixtures/convergence-legacy-descriptors.json', import.meta.url), 'utf8'));

it.each(['gfs', 'icon-eu'].flatMap(modelId => (['v2', 'v1', 'pre-upfit'] as const).map(generation => [modelId, generation] as const)))(
  'regenerates the %s convergence descriptors that %s builds published', (modelId, generation: LegacyConvergence) => {
    const descriptors = createWholeDomainDescriptors(PRODUCTS.find(product => product.modelId === modelId)!, { legacyConvergence: generation });
    const methodId = descriptors.layers['bl-convergence']!.methodId;
    expect({ layers: Object.fromEntries(CONVERGENCE_LAYER_IDS.map(id => [id, descriptors.layers[id]])), method: descriptors.methods[methodId] })
      .toEqual(published[`${modelId}/${generation}`]);
  });

it('describes today\'s method apart from every earlier generation', () => {
  const descriptors = createWholeDomainDescriptors(PRODUCTS.find(product => product.modelId === 'gfs')!);
  const method = descriptors.methods[descriptors.layers['bl-convergence']!.methodId]!;
  expect(method.id).toBe('native-convergence-v3');
  expect(method.parameters).toMatchObject({ minimumFilterSigmaM: 1500, windConvergenceFilterSigmaM: 6000, aloftReachCells: 1 });
  expect(method.requiredInputs.length).toBeLessThanOrEqual(16);
});
