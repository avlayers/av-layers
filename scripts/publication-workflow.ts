import { HOUR_MS } from '@av/contracts/time';
import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { getProduct, type ModelDefinition } from '@av/contracts/models';
import { MANIFEST_FORMAT_CAPABILITY, encodeBoundedJson, getProvenanceReference, readerDigest, manifestV5Schema, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, MAX_COVERAGE_BITSET_BYTES, MAX_COVERAGE_DESCRIPTOR_BYTES, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, MAX_SPARSE_COVERAGE_BYTES, decodeSparseCoverage, parseBoundedJson, sameGrid, sameJsonValue, sparseCoverageDescriptorSchema, validateArtifactRecordsV5, type ManifestV5 } from '@av/contracts';
import { buildIdentity } from '../apps/batch/src/identity.js';
import { localPath, readLocalFile, sha256 } from '../apps/batch/src/local-file.js';
import { checkPerformance, MAX_FORECAST_RECEIPT_ENTRIES } from '../apps/batch/src/capacity.js';
import { workflowAuthority, workflowContext, type PublicationAuthority } from '../apps/batch/src/authority.js';
import { failureReason } from '../apps/batch/src/failure.js';
import { assertUsefulHorizon, cleanup, publish, readPointer, SMOKE_VERIFY_RESERVE_MS, type CleanupSummary, type RecordedActivation } from '../apps/batch/src/publication.js';
import { buildObjects } from '../apps/batch/src/publication-objects.js';
import { getForecastProvider } from '../apps/batch/src/providers.js';
import type { BuildPlan } from '../apps/batch/src/parallel.js';
import { isTransientStorageError, r2Storage, type ObjectStorage } from '../apps/batch/src/storage.js';
import { parseJson, terrainAssetSchema } from '../apps/batch/src/terrain/contract.js';
import { type ValidatedBuild } from '../apps/batch/src/validate.js';
import { probeCandidate, recoverPublication, type Candidate } from './candidate-probe.js';
import { confirmActivation } from './activation-confirm.js';
import { apiHealth, ServingSlow, verifyPublishedForecast } from './smoke-api.js';
import { parseWorkflowEnv } from './workflow-env.js';
import { completeForecastControlShard, downloadForecastControlReceipts, forecastPlanSignal, systemClock, type WorkflowClock } from './forecast-control.js';
import pRetry from 'p-retry';
import * as z from 'zod';

const TERRAIN_ATTEMPTS = 3;
// The prepare job's 200 minutes (forecast-model.yml) cover setup, this step and admission. A retry starts only while a
// full attempt still ends by minute 185 of the step, so terrain that keeps failing ends the job with its failure receipt
// instead of being killed; admission after a long retry that succeeds gets what remains.
const TERRAIN_STEP_BUDGET_MS = 185 * 60_000;
const HEALTH_RETRY = { retries: 11, delayMs: 5000 };

export const SUPERSEDED = 'This revision was superseded on main; rerun the latest revision';
async function mainRevision(repository: string, signal?: AbortSignal): Promise<string> {
  const { stdout } = await promisify(execFile)('gh', ['api', `repos/${repository}/git/ref/heads/main`, '--jq', '.object.sha'], { timeout: 15_000, signal });
  return stdout.trim();
}

/** True while this workflow's revision is main's head. */
export async function isCurrentMain(signal?: AbortSignal): Promise<boolean> {
  const { repository, revision } = workflowContext();
  return await mainRevision(repository, signal) === revision;
}

/**
 * True when `served` is this workflow's revision or a later main commit; false when it is an earlier one. Any other
 * order (not on main, or unreadable) throws.
 */
export async function servesRevision(served: string, signal?: AbortSignal): Promise<boolean> {
  const { repository, revision } = workflowContext();
  if (!/^[a-f0-9]{40}$/.test(served)) throw new Error(`Served revision ${served} is not a commit SHA`);
  const { stdout } = await promisify(execFile)('gh', ['api', `repos/${repository}/compare/${revision}...${served}`, '--jq', '.status'], { timeout: 15_000, signal });
  const status = stdout.trim();
  if (status === 'identical' || status === 'ahead') return true;
  if (status === 'behind') return false;
  throw new Error(`Cannot order served ${served} against ${revision} (${status})`);
}

/** Check before resumes and maintenance, which run only from current main. New builds publish whenever the deployed API reads them. */
export async function assertCurrentMain(signal?: AbortSignal): Promise<void> {
  if (!await isCurrentMain(signal)) throw new Error(SUPERSEDED);
}

/** Download an authorized run's resumable records and return the code commit its build ran (`workflow.json` `source`). */
export async function downloadForecastArtifact(runId: string, root = 'output'): Promise<string> {
  const { repository } = workflowContext();
  if (!/^[1-9]\d{0,19}$/.test(runId)) throw new Error('Invalid source artifact run ID');
  const { stdout } = await promisify(execFile)('gh', ['api', `repos/${repository}/actions/runs/${runId}`], { timeout: 15_000, maxBuffer: 1024 * 1024 });
  const run: unknown = JSON.parse(stdout);
  const revision = forecastArtifactRevision(run, repository, runId);
  await promisify(execFile)('gh', ['run', 'download', runId, '--repo', repository, '--name', `forecast-${workflowAuthority().model}-${runId}`, '--dir', root], { timeout: 5 * 60_000, maxBuffer: 1024 * 1024 });
  const identity = record(parseBoundedJson(await readLocalFile(join(root, 'workflow.json'), 4096)), 'Source workflow identity');
  const authority = workflowAuthority();
  if (identity.runId !== runId || identity.attempt !== sourceRunSchema.parse(run).run_attempt || identity.model !== authority.model
      || identity.environment !== authority.environment || identity.revision !== revision) throw new Error('Resume artifact workflow identity differs from the authorized run attempt');
  const source = identity.source ?? revision;
  if (typeof source !== 'string' || !/^[a-f0-9]{40}$/.test(source)) throw new Error('Resume artifact source revision is not a commit SHA');
  return source;
}

