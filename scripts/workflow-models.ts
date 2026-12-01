import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PRODUCTS } from '@av/contracts/models';

interface WorkflowModel {
  modelId: string;
  upstream: Readonly<Record<string, unknown>>;
  execution: { parallelism: number; schedule: readonly string[] };
  monitoring?: { environments: readonly ('staging' | 'production')[] };
}

interface ModelSelection {
  selection?: string;
  schedule?: string;
  products?: readonly WorkflowModel[];
  kind?: 'forecast' | 'health';
  environment?: 'staging' | 'production';
}

export function monitoringEnvironment(value = process.env.TARGET_ENV): 'staging' | 'production' {
  if (value === undefined || value === '') return 'production';
  if (value === 'staging' || value === 'production') return value;
  throw new Error('TARGET_ENV must be staging or production');
}

/** Select forecast jobs or health checks without loading source adapters. */
export function selectWorkflowModels({ selection = 'all', schedule, products = PRODUCTS, kind = 'forecast', environment = 'production' }: ModelSelection = {}) {
  let selected = products.filter(product => selection === 'all' || product.modelId === selection);
  if (!selected.length) throw new Error(`Unknown forecast model: ${selection}`);
  if (kind === 'forecast' && schedule) {
    selected = selected.filter(product => product.execution.schedule.includes(schedule));
    if (!selected.length) throw new Error(`Unknown forecast schedule: ${schedule}`);
  } else if (kind === 'forecast' && selection === 'all') {
    // av-wrf products arrive by external cycle event; all means every model that reads its own upstream.
    selected = selected.filter(product => product.upstream.protocol !== 'wrf-zarr-v3');
    if (!selected.length) throw new Error('No upstream forecast models');
  } else if (kind === 'health' && selection === 'all') {
    selected = selected.filter(product => product.monitoring?.environments.includes(environment));
  }
  return selected.map(product => ({ model: product.modelId, parallelism: product.execution.parallelism }));
}

export function writeWorkflowModelsOutput(argv = process.argv, env: NodeJS.ProcessEnv = process.env): void {
  const forecast = argv.includes('--forecast');
  const selection = env.MODEL_SELECTION ?? 'all';
  const schedule = forecast ? env.MODEL_SCHEDULE : undefined;
  const models = selectWorkflowModels({ selection, schedule, kind: forecast ? 'forecast' : 'health', ...(forecast ? {} : { environment: monitoringEnvironment(env.TARGET_ENV) }) });
  const value = forecast ? { include: models } : models.map(model => model.model);
  const output = `${forecast ? 'matrix' : 'models'}=${JSON.stringify(value)}\n${forecast ? `model-parallelism=${schedule ? models.length : 1}\n` : ''}`;
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, output);
  console.log(`Selected forecast models: ${models.map(model => model.model).join(', ')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeWorkflowModelsOutput();
}
