import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { PRODUCTS } from '@av/contracts/models';
import { monitoringEnvironment, selectWorkflowModels } from './workflow-models.js';

it('selects registered models with their fixed configured caps', () => {
  const all = PRODUCTS.map(product => ({ model: product.modelId, parallelism: product.execution.parallelism }));
  const enrolled = (environment: 'staging' | 'production') => all.filter(model => PRODUCTS.find(product => product.modelId === model.model)!.monitoring.environments.includes(environment));
  expect(selectWorkflowModels().map(model => model.model)).toEqual(['gfs', 'icon-eu', 'icon', 'rrfs', 'hrdps']);
  expect(selectWorkflowModels()).toEqual(all.filter(model => PRODUCTS.find(product => product.modelId === model.model)!.upstream.protocol !== 'wrf-zarr-v3'));
  expect(selectWorkflowModels({ kind: 'health' })).toEqual(enrolled('production'));
  expect(selectWorkflowModels({ kind: 'health', environment: 'staging' })).toEqual(enrolled('staging'));
  expect(enrolled('production').map(model => model.model)).toEqual(['gfs', 'icon-eu', 'icon', 'rrfs', 'av-wrf', 'wrf-va-1km', 'wrf-nz-alps-1p5km', 'hrdps']);
  expect(enrolled('staging').map(model => model.model)).toEqual(['gfs', 'icon-eu', 'rrfs', 'hrdps']);
  expect(selectWorkflowModels({ kind: 'health', selection: 'wrf-va-1km' })).toEqual([all.find(model => model.model === 'wrf-va-1km')]);
  for (const model of all) expect(selectWorkflowModels({ selection: model.model })).toEqual([model]);
  for (const value of ['', 'unknown', 'constructor', 'toString', all.map(model => model.model).join(',')]) {
    expect(() => selectWorkflowModels({ selection: value })).toThrow('Unknown forecast model');
  }
});

it('only enrolls health monitoring where a forecast source is provisioned for the environment', () => {
  const selfProvisioned = new Set(selectWorkflowModels().map(model => model.model));
  for (const environment of ['staging', 'production'] as const) {
    for (const { model } of selectWorkflowModels({ kind: 'health', environment })) {
      const product = PRODUCTS.find(item => item.modelId === model)!;
      expect(typeof product.upstream.protocol === 'string' && product.upstream.protocol.length > 0).toBe(true);
      if (environment === 'staging') {
        // av-wrf only publishes wrf-zarr-v3 feeds to production; staging health may only monitor self-provisioned upstream models.
        expect(product.upstream.protocol).not.toBe('wrf-zarr-v3');
        expect(selfProvisioned.has(model)).toBe(true);
      }
    }
  }
  const wrfModels = PRODUCTS.filter(product => product.upstream.protocol === 'wrf-zarr-v3').map(product => product.modelId);
  expect(wrfModels).toEqual(['av-wrf', 'wrf-va-1km', 'wrf-nz-alps-1p5km']);
  const productionHealth = selectWorkflowModels({ kind: 'health', environment: 'production' }).map(model => model.model);
  const stagingHealth = selectWorkflowModels({ kind: 'health', environment: 'staging' }).map(model => model.model);
  for (const model of wrfModels) {
    expect(productionHealth).toContain(model);
    expect(stagingHealth).not.toContain(model);
    expect(selfProvisioned.has(model)).toBe(false);
  }
});

it('keeps health and explicit selection complete', () => {
  const monitoring = { environments: ['staging', 'production'] as const };
  const grib = { protocol: 'indexed-grib2' }, wrf = { protocol: 'wrf-zarr-v3' };
  const models = [
    { modelId: 'first', upstream: grib, execution: { parallelism: 3 }, monitoring },
    { modelId: 'manual', upstream: grib, execution: { parallelism: 1 }, monitoring },
    { modelId: 'event', upstream: wrf, execution: { parallelism: 1 }, monitoring }
  ];
  const all = selectWorkflowModels({ products: models });
  expect(selectWorkflowModels({ selection: 'first', products: models })).toEqual([all[0]]);
  expect(all.map(model => model.model)).toEqual(['first', 'manual']);
  expect(selectWorkflowModels({ selection: 'event', products: models })).toEqual([{ model: 'event', parallelism: 1 }]);
  expect(selectWorkflowModels({ products: models, kind: 'health' }).map(model => model.model)).toEqual(['first', 'manual', 'event']);
  expect(() => selectWorkflowModels({ products: [models[2]!] })).toThrow('No upstream forecast models');
});

it('enrolls health by environment and still runs an explicit unenrolled check', () => {
  const model = { modelId: 'wrf-va-1km', upstream: { protocol: 'wrf-zarr-v3' }, execution: { parallelism: 12 }, monitoring: { environments: [] as ('staging' | 'production')[] } };
  const staged = { ...model, monitoring: { environments: ['staging'] as ('staging' | 'production')[] } };
  expect(selectWorkflowModels({ products: [model], kind: 'health' })).toEqual([]);
  expect(selectWorkflowModels({ products: [model], kind: 'health', environment: 'staging' })).toEqual([]);
  expect(selectWorkflowModels({ products: [staged], kind: 'health', environment: 'staging' })).toEqual([{ model: 'wrf-va-1km', parallelism: 12 }]);
  expect(selectWorkflowModels({ products: [staged], kind: 'health' })).toEqual([]);
  expect(selectWorkflowModels({ products: [model], kind: 'health', selection: 'wrf-va-1km' })).toEqual([{ model: 'wrf-va-1km', parallelism: 12 }]);
  expect(() => selectWorkflowModels({ products: [model] })).toThrow('No upstream forecast models');
  expect(() => selectWorkflowModels({ products: [model], selection: 'missing' })).toThrow('Unknown forecast model');
  expect(() => monitoringEnvironment('preview')).toThrow('TARGET_ENV');
  expect(monitoringEnvironment()).toBe('production');
  expect(monitoringEnvironment('staging')).toBe('staging');
});

it('writes the forecast matrix for the runner', () => {
  const root = mkdtempSync(join(tmpdir(), 'av-workflow-models-')), output = join(root, 'github-output');
  try {
    execFileSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./workflow-models.ts', import.meta.url))],
      { env: { ...process.env, MODEL_SELECTION: 'all', GITHUB_OUTPUT: output } });
    expect(readFileSync(output, 'utf8')).toBe(`matrix=${JSON.stringify({ include: selectWorkflowModels() })}\n`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
