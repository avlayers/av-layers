import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { PRODUCTS } from '@av/contracts/models';
import { monitoringEnvironment, selectWorkflowModels, writeWorkflowModelsOutput } from './workflow-models.js';

it('selects registered models with their fixed configured caps', () => {
  const all = PRODUCTS.map(product => ({ model: product.modelId, parallelism: product.execution.parallelism }));
  const enrolled = (environment: 'staging' | 'production') => all.filter(model => PRODUCTS.find(product => product.modelId === model.model)!.monitoring.environments.includes(environment));
  expect(selectWorkflowModels().map(model => model.model)).toEqual(['gfs', 'icon-eu', 'icon', 'rrfs', 'hrdps']);
  expect(selectWorkflowModels()).toEqual(all.filter(model => PRODUCTS.find(product => product.modelId === model.model)!.upstream.protocol !== 'wrf-zarr-v3'));
  expect(selectWorkflowModels({ kind: 'health' })).toEqual(enrolled('production'));
  expect(selectWorkflowModels({ kind: 'health', environment: 'staging' })).toEqual(enrolled('staging'));
  expect(enrolled('production').map(model => model.model)).toEqual(['gfs', 'icon-eu', 'icon', 'rrfs', 'av-wrf']);
  expect(selectWorkflowModels({ kind: 'health', selection: 'wrf-va-1km' })).toEqual([all.find(model => model.model === 'wrf-va-1km')]);
  for (const model of all) expect(selectWorkflowModels({ selection: model.model })).toEqual([model]);
  for (const value of ['', 'unknown', 'constructor', 'toString', all.map(model => model.model).join(',')]) {
    expect(() => selectWorkflowModels({ selection: value })).toThrow('Unknown forecast model');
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

it.each([false, true])('writes the runner output (forecast=%s)', forecast => {
  const root = mkdtempSync(join(tmpdir(), 'av-workflow-models-')), output = join(root, 'github-output');
  try {
    const argv = ['node', 'workflow-models.ts', ...(forecast ? ['--forecast'] : [])];
    const env = { ...process.env, MODEL_SELECTION: 'all', TARGET_ENV: 'production', GITHUB_OUTPUT: output };
    if (!forecast) {
      execFileSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./workflow-models.ts', import.meta.url))], { env });
    } else {
      writeWorkflowModelsOutput(argv, env);
    }
    const models = selectWorkflowModels({ kind: forecast ? 'forecast' : 'health' });
    expect(readFileSync(output, 'utf8')).toBe(forecast
      ? `matrix=${JSON.stringify({ include: models })}\n`
      : `models=${JSON.stringify(models.map(model => model.model))}\n`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