type ForecastPhase = 'terrain' | 'plan' | 'shard' | 'finalize' | 'resume' | 'publish' | 'maintenance' | 'serving';
type PublicationState = 'not-attempted' | 'unconfirmed' | 'committed';
type ForecastEvent = {
  phase: ForecastPhase;
  buildId?: string;
  shard?: number;
  publication?: PublicationState;
} & (
  { event: 'forecast-failure'; cancelled: boolean; error: ReturnType<typeof failureReason> }
  | { event: 'forecast-stage'; outcome: 'complete' | 'skipped'; phasesMs?: Record<string, number>; acquisition?: Record<string, number> }
  | { event: 'forecast-published'; r2UploadWallMs?: number; casCommitWallMs?: number }
);

function logForecastEvent(authority: PublicationAuthority, started: number, detail: ForecastEvent, nowMs = Date.now()): void {
  const attempt = process.env.GITHUB_RUN_ATTEMPT;
  const entry = JSON.stringify({ model: authority.model, environment: authority.environment,
    runId: authority.runId, attempt: /^\d+$/.test(attempt ?? '') ? attempt : undefined, ...detail,
    elapsedMs: nowMs - started, peakRssBytes: process.resourceUsage().maxRSS * 1024 });
  if (detail.event === 'forecast-failure') console.error(entry);
  else console.log(entry);
}

