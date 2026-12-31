import { MINUTE_MS } from '@av/contracts/time';
import { validateLocalBuild } from './local-build.js';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { DEFAULT_MODEL, getProduct, MODEL_IDS } from '@av/contracts/models';
import { CLI_COMMANDS, CLI_OPTIONS, cliUsage } from './commands.js';
import { sourceModelId } from './source.js';

/** Bad arguments: the entry point prints the message alone and exits 2. */
class UsageError extends Error {}

const USAGE = ['Usage: pnpm exec node --import tsx apps/batch/src/cli.ts COMMAND [options]', ...cliUsage().map(([command, options]) => `  ${command} ${options.join(' ')}`)].join('\n');

function parse(args: string[]) {
  try { return parseArgs({ args, strict: true, options: CLI_OPTIONS }); }
  catch (error) { throw (error as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS') ? new UsageError((error as Error).message) : error; }
}

export async function runBatch(args = process.argv.slice(2)): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); return; }
  const command = args[0];
  const { values } = parse(args.slice(1));
  const allowed: readonly string[] | undefined = command && Object.hasOwn(CLI_COMMANDS, command) ? CLI_COMMANDS[command] : undefined;
  if (!allowed) throw new UsageError(`${command ? `Unknown command ${JSON.stringify(command)}` : 'Missing command'}; commands: ${Object.keys(CLI_COMMANDS).join(', ')}`);
  const extra = Object.keys(values).filter(key => !allowed.includes(key));
  if (extra.length) throw new UsageError(`${command} does not take ${extra.map(key => `--${key}`).join(', ')}`);
  for (const option of ['terrain-catalog-ref', 'terrain-store-dir', 'source-store-dir'] as const) {
    if (values[option] !== undefined && !values[option].trim()) throw new UsageError(`--${option} must be nonempty`);
  }
  const selectedProduct = () => {
    const model = values.model ?? DEFAULT_MODEL, product = getProduct(model);
    if (!product) throw new UsageError(`Unknown model ${JSON.stringify(model)}; models: ${MODEL_IDS.join(', ')}`);
    if (values['source-store-dir'] && product.upstream.protocol !== 'wrf-zarr-v3') throw new UsageError('--source-store-dir requires a WRF Zarr model');
    return product;
  };
  if (command === 'build') {
    if (values['terrain-store-dir'] && !values['terrain-catalog-ref']) throw new UsageError('--terrain-store-dir requires --terrain-catalog-ref');
    const { buildProduct } = await import('./build.js');
    const product = selectedProduct();
    const catalog = values['terrain-catalog-ref'];
    if (!catalog) throw new UsageError('--terrain-catalog-ref is required for configured forecasts');
    const [{ readLocalFile }, { parseJson, terrainAssetSchema }] = await Promise.all([import('./local-file.js'), import('./terrain/contract.js')]);
    const catalogRef = parseJson(await readLocalFile(catalog, 16 * 1024), terrainAssetSchema, 16 * 1024);
    const directory = values['terrain-store-dir'];
    const numericWind = process.env.AV_NUMERIC_WIND === 'true', { getForecastProvider } = await import('./providers.js');
    // The provider `buildProduct` uses: its `resolveRun` marks a private source.
    const privateSource = !!getForecastProvider(product.modelId, { numericWind }).resolveRun;
    const localSource = values['source-store-dir'];
    const remote = !directory || (privateSource && !localSource) ? (await import('./storage.js')).r2Storage() : undefined;
    const sourceStore = localSource ? (await import('./local-source.js')).localForecastSource(localSource, sourceModelId(product)) : privateSource ? remote : undefined;
    const storage = directory ? (await import('./terrain/local-store.js')).localTerrainStorage(directory) : remote!;
    console.log(await buildProduct(product.modelId, { out: values.out ?? 'output', cycle: values.cycle,
      cacheDir: values['cache-dir'], numericWind, ...(privateSource ? { sourceStore } : {}), wholeDomain: { catalogRef, storage } }));
  } else if (command === 'capacity') {
    const product = selectedProduct();
    const [{ loadCoverage }, { estimateRetention }, { getForecastProvider }] = await Promise.all([import('./coverage.js'), import('./capacity.js'), import('./providers.js')]);
    const positive = (option: 'cadence-hours' | 'retention-days') => {
      const value = values[option], number = Number(value);
      if (value !== undefined && !(Number.isFinite(number) && number > 0)) throw new UsageError(`--${option} must be a positive number`);
      return value === undefined ? undefined : number;
    };
    const retentionScenario = { cadenceHours: positive('cadence-hours'), retentionDays: positive('retention-days') };
    const mask = await loadCoverage(product);
    const { wholeDomainPlan, loadBundledFineCoverage, acquisitionSupport, nativeSparseMask } = await import('./whole-domain/coverage.js');
    const plan = wholeDomainPlan(product);
    if (!plan) throw new Error('Model requires a configured whole-domain grid');
    const { violations: retentionViolations, ...retention } = estimateRetention(product.expectedRunsPerDay, retentionScenario);
    const numericWind = (process.env.AV_NUMERIC_WIND ?? 'true') === 'true'; // Hosted builds publish numeric wind.
    const provider = getForecastProvider(product.modelId, { numericWind }), fine = await loadBundledFineCoverage(product, plan);
    const { active } = acquisitionSupport(plan, fine.mask.coverage, mask);
    const { packedTerrainColumnBudget } = await import('@av/forecast/refinement');
    const { admitWholeDomain, MAX_PACKED_COLUMN_BYTES, forecastShardGroups, wholeDomainCapacityInput } = await import('./whole-domain/capacity.js');
    const columns = packedTerrainColumnBudget(plan, fine.mask.coverage, active, provider.maxLevels, { maxBytes: MAX_PACKED_COLUMN_BYTES, clearanceFallback: 'unsupported', expectedGridHash: fine.descriptor.gridHash });
    const groups = forecastShardGroups(product, product.frameHours);
    const capacity = admitWholeDomain(wholeDomainCapacityInput(product, provider,
      { plan, native: { mask: nativeSparseMask(mask) }, nativeMask: mask, fine, acquisitionActive: active, columns }, groups, numericWind));
    const wind = numericWind && capacity.mapFrames
      ? (await import('./wind-data.js')).estimateWindData(provider.maxLevels + 1, plan, capacity, { activeIndices: active, fineCoverage: fine.mask.coverage })
      : undefined;
    const report = { mode: 'whole-domain', model: product.modelId, k: plan.k, fineGrid: plan.fine, capacity,
      ...(wind ? { wind } : {}),
      retention: { ...retention, retainedNumericBytes: retention.retainedPerModel * (capacity.numericBytes + (wind?.encodedBytes ?? 0)) },
      violations: [...capacity.violations, ...retentionViolations] };
    console.log(JSON.stringify(report, null, 2));
    if (report.violations.length) process.exitCode = 1;
  } else if (command === 'input-proof') {
    const product = selectedProduct();
    const { getForecastProvider } = await import('./providers.js');
    const provider = getForecastProvider(product.modelId, { numericWind: process.env.AV_NUMERIC_WIND === 'true' });
    const localSource = values['source-store-dir'];
    const store = localSource ? (await import('./local-source.js')).localForecastSource(localSource, sourceModelId(product))
      : provider.resolveRun ? (await import('./storage.js')).r2Storage() : undefined;
    const hours = values.hour?.map(value => {
      const hour = Number(value);
      if (!/^\d+$/.test(value) || !product.frameHours.includes(hour)) throw new UsageError(`--hour must be a configured frame hour of ${product.modelId}`);
      return hour;
    });
    const { proveForecastInputs } = await import('./input-proof.js');
    const proofs = await proveForecastInputs(product, provider, { cycle: values.cycle, cacheDir: values['cache-dir'], ...(store ? { store } : {}), ...(hours ? { hours } : {}) });
    console.log(JSON.stringify(hours ? proofs : proofs[0], null, 2));
  } else if (command === 'sweep-series') {
    const model = values.model;
    if (!model || !/^[a-z0-9-]+$/.test(model)) throw new UsageError('--model must be a lowercase model slug');
    let graceMs: number | undefined;
    if (values['grace-minutes'] !== undefined) {
      const raw = values['grace-minutes'].trim(), minutes = Number(raw);
      if (!raw || !Number.isFinite(minutes) || minutes < 0) throw new UsageError('--grace-minutes must be a non-negative number');
      graceMs = minutes * MINUTE_MS;
    }
    const [{ r2Storage }, { sweepWindSeries }] = await Promise.all([import('./storage.js'), import('./wind-series.js')]);
    const outcome = await sweepWindSeries(r2Storage(), model, { dryRun: Boolean(values['dry-run']), ...(graceMs !== undefined ? { graceMs } : {}) });
    console.log(JSON.stringify(outcome, null, 2));
  } else if (command === 'validate') {
    if (!values.manifest) throw new UsageError('--manifest is required');
    const remote = values['receipts-only'] ? { store: (await import('./storage.js')).r2Storage() } : undefined;
    await validateLocalBuild(values.manifest, undefined, remote);
    console.log('Validated');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runBatch().catch(error => {
    if (error instanceof UsageError) { console.error(`${error.message} (--help for usage)`); process.exitCode = 2; }
    else { console.error(error); process.exitCode = 1; }
  });
}
