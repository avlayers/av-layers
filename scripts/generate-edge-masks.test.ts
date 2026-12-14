import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { maskBits } from '../packages/client/src/client-edge.ts';
import { NEST_EDGE_MASKS } from '../packages/client/src/edge-masks.ts';
import { encodeMask, staleEdgeMasks } from './generate-edge-masks.ts';

const file = async (path: string) => new Uint8Array(await readFile(new URL(`../packages/contracts/${path}`, import.meta.url)));

it('keeps the committed edge masks and their keys current', async () => {
  // Regenerates every bitmap and key (nest and check coverage ids and grid hashes) from models.json and the coverage files.
  expect(await staleEdgeMasks()).toEqual([]);
});

it('inlines each nest\'s active cells and check-edge bitmap losslessly', async () => {
  expect(NEST_EDGE_MASKS.map(mask => mask.coverageId)).toEqual(['av-wrf-pilot-land-v1', 'wrf-va-1km-land', 'wrf-nz-alps-1p5km-land']);
  for (const mask of NEST_EDGE_MASKS) {
    const product = ['av-wrf', 'wrf-va-1km', 'wrf-nz-alps-1p5km'].map(id => getProduct(id)!).find(item => item.coverageId === mask.coverageId)!;
    const cells = product.grid.width * product.grid.height;
    expect(maskBits(mask.active, cells)).toEqual(await file(`${product.coverageDir}/output.bin`));
    expect(maskBits(mask.checkEdge, cells)).toEqual(await file(`${product.coverageDir}/check-edge.bin`));
    const key = JSON.parse(new TextDecoder().decode(await file(`${product.coverageDir}/check-edge.json`))) as Record<string, string>;
    expect(key).toMatchObject({ model: product.modelId, coverageId: mask.coverageId, gridHash: mask.gridHash, checkModel: product.checkModel,
      checkCoverageId: mask.checkCoverageId, checkGridHash: mask.checkGridHash });
  }
  const bits = Uint8Array.from([0, 255, 1, 128, 0]);
  expect(maskBits(encodeMask(bits), 40)).toEqual(bits);
});
