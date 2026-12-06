import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { environmentSchema, PRODUCTS, type Environment } from '@av/contracts/models';

interface WorkflowModel {
  modelId: string;
  upstream: Readonly<Record<string, unknown>>;
  execution: { parallelism: number };
  monitoring?: { environments: readonly Environment[] };
}

interface ModelSelection {
  selection?: string;
  products?: readonly WorkflowModel[];
  kind?: 'forecast' | 'health';
  environment?: Environment;
}

export function monitoringEnvironment(value = process.env.TARGET_ENV): Environment {
  if (value === undefined || value === '') return 'production';
  const parsed = environmentSchema.safeParse(value);
  if (!parsed.success) throw new Error('TARGET_ENV must be staging or production');
  return parsed.data;
}

/** Select forecast jobs or health checks without loading source adapters. */
export function selectWorkflowModels({ selection = 'all', products = PRODUCTS, kind = 'forecast', environment = 'production' }: ModelSelection = {}) {
  let selected = products.filter(product => selection === 'all' || product.modelId === selection);
  if (!selected.length) throw new Error(`Unknown forecast model: ${selection}`);
  if (kind === 'forecast' && selection === 'all') {
    // av-wrf products arrive by external cycle event; all means every model that reads its own upstream.
    selected = selected.filter(product => product.upstream.protocol !== 'wrf-zarr-v3');
    if (!selected.length) throw new Error('No upstream forecast models');
  } else if (kind === 'health' && selection === 'all') {
    selected = selected.filter(product => product.monitoring?.environments.includes(environment));
  }
  return selected.map(product => ({ model: product.modelId, parallelism: product.execution.parallelism }));
}

/** Write the forecast matrix for `MODEL_SELECTION` to `GITHUB_OUTPUT`. */
export function writeWorkflowModelsOutput(env: NodeJS.ProcessEnv = process.env): void {
  const models = selectWorkflowModels({ selection: env.MODEL_SELECTION ?? 'all' });
  const output = `matrix=${JSON.stringify({ include: models })}\n`;
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, output);
  console.log(`Selected forecast models: ${models.map(model => model.model).join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeWorkflowModelsOutput();
}
