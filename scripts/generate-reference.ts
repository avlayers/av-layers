import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as contracts from '@av/contracts';
import { DEFAULT_MODEL, FORECAST_PARALLELISM, getProduct, MODEL_IDS, PRODUCTS } from '@av/contracts/models';
import { BUILD_BUDGETS } from '../apps/batch/src/capacity.js';
import { cliUsage } from '../apps/batch/src/commands.js';
import { TERRAIN_COMMANDS } from '../apps/batch/src/terrain/cli.js';
import { TERRAIN_READ_LIMITS } from '../apps/batch/src/terrain/reader.js';
import { openApiDocument } from '../apps/api/src/openapi.js';
import { MAX_RASTER_SHARED_INPUT_BYTES, MAX_RASTER_WORKERS, RASTER_WORKER_NATIVE_RESERVE_MB, RASTER_WORKER_RESERVE_BYTES, RASTER_WORKER_RESOURCE_LIMITS } from '../apps/batch/src/raster-pool.js';

const repository = fileURLToPath(new URL('../', import.meta.url));
const regenerate = 'pnpm docs:generate';
const code = (value: unknown) => `\`${typeof value === 'string' ? value : JSON.stringify(value)}\``;
const entries = (value: object) => Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  return value && typeof value === 'object' ? Object.fromEntries(entries(value).map(([key, child]) => [key, stable(child)])) : value;
}

/** A nest's check model, which must cover the nest's bounds. */
function checkModel(product: (typeof PRODUCTS)[number]): string {
  const check = getProduct(product.checkModel!), [west, south, east, north] = product.bounds;
  if (!check || !(check.bounds[0] <= west && check.bounds[1] <= south && check.bounds[2] >= east && check.bounds[3] >= north)) {
    throw new Error(`Model ${product.modelId}'s check model ${product.checkModel} does not cover its bounds`);
  }
  return check.modelId;
}

