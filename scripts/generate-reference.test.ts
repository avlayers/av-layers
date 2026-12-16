import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { getProduct, MODEL_IDS } from '@av/contracts/models';
import { createProductDescriptors, createWholeDomainDescriptors, planWholeDomainGrid } from '@av/contracts';
import { referenceArtifacts } from './generate-reference.js';

const repoFile = (path: string) => readFile(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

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

it('keeps architecture and roadmap aligned with numeric lift map-data and the #478 read window', async () => {
  const [architecture, roadmap] = await Promise.all([repoFile('docs/architecture.md'), repoFile('docs/roadmap.md')]);
  expect(architecture).toContain('operations.md#lift-map-delivery');
  expect(architecture).toContain('avlayers/av-layers/issues/478');
  expect(architecture).not.toContain('coarse-raster-lift-pyramid');
  expect(architecture).not.toContain('RASTER_FALLBACK_ZOOM_DROP');
  expect(roadmap).toContain('avlayers/av-layers/issues/478');
  for (const label of ['P0%3Alaunch-blocker', 'P1%3Apre-launch', 'P2%3Apost-launch', 'P3%3Alater']) {
    expect(roadmap).toContain(`label%3A${label}`);
  }
});
