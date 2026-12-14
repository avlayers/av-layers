import { expect, it } from 'vitest';
import { getProduct, MODEL_IDS } from '@av/contracts/models';
import { createProductDescriptors, createWholeDomainDescriptors, planWholeDomainGrid } from '@av/contracts';
import { referenceArtifacts } from './generate-reference.js';

it('documents configured terrain methods and fine grids from their owners', async () => {
  const reference = (await referenceArtifacts())['docs/reference.md']!;
  for (const model of MODEL_IDS) {
    const product = getProduct(model)!;
    const factor = product.terrainSubdivisionFactor;
    if (factor === undefined) throw new Error('Expected a configured terrain product');
    const section = reference.split(`### ${product.label} (${product.id})`)[1]!.split('\n### ')[0]!;
    const fine = planWholeDomainGrid(product.grid, factor).fine;
    expect(section).toContain(`Terrain subdivision factor: \`${factor}\`; fine grid: ${fine.width} columns × ${fine.height} rows.`);
    const methods = createWholeDomainDescriptors(product).methods;
    for (const method of Object.values(methods)) expect(section).toContain(`\`${method.id}\``);
    for (const method of Object.values(createProductDescriptors(product).methods)) {
      if (!(method.id in methods)) expect(section).not.toContain(`\`${method.id}\``);
    }
  }
});

it('carries each nest\'s check model to the model options and the reference', async () => {
  const artifacts = await referenceArtifacts();
  const options = artifacts['packages/contracts/src/model-options.ts']!;
  for (const [model, check] of [['av-wrf', 'icon-eu'], ['wrf-va-1km', 'rrfs'], ['wrf-nz-alps-1p5km', 'icon']] as const) {
    expect(options).toMatch(new RegExp(`"modelId": "${model}",[^}]*"checkModel": "${check}"`));
    const product = getProduct(model)!;
    expect(artifacts['docs/reference.md']!.split(`### ${product.label} (${product.id})`)[1]!.split('\n### ')[0]).toContain(`- Check model: \`${check}\`.`);
  }
  expect(options.match(/"checkModel"/g)).toHaveLength(3);
});