/** Generated from the production registry. */
export async function referenceArtifacts(): Promise<Record<string, string>> {
  const api = stable(openApiDocument()) as ReturnType<typeof openApiDocument>;
  const lines = [
    '# Generated reference', '',
    'Generated from the source files linked below. After editing them, run:', '',
    '```sh', regenerate, '```', '',
    '`pnpm docs:check` verifies that generated files and Markdown links are up to date.', '',
    '## Batch CLI', '',
    'Invoke `pnpm exec node --import tsx apps/batch/src/cli.ts COMMAND` with the options below. See [development](development.md) for local usage and [operations](operations.md) for GitHub workflows.', '',
    'Source: [command definitions](../apps/batch/src/commands.ts), consumed by [CLI](../apps/batch/src/cli.ts).', ''
  ];
  for (const [command, options] of cliUsage()) lines.push(`- ${code(command)}: ${options.map(code).join(', ')}.`);
  lines.push('', '## Terrain CLI', '', 'Run `pnpm terrain COMMAND`. `--out` is required. See the [terrain guide](../apps/batch/src/terrain/README.md).', '', 'Source: [terrain commands](../apps/batch/src/terrain/cli.ts).', '');
  for (const [command, options] of Object.entries(TERRAIN_COMMANDS)) lines.push(`- ${code(command)}: ${options.map(option => code(`--${option} <string>`)).join(', ')}.`);
  lines.push('', 'Terrain reader limits ([source](../apps/batch/src/terrain/reader.ts)):', '');
  for (const [name, value] of entries(TERRAIN_READ_LIMITS)) lines.push(`- ${code(name)}: ${code(value)}.`);
  lines.push('', '## Configured models', '', 'Source: [model settings](../packages/contracts/config/models.json). See [deployments](status.md) for live applications and runs.', '',
    `Forecast trigger budget: ${FORECAST_PARALLELISM.jobs} shard jobs; default workers ${FORECAST_PARALLELISM.workers}.`, '');
  for (const model of [...MODEL_IDS].sort()) {
    const product = getProduct(model);
    if (!product) throw new Error(`Model ${model} has no product`);
    const factor = product.terrainSubdivisionFactor;
    const methods = Object.values((factor === undefined ? contracts.createProductDescriptors(product) : contracts.createWholeDomainDescriptors(product)).methods);
    const fine = factor === undefined ? undefined : contracts.planWholeDomainGrid(product.grid, factor).fine;
    lines.push(`### ${product.label} (${product.id})`, '',
      `- Public model ID: ${code(product.modelId)}; model family: ${code(product.source.modelFamily)}; source configuration: ${code(product.source.configurationId)}; domain: ${code(product.source.domainId)}.`,
      `- Attribution: ${product.attribution}.`,
      `- Grid: ${code(product.grid.kind)}; ${product.grid.width} columns × ${product.grid.height} rows; spherical Earth radius ${product.grid.earthRadiusM} m; periodic longitude: ${product.grid.wrapLongitude}.`,
      ...(fine ? [`- Terrain subdivision factor: ${code(factor)}; fine grid: ${fine.width} columns × ${fine.height} rows.`] : []),
      `- Bounds [west, south, east, north]: ${code(product.bounds)}.`,
      ...(product.checkModel === undefined ? [] : [`- Check model: ${code(checkModel(product))}.`]),
      `- Coverage: ${code(product.coverageId)}. ${product.coverageDescription}`,
      `- Native tile zoom: 0–${product.maxNativeZoom}; coarse raster lift fallback on numeric builds: 0–${contracts.rasterZoomFor(product.maxNativeZoom, true)}.`,
      `- Execution: ${product.execution.shards} target shards; at most ${product.execution.parallelism} simultaneous shard jobs; worker ceiling ${product.execution.workers}; ${product.expectedRunsPerDay} expected runs per day.`,
      `- Candidate forecast lead hours: ${code(product.frameHours)}; interval: ${product.intervalHours} hours; frame policy: ${code(product.capabilities.daylightFrames)}.`,
      ...(product.mapEndHour === undefined ? [] : [`- Map prefix ends at forecast hour ${product.mapEndHour}; native samples and profiles retain the full selected axis.`]),
      ...(product.tailFramesPerShard === undefined ? [] : [`- Frames after the map prefix (${product.frameHours.length - contracts.mapFrameCount(product)} of ${product.frameHours.length}) build ${product.tailFramesPerShard} per shard.`]),
      ...(product.intervalChange === undefined ? [] : [`- Source interval changes at hour ${product.intervalChange.fromHour} to ${product.intervalChange.hours} hours.`]),
      `- Vertical coordinate: ${code(product.capabilities.verticalCoordinate)}; maximum levels: ${product.capabilities.maxVerticalLevels}.`,
      `- Calculation methods: ${methods.map(method => code(method.id)).join(', ')}.`,
      `- Required calculation inputs: ${[...new Set(methods.flatMap(method => method.requiredInputs))].map(code).join(', ')}.`,
      `- Layers: ${product.layers.map(code).join(', ')}.`,
      ...product.layers.flatMap(layer => {
        const definition = contracts.weatherFieldDefinition(product.modelId, layer);
        return definition ? [`- ${code(layer)} definition: ${code(definition.id)}.`] : [];
      }),
      `- Publication timing: cycle age at most ${product.freshness.maxCycleAgeHours} hours; remaining horizon at least ${product.freshness.minHorizonHours} hours.`,
      `- Monitoring: environments ${product.monitoring.environments.length ? product.monitoring.environments.map(code).join(', ') : 'none'}; cycle age at most ${product.monitoring.maxCycleAgeHours} hours; remaining horizon at least ${product.monitoring.minHorizonHours} hours.`, '');
  }
  lines.push('## Scalar quantities and units', '', 'Source: [layer definitions](../packages/contracts/src/layers.ts). Each product selects the method matching its vertical coordinate. See [the data guide](data.md).', '');
  for (const [id, layer] of entries(contracts.LAYERS)) {
    lines.push(`### ${layer.label} (${id})`, '',
      `- Kind: ${code(layer.kind)}; quantity: ${code(layer.quantity)}; units: ${code(layer.units)}.`,
      `- Vertical reference: ${code(layer.verticalReference)}; time support: ${code(layer.timeSupport)}.`,
      `- Method: ${code(layer.methodId)}; delivery: ${code(layer.delivery ?? 'tiles-and-samples')}${layer.palette === undefined ? '' : `; palette: ${code(layer.palette)}`}.`,
      `- Supports no-lift status: ${layer.supportsNoLift}; public no-lift value: ${code(layer.noLiftSampleValue)}; supports lift flags: ${layer.supportsLiftFlags}.`,
      `- Zero on no-lift interpolation: ${layer.zeroOnNoLiftInterpolation}; hide nonpositive rendered values: ${layer.hideNonPositiveValues}.`, '');
  }
  lines.push('## Status and support encodings', '',
    `Public sample statuses: ${contracts.PUBLIC_SAMPLE_STATUSES.map(code).join(', ')}.`, '',
    'Packed status and support bitmasks from [layer definitions](../packages/contracts/src/layers.ts):', '');
  for (const [name, value] of entries(contracts).filter(([name]) => /^(STATUS_|SUPPORT_)/.test(name))) lines.push(`- ${code(name)}: ${code(value)}.`);
  lines.push('', '## Methods and normalized inputs', '',
    'Source: [method definitions](../packages/contracts/src/methods.ts). See [science](science.md) and [extensions](extensions.md).', '');
  for (const [id, method] of entries(contracts.METHODS)) {
    lines.push(`### ${id}`, '',
      `- Outputs: ${method.outputs.map(code).join(', ')}.`,
      `- Required inputs: ${method.requiredInputs.map(code).join(', ')}.`,
      `- Spatial support: ${code(method.spatialSupport)}.`, '', 'Parameters:', '');
    for (const [name, value] of entries(method.parameters)) lines.push(`- ${code(name)}: ${code(value)}.`);
    lines.push('', 'Caveats:', '');
    for (const caveat of method.caveats) lines.push(`- ${caveat}`);
    lines.push('');
  }
  lines.push('### Normalized input vocabulary', '');
  for (const [id, input] of entries(contracts.NORMALIZED_INPUTS)) {
    lines.push(`- ${code(id)}: ${code(input.quantity)}; units ${code(input.units)}; dimensions ${code(input.dimensions)}; vertical reference ${code(input.verticalReference)}; time support ${code(input.timeSupport)}; missingness ${code(input.missingness)}.`);
  }
  lines.push('', '## Resource limits', '',
    'Configured limits from [capacity.ts](../apps/batch/src/capacity.ts) and [serving budgets](serving-budgets.md).', '',
    'Complete-build limits:', '');
  for (const [name, value] of entries(BUILD_BUDGETS)) lines.push(`- ${code(name)}: ${code(value)}.`);
  lines.push('', 'Shared limits and storage constants:', '');
  for (const [name, value] of entries(contracts).filter(([name, value]) => typeof value === 'number' && /^(MAX_|DEFAULT_|CELL_BYTES$|SAMPLE_BLOCK_SIZE$|RETENTION_DAYS$)/.test(name))) lines.push(`- ${code(name)}: ${code(value)}.`);
  lines.push('', 'Raster worker limits ([source](../apps/batch/src/raster-pool.ts)):', '',
    `- ${code('MAX_RASTER_WORKERS')}: ${MAX_RASTER_WORKERS}.`,
    `- ${code('MAX_RASTER_SHARED_INPUT_BYTES')}: ${MAX_RASTER_SHARED_INPUT_BYTES}.`,
    `- ${code('RASTER_WORKER_RESOURCE_LIMITS')}: ${code(RASTER_WORKER_RESOURCE_LIMITS)} (V8 heap/stack ceiling per worker).`,
    `- ${code('RASTER_WORKER_NATIVE_RESERVE_MB')}: ${RASTER_WORKER_NATIVE_RESERVE_MB}.`,
    `- ${code('RASTER_WORKER_RESERVE_BYTES')}: ${RASTER_WORKER_RESERVE_BYTES}; memory reserved per worker derived from the V8 heap/stack ceiling plus native allowance.`, '',
    '## API reference', '',
    'The checked-in [OpenAPI document](reference/openapi.json) is generated from the [route table](../apps/api/src/routes.ts); the Worker serves it at `/openapi.json` and interactively at `/docs`.', '');
  for (const [path, operations] of entries(api.paths)) for (const method of Object.keys(operations).sort()) {
    if (['get', 'head', 'post', 'put', 'patch', 'delete', 'options'].includes(method)) lines.push(`- ${code(`${method.toUpperCase()} ${path}`)}.`);
  }
  // `lateAfterHours`: past this cycle age a run is late (the chip warns, Auto ranks it behind fresh ones), the threshold monitoring alerts on.
  // `checkModel`: the forcing model read beside a nest where its storm search reaches the edge (docs/science.md#grid-edge).
  const modelOptions = PRODUCTS.map(product => ({ modelId: product.modelId, label: product.label, nominalDxMeters: product.nominalDxMeters, bounds: product.bounds,
    lateAfterHours: product.monitoring.maxCycleAgeHours, ...(product.checkModel === undefined ? {} : { checkModel: checkModel(product) }) }));
  const lightningModels = PRODUCTS.filter(({ upstream }) => Object.hasOwn(Object(upstream.auxSurface), 'lightningThreat')).map(({ modelId }) => modelId);
  return {
    'docs/reference.md': `${lines.join('\n')}\n`,
    'docs/reference/openapi.json': `${JSON.stringify(api, null, 2)}\n`,
    'apps/api/src/openapi-document.json': `${JSON.stringify(api)}\n`,
    'packages/contracts/src/model-options.ts': `// Generated by ${regenerate}.\nexport const DEFAULT_MODEL = ${JSON.stringify(DEFAULT_MODEL)};\nexport const MODEL_OPTIONS = ${JSON.stringify(modelOptions, null, 2)} as const;\n` +
      `/** Models whose map-data storms can reach \`PRECIP_LIGHTNING\` (a \`lightningThreat\` source). */\nexport const LIGHTNING_MODELS: readonly string[] = ${JSON.stringify(lightningModels)};\n`
  };
}