/** Build and artifact-resume use the same writer, cancellation and durable outcome protocol. */
export async function publicationWorkflow<T>(operation: 'terrain' | 'plan' | 'finalize' | 'resume', work: (run: {
  root: string; signal: AbortSignal; store: ObjectStorage; model: string;
  identifyBuild(buildId: string): void;
  commit(manifest: ManifestV5, path: string, resumedFromRun?: string, validated?: ValidatedBuild, options?: { deadlineAt?: string; receiptsOnly?: boolean; committedOnly?: boolean; publishNumericWind?: boolean }): Promise<void>;
}) => Promise<T>, store?: ObjectStorage, clock: WorkflowClock = systemClock): Promise<T> {
  const { revision } = workflowContext();
  const authority = workflowAuthority(), root = 'output', controller = new AbortController(), storage = store ?? r2Storage();
  const workflowStarted = clock.now();
  const abort = (): void => controller.abort(new Error('Publication interrupted'));
  process.once('SIGINT', abort); process.once('SIGTERM', abort);
  let publicationPath: string | undefined, committed = false, publicationAttempted = false;
  let phase: ForecastPhase = operation, buildId: string | undefined;
  try {
    const result = await work({ root, signal: controller.signal, store: storage, model: authority.model, identifyBuild(id) { buildId = id; }, async commit(manifest, path, resumedFromRun, validated, options) {
      buildId = manifest.buildId;
      phase = 'publish';
      if (options?.deadlineAt && clock.now() >= Date.parse(options.deadlineAt)) throw new Error('Forecast publication deadline exceeded');
      const signal = options?.deadlineAt ? AbortSignal.any([controller.signal, clock.timeout(Math.max(1, Date.parse(options.deadlineAt) - clock.now()))]) : controller.signal;
      signal.throwIfAborted();
      const apiUrl = parseWorkflowEnv(['API_BASE_URL']).API_BASE_URL;
      const budget = checkPerformance(manifest);
      await writeFile(join(dirname(path), 'performance.json'), JSON.stringify(budget, null, 2));
      if (!budget.passed) throw new Error(`Performance budget failed: ${budget.failures.join('; ')}`);
      // Main may have moved since this build started; the build publishes when the deployed API reads its format and product.
      const product = getProduct(manifest.model);
      if (!product) throw new Error(`No forecast product for ${manifest.model}`);
      await assertCompatibleApiReader(apiUrl, product, 'commit', signal);
      const started = clock.now(), validationReused = validated !== undefined;
      publicationPath = join(dirname(path), 'publication.json');
      publicationAttempted = true;
      await writeFile(publicationPath, JSON.stringify({ version: 1, status: 'publishing', publication: 'unconfirmed', buildId: manifest.buildId, resumedFromRun, startedAt: new Date(started).toISOString() }, null, 2));
      const timings: { r2UploadWallMs?: number; casCommitWallMs?: number } = {};
      let recordedActivation: RecordedActivation | undefined;
      const context = { store: storage, authority, signal, apiBaseUrl: apiUrl.origin };
      let candidate: Candidate | undefined;
      await publish(storage, root, manifest, {
        authority, signal, allowSameCycle: parseWorkflowEnv(['ALLOW_SAME_CYCLE']).ALLOW_SAME_CYCLE, validated, ...options, timings,
        preflight: async (manifest, entry, digest) => {
          candidate = { manifest, entry, digest };
          await probeCandidate(context, candidate);
        },
        onActivation(recorded) { recordedActivation = recorded; }
      });
      committed = true;
      const committedAt = clock.now();
      await writeFile(publicationPath, JSON.stringify({ version: 1, status: 'committed', publication: 'committed', buildId: manifest.buildId, resumedFromRun, ...(recordedActivation ? { epoch: recordedActivation.epoch, seq: recordedActivation.activation.seq } : {}), elapsedMs: committedAt - started, publicationWallMs: committedAt - started, ...timings, rssBytes: process.memoryUsage().rss, peakRssBytes: process.resourceUsage().maxRSS * 1024, validationReused }, null, 2));
      logForecastEvent(authority, started, { event: 'forecast-published', phase, buildId, publication: 'committed', ...timings }, committedAt);
      // Record commit first; cancellation, serving or maintenance failure must never masquerade as failed publication.
      // Serving verification runs first so housekeeping can neither block nor delay the live check of the new build.
      let servingError: unknown, maintenanceError: unknown, servingVerified = false;
      const cancelled = (status: string) => ({ status, publication: 'committed', reason: 'cancelled-after-commit' });
      phase = 'serving';
      const servingPath = join(dirname(path), 'serving.json');
      const smokeStarted = clock.now();
      if (signal.aborted) {
        await writeFile(servingPath, JSON.stringify({ ...cancelled('not-attempted'), model: manifest.model, buildId: manifest.buildId }, null, 2));
      } else {
        try {
          if (recordedActivation) {
            const outcome = await confirmActivation({
              store: storage, environment: authority.environment, model: manifest.model, recorded: recordedActivation,
              apiBaseUrl: apiUrl.origin, signal, probe: () => verifyPublishedForecast({ baseUrl: apiUrl.origin, manifest, signal })
            });
            if (outcome.receiptError) console.warn(JSON.stringify({ event: 'activation-confirm-warning', model: manifest.model, buildId: manifest.buildId, error: outcome.receiptError }));
            if (outcome.status === 'failed' || outcome.status === 'slow') throw outcome.probeError ?? new Error(`Activation confirmation ${outcome.status}`);
            await writeFile(servingPath, JSON.stringify({ status: outcome.status, publication: 'committed', epoch: recordedActivation.epoch, seq: recordedActivation.activation.seq, smokeVerifyWallMs: clock.now() - smokeStarted, model: manifest.model, buildId: manifest.buildId, frames: manifest.frames, layers: manifest.layers, apiBaseUrl: apiUrl.origin }, null, 2));
            servingVerified = outcome.status === 'verified';
          } else {
            await verifyPublishedForecast({ baseUrl: apiUrl.origin, manifest, signal });
            await writeFile(servingPath, JSON.stringify({ status: 'verified', publication: 'committed', smokeVerifyWallMs: clock.now() - smokeStarted, model: manifest.model, buildId: manifest.buildId, frames: manifest.frames, layers: manifest.layers, apiBaseUrl: apiUrl.origin }, null, 2));
            servingVerified = true;
          }
        } catch (error) {
          // Cancellation or the run deadline cut the check short; that is not evidence the build serves badly.
          // A check that only ran out of time on a slow reach is not evidence the build serves badly either: the run stays green
          // with a warning, and the hourly health probe reads the same routes.
          const slow = !signal.aborted && error instanceof ServingSlow;
          const record = signal.aborted ? { ...cancelled('not-attempted'), error: String(error) } : { status: slow ? 'slow' : 'failed', publication: 'committed', error: String(error) };
          let recovery;
          if (!signal.aborted && !slow && recordedActivation && candidate) {
            try { recovery = await recoverPublication(context, recordedActivation, candidate); }
            catch (failure) { recovery = { failed: recordedActivation, status: 'unresolved', error: String(failure) }; }
            if (recovery) console.error(JSON.stringify({ event: 'publication-recovery', model: manifest.model, ...recovery }));
          }
          await writeFile(servingPath, JSON.stringify({ ...record, recovery, smokeVerifyWallMs: clock.now() - smokeStarted, model: manifest.model, buildId: manifest.buildId }, null, 2)).catch(() => {});
          if (slow) {
            const note = `Published ${manifest.buildId}; ${error.message}`.replace(/\s+/g, ' ');
            console.log(`::warning::${note.replaceAll('%', '%25')}`);
            if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${note}\n`);
          } else if (!signal.aborted) servingError = error;
        }
      }
      if (signal.aborted) {
        await writeFile(join(dirname(path), 'maintenance.json'), JSON.stringify({ ...cancelled('deferred'), summary: null, authority }, null, 2));
      } else {
        phase = 'maintenance';
        let summary: CleanupSummary | undefined;
        const maintenanceStarted = clock.now();
        try {
          await writeFile(join(dirname(path), 'maintenance.json'), JSON.stringify({ status: 'running', publication: 'committed', summary: null, authority }, null, 2));
          const deletedObjects = await cleanup(storage, manifest.model, authority, clock.now(), report => { summary = report; }, signal)
            .catch((error: unknown) => {
              if (servingVerified && !signal.aborted && isTransientStorageError(error)) {
                console.log(`::error title=Forecast cleanup failed::Published ${manifest.buildId} and verified serving. Retry Forecast maintenance (${authority.environment}, ${manifest.model}, cleanup).`);
              }
              throw error;
            });
          await writeFile(join(dirname(path), 'maintenance.json'), JSON.stringify({ status: 'complete', publication: 'committed', maintenanceWallMs: clock.now() - maintenanceStarted, deletedObjects, summary: summary ?? null, authority }, null, 2));
        } catch (error) {
          await writeFile(join(dirname(path), 'maintenance.json'), JSON.stringify({ status: 'failed', publication: 'committed', maintenanceWallMs: clock.now() - maintenanceStarted, error: String(error), summary: summary ?? null, authority }, null, 2)).catch(() => {});
          maintenanceError = error;
        }
      }
      if (servingError !== undefined || maintenanceError !== undefined) {
        if (servingError !== undefined) phase = 'serving';
        const failures = [servingError !== undefined && `serving verification failed: ${String(servingError)}`,
          maintenanceError !== undefined && `maintenance failed: ${String(maintenanceError)}`].filter(Boolean);
        throw new Error(`Publication committed; ${failures.join('; ')}`, { cause: servingError ?? maintenanceError });
      }
      signal.throwIfAborted();
    } });
    logForecastEvent(authority, workflowStarted, { event: 'forecast-stage', phase: operation, buildId,
      publication: committed ? 'committed' : 'not-attempted', outcome: operation === 'plan' && result === null ? 'skipped' : 'complete' }, clock.now());
    return result;
  } catch (error) {
    const publication = committed ? 'committed' : publicationAttempted ? 'unconfirmed' : 'not-attempted';
    const cancelled = controller.signal.aborted;
    const failedAt = clock.now();
    logForecastEvent(authority, workflowStarted, { event: 'forecast-failure', phase, buildId, publication, cancelled, error: failureReason(error) }, failedAt);
    try {
      await mkdir(root, { recursive: true });
      await writeFile(join(root, 'failure.json'), JSON.stringify({ at: new Date(failedAt).toISOString(), revision, authority, phase, publication, publicationPath, cancelled, error: String(error) }, null, 2));
    } catch {}
    throw error;
  } finally {
    process.off('SIGINT', abort); process.off('SIGTERM', abort);
  }
}

function configuredWholeDomain(model: string, env: NodeJS.ProcessEnv, store: ObjectStorage) {
  const product = getProduct(model);
  if (!product) throw new Error(`No forecast product for ${model}`);
  const factor = product.terrainSubdivisionFactor;
  if (factor === undefined || !Number.isSafeInteger(factor) || factor < 1) throw new Error(`Invalid terrain subdivision factor for ${model}`);
  const catalog = parseWorkflowEnv(['TERRAIN_CATALOG_REF'], env).TERRAIN_CATALOG_REF;
  return { catalogRef: parseJson(Buffer.from(catalog), terrainAssetSchema, 16 * 1024), storage: store };
}

async function publishedTerrainRef(store: ObjectStorage, model: string, signal?: AbortSignal) {
  const { pointer } = await readPointer(store, model, signal);
  if (!pointer) return;
  const latest = pointer.retained.find(item => item.buildId === pointer.latestBuildId);
  if (!latest) throw new Error('Published terrain pointer lacks its latest build');
  if (Date.parse(latest.expiresAt) <= Date.now()) return;
  const object = await store.get(latest.manifestKey, undefined, MAX_MANIFEST_BYTES, signal);
  signal?.throwIfAborted();
  if (!object) {
    if (Date.parse(latest.expiresAt) <= Date.now()) return;
    throw new Error('Published terrain manifest is missing');
  }
  const raw = record(parseBoundedJson(object.bytes, MAX_MANIFEST_JSON_TOKENS), 'Published terrain manifest');
  if (raw.model !== model || raw.buildId !== latest.buildId || raw.cycle !== latest.cycle || raw.expiresAt !== latest.expiresAt) throw new Error('Published terrain manifest identity mismatch');
  const manifest = manifestV5Schema.parse(raw);
  const terrain = manifest.surfaces.find(surface => surface.id === 'fine')?.terrain;
  return terrain ? { key: terrain.key, sha256: terrain.sha256 } : undefined;
}

/** Populate immutable terrain before the forecast build clock starts. */
export async function prepareForecastTerrain(store?: ObjectStorage): Promise<void> {
  await publicationWorkflow('terrain', async ({ signal, store, model }) => {
    const product = getProduct(model);
    if (!product) throw new Error(`No forecast product for ${model}`);
    const wholeDomain = configuredWholeDomain(model, process.env, store);
    const started = Date.now();
    const [{ acquisitionSupport, wholeDomainPlan, loadBundledFineCoverage }, { ensureWholeDomainTerrain, ensureWholeDomainTerrainReference, TERRAIN_PREPARATION_MS }, { loadCoverage }, { isStarRatingLayer }] = await Promise.all([
      import('../apps/batch/src/whole-domain/coverage.js'), import('../apps/batch/src/whole-domain/terrain.js'),
      import('../apps/batch/src/coverage.js'), import('@av/contracts')
    ]);
    const plan = wholeDomainPlan(product);
    if (!plan) throw new Error(`No whole-domain terrain grid for ${model}`);
    const fine = await loadBundledFineCoverage(product, plan);
    const reuseFrom = (reuseSignal?: AbortSignal) => publishedTerrainRef(store, model, reuseSignal);
    const retryable = (error: Error) => error.message === 'Terrain preparation deadline exceeded' || isTransientStorageError(error);
    const fits = () => Date.now() - started + TERRAIN_PREPARATION_MS <= TERRAIN_STEP_BUDGET_MS;
    const ref = await pRetry(() => ensureWholeDomainTerrain({ ...wholeDomain, sourceCacheDir: join('.cache', 'terrain-source', model), grid: plan.fine,
      coverage: fine.mask.coverage, coverageDescriptor: fine.bytes, signal, reuseFrom }), {
      retries: TERRAIN_ATTEMPTS - 1, minTimeout: 0, signal, shouldRetry: ({ error }) => retryable(error) && fits(),
      onFailedAttempt: ({ error, attemptNumber, retriesLeft }) => {
        if (retriesLeft && retryable(error)) console.error(JSON.stringify({ phase: 'terrain-retry', model, attempt: attemptNumber, error: String(error), ...(fits() ? {} : { skipped: 'no time for another attempt' }) }));
      }
    });
    let referenceRef: Awaited<ReturnType<typeof ensureWholeDomainTerrainReference>>;
    if (product.layers.some(isStarRatingLayer)) {
      const mask = await loadCoverage(product);
      const { active } = acquisitionSupport(plan, fine.mask.coverage, mask);
      referenceRef = await pRetry(() => ensureWholeDomainTerrainReference({
        storage: store,
        plan,
        fineCoverage: fine.mask.coverage,
        fineCoverageDescriptor: fine.bytes,
        fineGridHash: fine.descriptor.gridHash,
        terrain: ref,
        activeIndices: active,
        signal
      }), {
        retries: TERRAIN_ATTEMPTS - 1, minTimeout: 0, signal, shouldRetry: ({ error }) => retryable(error) && fits()
      });
    }
    console.log(JSON.stringify({ phase: 'terrain-ready', model, ...ref, ...(referenceRef ? { terrainReference: referenceRef } : {}) }));
  }, store);
}

/** Verify the deployed API reads this manifest format and product. */
async function assertCompatibleApiReader(apiUrl: URL, product: ModelDefinition, phase: 'plan' | 'commit', signal: AbortSignal): Promise<void> {
  const planning = phase === 'plan', expected = await readerDigest(product);
  const options = planning ? { signal, retries: 0 } : { signal, ...HEALTH_RETRY };
  const next = planning ? 're-dispatch this forecast' : 'resume this build';
  const check = async () => {
    const health = await apiHealth(apiUrl, options);
    const reader = health.readers?.[product.modelId];
    if (!health.capabilities?.includes(MANIFEST_FORMAT_CAPABILITY)) throw new Error(`The deployed API does not read ${MANIFEST_FORMAT_CAPABILITY} builds — deploy it, then ${next}`);
    if (reader === undefined) throw new Error(`The deployed API reports no reader for ${product.modelId} — deploy it, then ${next}`);
    if (reader !== expected) throw new Error(`The deployed API reads ${product.modelId} builds differently from this publisher — deploy it, then ${next}`);
  };
  // During deployment the old Worker can answer successfully. Share the planning retries across transport and reader checks.
  return planning ? pRetry(check, { retries: HEALTH_RETRY.retries, minTimeout: HEALTH_RETRY.delayMs, factor: 1, maxRetryTime: 60_000, signal }) : check();
}

/** HRDPS and the models on an ICON mesh stage their constants at plan time; the plan artifact carries them to every shard. */
const stagesSource = (model: string) => model === 'hrdps' || Boolean((getProduct(model)?.upstream as { nativeGrid?: unknown } | undefined)?.nativeGrid);
const forecastCache = (model: string) => stagesSource(model) ? 'output/source' : `.cache/${model}`;

/** Resolve the cycle once before independent workers receive the immutable plan. */
export async function planForecast(store?: ObjectStorage, nowMs = Date.now()): Promise<BuildPlan | null> {
  return publicationWorkflow('plan', async ({ root, signal, store, model, identifyBuild }) => {
    const cacheDir = forecastCache(model);
    console.error(JSON.stringify({ phase: 'cycle-discovery', model, state: 'started' }));
    const provider = getForecastProvider(model), request = { cycle: parseWorkflowEnv(['CYCLE']).CYCLE, cacheDir, signal };
    const pinned = provider.resolveRun ? await provider.resolveRun({ ...request, store }) : undefined;
    const cycle = pinned?.cycle ?? await provider.resolveCycle(request);
    console.error(JSON.stringify({ phase: 'cycle-discovery', model, state: 'complete', cycle }));
    const { pointer } = await readPointer(store, model, signal);
    signal.throwIfAborted();
    if (pointer) {
      // Use every retained cycle, just like publish(), including after rollback.
      const latestCycle = Math.max(...pointer.retained.map(item => Date.parse(item.cycle)));
      if (Date.parse(cycle) < latestCycle) throw new Error('Older cycle cannot be published');
      if (Date.parse(cycle) === latestCycle && !parseWorkflowEnv(['ALLOW_SAME_CYCLE']).ALLOW_SAME_CYCLE) {
        console.log(`Skipped ${model} build: cycle ${cycle} was already published. No new build was produced. Set allow-same-cycle=true to rebuild it.`);
        return null;
      }
    }
    const product = getProduct(model);
    if (!product) throw new Error(`No forecast product for ${model}`);
    const renderedEndHour = product.mapEndHour ?? product.frameHours.at(-1)!;
    const renderedEndValidTime = new Date(Date.parse(cycle) + renderedEndHour * HOUR_MS).toISOString();
    assertUsefulHorizon(
      { model, cycle, frames: [{ id: `f${String(renderedEndHour).padStart(3, '0')}`, validTime: renderedEndValidTime, intervalStart: renderedEndValidTime, intervalEnd: renderedEndValidTime }] },
      nowMs + SMOKE_VERIFY_RESERVE_MS
    );
    const { createForecastPlan } = await import('../apps/batch/src/parallel.js');
    const wholeDomain = configuredWholeDomain(model, process.env, store);
    const numericWind = parseWorkflowEnv(['AV_NUMERIC_WIND']).AV_NUMERIC_WIND;
    if (!numericWind) throw new Error('Forecast publication requires numeric map-data');
    const apiUrl = parseWorkflowEnv(['API_BASE_URL']).API_BASE_URL;
    await assertCompatibleApiReader(apiUrl, product, 'plan', signal);
    if (stagesSource(model)) {
      const { splitSource } = await import('../apps/batch/src/split-grib/source.js');
      const { createSplitGribAcquisitionSession } = await import('../apps/batch/src/split-grib/acquire.js');
      // One cell validates each object. Each shard still decodes its own cells and records the source digest.
      const session = await createSplitGribAcquisitionSession(splitSource(product), { cycle, cacheDir, signal, activeIndices: Uint32Array.of(0) });
      try {
        if (model === 'hrdps') {
          const { compressedBytes, sha256 } = await session.cacheTerrain();
          console.log(JSON.stringify({ phase: 'surface-analysis', model, cycle, compressedBytes, sha256 }));
        } else {
          const receipts = await session.cacheStatics();
          console.log(JSON.stringify({ phase: 'source-constants', model, cycle, objects: receipts.length,
            compressedBytes: receipts.reduce((sum, receipt) => sum + receipt.compressedBytes, 0), downloadedBytes: session.stats.downloadedBytes }));
        }
      } finally { await session.close(); }
    }
    const plan = await createForecastPlan(model, { out: root, cycle, signal, store, numericWind,
      ...(pinned ? { sourcePin: pinned.sourcePin } : {}), ...(pinned?.forcingCycle ? { forcingCycle: pinned.forcingCycle } : {}), ...(pinned?.forcingModel ? { forcingModel: pinned.forcingModel } : {}), wholeDomain: { ...wholeDomain, cacheOnly: true } });
    identifyBuild(plan.buildId);
    await writeFile(join(root, 'plan-metrics.json'), JSON.stringify({ planWallMs: Date.now() - Date.parse(plan.createdAt), rssBytes: process.memoryUsage().rss, peakRssBytes: process.resourceUsage().maxRSS * 1024 }));
    return plan;
  }, store);
}

async function assertPlannedModel(model: string): Promise<void> {
  const raw = parseBoundedJson(await readLocalFile('output/plan.json', MAX_MANIFEST_BYTES));
  if (!raw || typeof raw !== 'object' || !('model' in raw) || raw.model !== model) throw new Error('Forecast plan differs from the workflow model');
}

export async function runForecastShard(shard: number, store?: ObjectStorage): Promise<void> {
  const started = Date.now();
  const authority = workflowAuthority();
  const controller = new AbortController();
  const abort = (): void => controller.abort(new Error('Forecast shard interrupted'));
  let buildId: string | undefined;
  process.once('SIGINT', abort); process.once('SIGTERM', abort);
  try {
    await assertPlannedModel(authority.model);
    const { buildForecastShard, readBuildPlan, shardStorage } = await import('../apps/batch/src/parallel.js');
    const plan = await readBuildPlan('output/plan.json');
    buildId = plan.buildId;
    const product = getProduct(authority.model);
    if (!product) throw new Error('Forecast shard requires a configured model');
    const scopedStore = store && shardStorage(store, plan, product);
    const shardSetupWallMs = Date.now() - started;
    const build = () => buildForecastShard('output/plan.json', shard, { out: 'output', cacheDir: forecastCache(authority.model), signal: controller.signal, store: scopedStore });
    if (scopedStore) await completeForecastControlShard(scopedStore, plan, shard, join('output', 'shards', String(shard), 'receipt.json'), build,
      forecastPlanSignal(plan, controller.signal), parseWorkflowEnv(['RETAIN_FULL_ARTIFACTS']).RETAIN_FULL_ARTIFACTS ? 'output' : undefined);
    else await build();
    await writeFile(join('output', 'shards', String(shard), 'workflow-metrics.json'), JSON.stringify({ shardSetupWallMs, rssBytes: process.memoryUsage().rss, peakRssBytes: process.resourceUsage().maxRSS * 1024 }));
    logForecastEvent(authority, started, { event: 'forecast-stage', phase: 'shard', buildId, shard, outcome: 'complete', ...await shardMetrics(shard) });
  } catch (error) {
    logForecastEvent(authority, started, { event: 'forecast-failure', phase: 'shard', buildId, shard,
      cancelled: controller.signal.aborted, error: failureReason(error) });
    throw error;
  } finally {
    process.off('SIGINT', abort); process.off('SIGTERM', abort);
  }
}

/** Acquire, derive, pack and render wall time from the shard receipt, so the job log shows where the shard spent its time. */
/** Phase timings and numeric source-transfer counters from the shard receipt, so every shard log shows where its time went. */
async function shardMetrics(shard: number): Promise<{ phasesMs?: Record<string, number>; acquisition?: Record<string, number> }> {
  const finite = (entries: [string, unknown][]) => entries
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]))
    .map(([key, value]): [string, number] => [key, Number.isInteger(value) ? value : Math.round(value)]);
  // Top-level counters plus one nested level (indexed GRIB keeps its transfer counters under `transport`).
  const numbers = (value: unknown, name: string) => Object.fromEntries(Object.entries(record(value, name)).flatMap(([key, item]) =>
    item && typeof item === 'object' && !Array.isArray(item) ? finite(Object.entries(item).map(([sub, inner]): [string, unknown] => [`${key}.${sub}`, inner])) : finite([[key, item]])));
  try {
    const receipt = record(parseBoundedJson(await readLocalFile(join('output', 'shards', String(shard), 'receipt.json'), MAX_PROVENANCE_BYTES), MAX_PROVENANCE_JSON_TOKENS, MAX_FORECAST_RECEIPT_ENTRIES), 'Shard receipt');
    const metrics = record(receipt.metrics, 'Shard metrics');
    let acquisition: Record<string, number> | undefined;
    try { acquisition = numbers(metrics.acquisition, 'Shard acquisition'); } catch { acquisition = undefined; }
    return { phasesMs: numbers(metrics.phasesMs, 'Shard phases'), ...(acquisition && Object.keys(acquisition).length ? { acquisition } : {}) };
  } catch { return {}; }
}

// Committed reruns without serving-receipts.json hash all remote serving shards and run batched cleanup.
const COMMITTED_RECOVERY_WINDOW_MS = 30 * 60_000;

async function loadCommittedPlanBuild(store: ObjectStorage, root: string, plan: BuildPlan, signal: AbortSignal, clock: WorkflowClock) {
  const { pointer } = await readPointer(store, plan.model, signal);
  const retained = pointer?.retained?.find(item => item.buildId === plan.buildId);
  if (!retained) return null;
  if (pointer?.latestBuildId !== plan.buildId) throw new Error('Retained build is no longer latest');
  const manifestKey = `builds/${plan.model}/${plan.buildId}/manifest.json`;
  if (retained.manifestKey !== manifestKey || retained.cycle !== plan.cycle || Boolean(retained.mapData) !== Boolean(plan.numericWind)) {
    throw new Error('Committed build does not match the forecast plan');
  }
  const planDeadline = Date.parse(plan.deadlineAt);
  if (!Number.isFinite(planDeadline)) throw new Error('Invalid forecast plan deadline');
  const deadline = Math.max(planDeadline, clock.now() + COMMITTED_RECOVERY_WINDOW_MS);
  const deadlineAt = new Date(deadline).toISOString();
  const deadlineSignal = AbortSignal.any([signal, clock.timeout(Math.max(1, deadline - clock.now()))]);
  const object = await store.get(manifestKey, undefined, MAX_MANIFEST_BYTES, deadlineSignal);
  if (!object) throw new Error('Committed build manifest is missing');
  const manifest = manifestV5Schema.parse(record(parseBoundedJson(object.bytes, MAX_MANIFEST_JSON_TOKENS), 'Committed manifest'));
  const canonical = encodeBoundedJson(manifest, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS);
  if (Buffer.compare(object.bytes, canonical) !== 0) throw new Error('Committed manifest encoding mismatch');
  if (manifest.model !== plan.model || manifest.buildId !== plan.buildId || manifest.cycle !== plan.cycle
      || manifest.createdAt !== plan.createdAt || manifest.expiresAt !== retained.expiresAt
      || !sameJsonValue(manifest.recipe, plan.recipe)
      || manifest.source.forcingCycle !== plan.forcingCycle
      || manifest.source.forcingModel !== plan.forcingModel
      || (retained.mapData ? (!manifest.mapData || manifest.mapData.bytes !== retained.mapData.bytes || manifest.mapData.sha256 !== retained.mapData.sha256) : Boolean(manifest.mapData))) {
    throw new Error('Committed manifest differs from the forecast plan');
  }
  const provenance = getProvenanceReference(manifest);
  const provenanceObject = await store.get(provenance.key, undefined, MAX_PROVENANCE_BYTES, deadlineSignal);
  if (!provenanceObject || sha256(provenanceObject.bytes) !== provenance.sha256) throw new Error('Committed build provenance is missing or corrupt');
  const path = localPath(root, manifestKey), provenancePath = localPath(root, provenance.key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(provenancePath, provenanceObject.bytes, { flag: 'wx', signal: deadlineSignal });
  await writeFile(path, canonical, { flag: 'wx', signal: deadlineSignal });
  return { manifest, path, deadlineAt, signal: deadlineSignal };
}

/** Only the complete, validated shard set can enter the existing publication protocol. */
export async function finalizeAndPublish(store?: ObjectStorage, clock: WorkflowClock = systemClock): Promise<void> {
  await publicationWorkflow('finalize', async ({ root, signal, store, model, identifyBuild, commit }) => {
    await assertPlannedModel(model);
    const { finalizeForecastBuild, readBuildPlan } = await import('../apps/batch/src/parallel.js');
    const plan = await readBuildPlan(join(root, 'plan.json'));
    identifyBuild(plan.buildId);
    const committed = await loadCommittedPlanBuild(store, root, plan, signal, clock);
    if (committed) {
      await downloadForecastControlReceipts(store, root, plan, committed.signal);
      await commit(committed.manifest, committed.path, undefined, undefined, { deadlineAt: committed.deadlineAt, receiptsOnly: true, committedOnly: true, publishNumericWind: plan.numericWind });
      return;
    }
    await downloadForecastControlReceipts(store, root, plan, forecastPlanSignal(plan, signal, clock));
    await finalizeForecastBuild(join(root, 'plan.json'), { out: root, signal, store, onValidated: (validated, path) => commit(validated.manifest, path, undefined, validated, { deadlineAt: plan.deadlineAt, receiptsOnly: true, publishNumericWind: plan.numericWind }) });
  }, store, clock);
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

export async function assertV5ResumeIdentity(manifest: ManifestV5, plan: BuildPlan, root: string, signal?: AbortSignal, receiptsOnly = false): Promise<void> {
  validateArtifactRecordsV5(manifest);
  const frozen = plan.wholeDomain;
  if (!frozen) throw new Error('Resume whole-domain plan lacks frozen inputs');
  const registered = getProduct(manifest.model);
  if (!registered) throw new Error('Resume product is not registered');
  const product = { ...registered, maxNativeZoom: plan.execution.zoom, execution: { ...registered.execution, workers: plan.execution.workers } };
  if (manifest.surfaces.some(surface => surface.coverage.maxZoom !== plan.execution.zoom)) throw new Error('Resume surface zoom differs from frozen execution');
  const factor = product.terrainSubdivisionFactor;
  if (factor === undefined || frozen.k !== factor) throw new Error('Resume whole-domain subdivision factor differs');
  const native = manifest.surfaces.find(surface => surface.kind === 'native');
  if (native && native.coverage.hash !== frozen.nativeCoverageHash) throw new Error('Resume native coverage identity differs');
  const fine = manifest.surfaces.filter(surface => surface.kind === 'fine');
  if (fine.length !== 1) throw new Error('Resume v5 manifest requires one fine surface');
  const surface = fine[0]!, terrain = surface.terrain!;
  if (surface.coverage.id !== frozen.fineCoverage.id || surface.coverage.hash !== frozen.fineCoverage.hash
      || surface.coverage.maskKey !== frozen.fineCoverage.maskKey
      || surface.coverage.maxZoom > frozen.fineCoverage.maxZoom
      || surface.gridHash !== frozen.fineCoverage.gridHash || terrain.key !== frozen.terrain.key || terrain.sha256 !== frozen.terrain.sha256) {
    throw new Error('Resume whole-domain coverage or terrain identity differs');
  }
  const identity = await buildIdentity(product, frozen.nativeCoverageHash, { wholeDomain:
    { k: frozen.k, nativeCoverageHash: frozen.nativeCoverageHash, fineCoverageHash: frozen.fineCoverage.hash, fineGridHash: frozen.fineCoverage.gridHash, terrain: frozen.terrain } });
  if (identity.recipe.hash !== manifest.recipe.hash) throw new Error('Resume recipe differs from current code/configuration; build a fresh forecast');
  for (const current of manifest.surfaces) {
    signal?.throwIfAborted();
    const descriptorBytes = await readLocalFile(localPath(root, current.coverage.maskKey), MAX_COVERAGE_DESCRIPTOR_BYTES);
    if (sha256(descriptorBytes) !== current.coverage.hash) throw new Error('Resume coverage descriptor hash mismatch');
    const descriptor = sparseCoverageDescriptorSchema.parse(parseBoundedJson(descriptorBytes));
    if (descriptor.id !== current.coverage.id || descriptor.gridHash !== current.gridHash || !sameGrid(descriptor.grid, current.grid)
        || !sameJsonValue(descriptor.bounds, manifest.descriptors.bounds)
        || descriptor.maxZoom < current.coverage.maxZoom
        || (current.kind === 'fine' && descriptor.maxZoom !== frozen.fineCoverage.maxZoom)) throw new Error('Resume coverage descriptor binding mismatch');
    const { sparse: sparseFile, tiles: tilesFile } = descriptor.files;
    const prefix = dirname(current.coverage.maskKey);
    const sparse = await readLocalFile(localPath(root, `${prefix}/sparse.bin`), MAX_SPARSE_COVERAGE_BYTES, sparseFile.bytes);
    if (sha256(sparse) !== sparseFile.sha256) throw new Error('Resume sparse coverage hash mismatch');
    const coverage = decodeSparseCoverage(new Uint8Array(sparse.buffer, sparse.byteOffset, sparse.byteLength), current.gridHash);
    if (coverage.width !== current.grid.width || coverage.height !== current.grid.height || coverage.blockIds.length !== current.samples.blockCount) throw new Error('Resume sparse coverage layout mismatch');
    const tiles = await readLocalFile(localPath(root, `${prefix}/tiles.bin`), MAX_COVERAGE_BITSET_BYTES, tilesFile.bytes);
    if (sha256(tiles) !== tilesFile.sha256) throw new Error('Resume tile coverage hash mismatch');
    for (const shard of receiptsOnly ? [] : current.samples.shards) {
      signal?.throwIfAborted();
      const bytes = await readLocalFile(localPath(root, shard.key), shard.bytes, shard.bytes);
      if (sha256(bytes) !== shard.sha256) throw new Error(`Resume sample shard hash mismatch: ${shard.key}`);
    }
    if (current.terrain) {
      const terrainBytes = await readLocalFile(localPath(root, current.terrain.key), 16 * 1024);
      if (sha256(terrainBytes) !== current.terrain.sha256) throw new Error('Resume terrain descriptor hash mismatch');
      const descriptor = record(parseBoundedJson(terrainBytes), 'Resume terrain descriptor');
      if (descriptor.dataId !== current.terrain.dataId || descriptor.gridHash !== current.terrain.gridHash
          || descriptor.coverageHash !== current.terrain.coverageHash || descriptor.layoutVersion !== current.terrain.layoutVersion) throw new Error('Resume terrain binding mismatch');
    }
  }
}

/** Revalidate an existing artifact under the same authority, without repeating acquisition or science. */
export async function resumePublication(sourceRevision: string, store?: ObjectStorage, clock: WorkflowClock = systemClock): Promise<void> {
  await publicationWorkflow('resume', async ({ root, signal, store, model, identifyBuild, commit }) => {
    const runId = process.env.RESUME_RUN_ID;
    if (!/^\d+$/.test(runId ?? '')) throw new Error('Invalid resume workflow identity');
    const builds = await readdir(join(root, 'builds', model), { withFileTypes: true });
    if (builds.length !== 1 || !builds[0].isDirectory() || !/^\d{8}T\d{6}Z-[a-f0-9-]{36}$/.test(builds[0].name)) throw new Error('Resume artifact must contain exactly one build');
    identifyBuild(builds[0].name);
    const path = join(root, 'builds', model, builds[0].name, 'manifest.json');
    const bytes = await readLocalFile(path, MAX_MANIFEST_BYTES).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error(`Resume artifact is incomplete: missing manifest.json for ${model}/${builds[0].name}; start a fresh forecast without resume-run-id`, { cause: error });
      }
      throw error;
    });
    const raw = record(parseBoundedJson(bytes, MAX_MANIFEST_JSON_TOKENS), 'Resume manifest');
    const manifest = manifestV5Schema.parse(raw);
    if (manifest.model !== model || manifest.buildId !== builds[0].name) throw new Error('Resume manifest differs from its artifact path');
    if (!/^[a-f0-9]{40}$/.test(sourceRevision ?? '') || manifest.recipe.sourceRevision !== sourceRevision || manifest.recipe.sourceDirty) throw new Error('Resume source does not match the verified workflow artifact');
    const { readBuildPlan } = await import('../apps/batch/src/parallel.js');
    const plan = await readBuildPlan(join(root, 'plan.json')).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new Error('Resume artifact is incomplete: missing plan.json for whole-domain build; start a fresh forecast without resume-run-id', { cause: error });
      }
      throw error;
    });
    if (plan.model !== manifest.model || plan.buildId !== manifest.buildId || plan.cycle !== manifest.cycle
        || plan.createdAt !== manifest.createdAt || !sameJsonValue(plan.recipe, manifest.recipe)) {
      throw new Error('Resume plan differs from the retained whole-domain manifest');
    }
    const planDeadline = Date.parse(plan.deadlineAt);
    const committedOnly = clock.now() >= planDeadline;
    if (committedOnly) {
      const pointer = (await readPointer(store, model, signal)).pointer;
      const retained = pointer?.retained.find(item => item.buildId === manifest.buildId);
      if (pointer?.latestBuildId !== manifest.buildId || retained?.manifestKey !== `builds/${model}/${manifest.buildId}/manifest.json` || retained.cycle !== manifest.cycle || retained.expiresAt !== manifest.expiresAt) throw new Error('Forecast publication deadline exceeded');
    }
    const deadline = committedOnly ? clock.now() + COMMITTED_RECOVERY_WINDOW_MS : planDeadline;
    const deadlineAt = new Date(deadline).toISOString();
    const deadlineSignal = AbortSignal.any([signal, clock.timeout(Math.max(1, deadline - clock.now()))]);
    let receiptsOnly = false;
    try {
      for (const object of await buildObjects(root, manifest)) {
        try { if (!(await stat(localPath(root, object.key))).isFile()) receiptsOnly = true; }
        catch (error) { if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error; receiptsOnly = true; }
        if (receiptsOnly) break;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
      receiptsOnly = true;
    }
    await assertV5ResumeIdentity(manifest, plan, root, deadlineSignal, receiptsOnly);
    deadlineSignal.throwIfAborted();
    await commit(manifest, path, runId, undefined, { deadlineAt, receiptsOnly, committedOnly, publishNumericWind: plan.numericWind });
  }, store, clock);
}

/** Artifact names alone do not establish that a build came from the authorized publisher. */
const sourceRunSchema = z.object({
  id: z.number().int(), path: z.literal('.github/workflows/forecast.yml'), head_branch: z.literal('main'), head_sha: z.string().regex(/^[a-f0-9]{40}$/),
  event: z.enum(['workflow_dispatch', 'repository_dispatch']), status: z.literal('completed'), run_attempt: z.number().int().positive(),
  repository: z.object({ full_name: z.string() }), head_repository: z.object({ full_name: z.string() })
});
export function forecastArtifactRevision(raw: unknown, repository: string, runId: string): string {
  const run = sourceRunSchema.safeParse(raw);
  if (!run.success || !/^[1-9]\d*$/.test(runId) || String(run.data.id) !== runId
      || run.data.repository.full_name !== repository || run.data.head_repository.full_name !== repository) throw new Error('Source run is not a completed authorized main forecast');
  return run.data.head_sha;
}
