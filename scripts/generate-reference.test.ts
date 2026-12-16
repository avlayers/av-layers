import { expect, it } from 'vitest';
import { getProduct, MODEL_IDS } from '@av/contracts/models';
import { createProductDescriptors, createWholeDomainDescriptors } from '@av/contracts';
import { referenceArtifacts } from './generate-reference.js';

it('documents each model\'s whole-domain methods from their owners', async () => {
  const reference = (await referenceArtifacts())['docs/reference.md']!;
  for (const model of MODEL_IDS) {
    const product = getProduct(model)!;
    const section = reference.split(`### ${product.label} (${product.id})`)[1]!.split('\n### ')[0]!;
    const methods = createWholeDomainDescriptors(product).methods;
    for (const method of Object.values(methods)) expect(section).toContain(`\`${method.id}\``);
    for (const method of Object.values(createProductDescriptors(product).methods)) {
      if (!(method.id in methods)) expect(section).not.toContain(`\`${method.id}\``);
    }
  }
});