async function checkDocumentation(): Promise<string[]> {
  const stale: string[] = [];
  for (const [path, expected] of Object.entries(await referenceArtifacts())) {
    const actual = await readFile(resolve(repository, path), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (actual !== expected) stale.push(`${path}: generated reference is stale; run ${regenerate}`);
  }
  const excluded = new Set(['node_modules', '.git', '.cache', '.wrangler', '.tools', '.agents', '.codex', 'dist', 'output']);
  async function markdown(directory: string): Promise<string[]> {
    const files = await readdir(directory, { withFileTypes: true });
    return (await Promise.all(files.filter(entry => !excluded.has(entry.name)).map(async entry => {
      const path = resolve(directory, entry.name);
      return entry.isDirectory() ? markdown(path) : entry.isFile() && entry.name.endsWith('.md') ? [path] : [];
    }))).flat();
  }
  for (const file of await markdown(repository)) {
    const content = (await readFile(file, 'utf8')).replace(/```[\s\S]*?```/g, '');
    for (const match of content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].replace(/^<([^>]+)>.*$/, '$1').split(/\s+["']/)[0];
      if (/^(?:[a-z]+:|\/|#)/i.test(target)) continue;
      const path = resolve(dirname(file), decodeURIComponent(target.split('#')[0]));
      try { if (!(await stat(path)).isFile()) throw new Error('not a file'); }
      catch { stale.push(`${relative(repository, file)}: missing ${target}`); }
    }
  }
  return stale;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { check: { type: 'boolean' } }, strict: true, allowPositionals: false });
  if (values.check) {
    const stale = await checkDocumentation();
    if (stale.length) throw new Error(stale.join('\n'));
    console.log('Generated references and repository Markdown file links verified');
  } else {
    for (const [path, contents] of Object.entries(await referenceArtifacts())) {
      await mkdir(dirname(resolve(repository, path)), { recursive: true });
      await writeFile(resolve(repository, path), contents);
      console.log(`Generated ${path}`);
    }
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main().catch(error => { console.error(error); process.exitCode = 1; });
