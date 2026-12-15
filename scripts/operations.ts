import { appendFileSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { renderedLayers } from '@av/contracts';
import { getProduct, type Environment } from '@av/contracts/models';
import * as z from 'zod';
import { readBuildPlan, type BuildPlan } from '../apps/batch/src/parallel.js';
import { seriesWorkflowAuthority, workflowAuthority } from '../apps/batch/src/authority.js';
import { readLocalFile } from '../apps/batch/src/local-file.js';
import { assertBuildBucketLock, r2ShardStorage, r2Storage, sealShardCredentials } from '../apps/batch/src/storage.js';
import { assertCurrentMain, downloadForecastArtifact, isCurrentMain, SUPERSEDED, finalizeAndPublish, planForecast, prepareForecastTerrain, resumePublication, runForecastShard } from './publication-workflow.js';
import { uploadForecastControlPlan } from './forecast-control.js';
import { availableModels, readResponseBytes, retryProbe, verifyApiDeployment, verifyWorkerReadiness, type RetryOptions } from './smoke-api.js';
import { OPERATION_ENV, parseWorkflowEnv, type Operation } from './workflow-env.js';

export type WranglerConfig = Record<Environment, { name: string; bucket: string }>;
export interface CiEnvironment {
  targetEnv: Environment; accountId: string; apiToken: string;
  pagesProjectName: string; apiBaseUrl: string;
}
export interface PublicationEnvironment {
  targetEnv: Environment; accountId: string; r2Bucket: string;
  r2AccessKeyId: string; r2SecretAccessKey: string;
}

const wranglerSchema = z.object({ env: z.record(z.string(), z.object({
  name: z.string().optional(), r2_buckets: z.array(z.object({ binding: z.string(), bucket_name: z.string() })).optional() })).optional() });
const workerDeploymentSchema = z.object({ versions: z.array(z.object({ version_id: z.string().min(1), percentage: z.number() })) });
const pagesProjectSchema = z.object({ success: z.literal(true), result: z.object({ name: z.string(), production_branch: z.string(), subdomain: z.string() }) });

/** Deployment and publication use the same checked-in destination definitions as Wrangler. */
export function loadWranglerConfig(path = fileURLToPath(new URL('../apps/api/wrangler.json', import.meta.url))): WranglerConfig {
  const parsed = wranglerSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const read = (name: Environment) => {
    const value = parsed.env?.[name], bucket = value?.r2_buckets?.find(item => item.binding === 'BUCKET')?.bucket_name;
    if (!value?.name || !bucket) throw new Error(`Wrangler configuration is missing ${name} name or BUCKET binding`);
    return { name: value.name, bucket };
  };
  return { staging: read('staging'), production: read('production') };
}

export function validateCiEnvironment(env: NodeJS.ProcessEnv, config = loadWranglerConfig()): CiEnvironment {
  const { TARGET_ENV: targetEnv, CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: apiToken, PAGES_PROJECT_NAME: pagesProjectName, API_BASE_URL: url }
    = parseWorkflowEnv(['TARGET_ENV', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'PAGES_PROJECT_NAME', 'API_BASE_URL'], env);
  const workerName = config[targetEnv].name;
  if (url.hostname.endsWith('.workers.dev') && !url.hostname.startsWith(`${workerName}.`)) throw new Error(`API_BASE_URL must name Worker ${workerName}`);
  return { targetEnv, accountId, apiToken, pagesProjectName, apiBaseUrl: url.origin };
}

export function validatePublicationEnvironment(env: NodeJS.ProcessEnv, config = loadWranglerConfig()): PublicationEnvironment {
  const { TARGET_ENV: targetEnv, CLOUDFLARE_ACCOUNT_ID: accountId, R2_ACCESS_KEY_ID: r2AccessKeyId, R2_SECRET_ACCESS_KEY: r2SecretAccessKey }
    = parseWorkflowEnv(['TARGET_ENV', 'CLOUDFLARE_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'], env);
  return { targetEnv, accountId, r2Bucket: config[targetEnv].bucket, r2AccessKeyId, r2SecretAccessKey };
}

const SHARD_DENIED = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_SESSION_TOKEN', 'R2_SHARD_ACCESS_KEY_ID', 'R2_SHARD_SECRET_ACCESS_KEY',
  'CLOUDFLARE_API_TOKEN', 'GH_CREDENTIAL_ISSUER_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];
export function validateShardEnvironment(env: NodeJS.ProcessEnv, config = loadWranglerConfig()): { targetEnv: Environment; accountId: string; r2Bucket: string; credentialKey: string } {
  const { TARGET_ENV: targetEnv, CLOUDFLARE_ACCOUNT_ID: accountId, FORECAST_SHARD_CREDENTIAL_KEY: credentialKey }
    = parseWorkflowEnv(['TARGET_ENV', 'CLOUDFLARE_ACCOUNT_ID', 'FORECAST_SHARD_CREDENTIAL_KEY'], env);
  for (const name of [...SHARD_DENIED, ...Object.keys(env).filter(name => /^FORECAST_.+_SHARD_CREDENTIAL_KEY$/.test(name))]) {
    if (env[name]) throw new Error(`${name} must not be present in shard environment`);
  }
  return { targetEnv, accountId, r2Bucket: config[targetEnv].bucket, credentialKey };
}

/** Query the canonical Pages hostname, including Cloudflare's possible collision suffix. */
export async function verifyPagesProduction(env: CiEnvironment, fetchImpl: typeof fetch = fetch): Promise<{ url: string }> {
  const response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${env.accountId}/pages/projects/${env.pagesProjectName}`, {
    headers: { authorization: `Bearer ${env.apiToken}` }, signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Reading Pages project failed with status ${response.status}`); }
  const body = pagesProjectSchema.safeParse(JSON.parse(new TextDecoder().decode(await readResponseBytes(response))));
  const project = body.data?.result;
  if (!project || project.name !== env.pagesProjectName || project.production_branch !== 'main' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pages\.dev$/.test(project.subdomain)) throw new Error('Pages project must match the configured name, main branch and canonical pages.dev hostname');
  return { url: `https://${project.subdomain}` };
}

const PRODUCTION_PAGES_URL = 'https://www.windmark.app';
export const PAGES_VERIFICATION_PATHS = ['/', '/launches'] as const;

/** The Pages origins a deploy verifies after publishing: the canonical pages.dev host, plus the custom domain on production. */
export function pagesVerificationUrls(targetEnv: Environment, pagesUrl: string): string[] {
  return targetEnv === 'production' ? [pagesUrl, PRODUCTION_PAGES_URL] : [pagesUrl];
}

export function deploymentMarker(expectedDeploymentId: string): string {
  if (!/^[0-9a-f]{40}-\d{1,20}-\d{1,10}$/i.test(expectedDeploymentId)) throw new Error('EXPECTED_DEPLOYMENT_ID must be a commit SHA, run ID and run attempt');
  return `name="build-deployment" content="${expectedDeploymentId}"`;
}
export async function verifyPagesRevision(options: RetryOptions & {
  url: string; expectedDeploymentId: string; apiBaseUrl: string; fetchImpl?: typeof fetch; timeoutMs?: number;
}): Promise<void> {
  const marker = deploymentMarker(options.expectedDeploymentId);
  await retryProbe('Pages revision', async () => {
    const response = await (options.fetchImpl ?? fetch)(options.url, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`status ${response.status}`); }
    const html = new TextDecoder().decode(await readResponseBytes(response));
    if (!html.includes(marker)) throw new Error('served HTML does not contain the expected revision marker');
    // The policy vite.config.ts writes into _headers: no framing, and reads allowed from this environment's API.
    const policy = response.headers.get('content-security-policy') ?? '';
    const connect = /(?:^|;)\s*connect-src ([^;]*)/.exec(policy)?.[1].split(/\s+/) ?? [];
    if (!/(?:^|;)\s*frame-ancestors 'none'/.test(policy) || !connect.includes(new URL(options.apiBaseUrl).origin)) {
      throw new Error('served HTML lacks the Content-Security-Policy for this API');
    }
    if (response.headers.get('referrer-policy')?.trim().toLowerCase() !== 'strict-origin-when-cross-origin') {
      throw new Error('served HTML lacks Referrer-Policy: strict-origin-when-cross-origin');
    }
    const script = /\/assets\/[^"'\s]+\.js/.exec(html)?.[0];
    if (!script) throw new Error('served HTML references no /assets/*.js bundle');
    const asset = await (options.fetchImpl ?? fetch)(new URL(script, options.url), { signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) });
    await asset.body?.cancel();
    if (!asset.ok) throw new Error(`asset status ${asset.status}`);
    if (!asset.headers.get('cache-control')?.includes('immutable')) throw new Error('hashed assets are not served immutable');
  }, options);
}

/** Wrangler's text for a Worker with no deployment yet, or one not created yet (Cloudflare error 10007). */
const FIRST_DEPLOY = /has no deployments|\[code: 10007\]|does not exist on your account/;

/**
 * The live Worker from `wrangler deployments status --json`: the version taking all traffic, a first deploy when the
 * Worker has none or does not exist yet, else unknown (split traffic or unreadable output).
 */
export function liveWorker(output: string): LiveWorker {
  if (FIRST_DEPLOY.test(output)) return 'first-deploy';
  // The JSON starts a line; a pnpm warning before it can carry braces mid-line.
  const start = output.search(/^\{/m);
  try {
    const { versions } = workerDeploymentSchema.parse(JSON.parse(output.slice(start < 0 ? output.length : start)));
    return versions.length === 1 && versions[0]!.percentage === 100 ? { version: versions[0]!.version_id } : 'unknown';
  } catch { return 'unknown'; }
}

/** The Worker before a deploy: the version taking all traffic, none yet (a first deploy), or unreadable. */
export type LiveWorker = { readonly version: string } | 'first-deploy' | 'unknown';

interface ApiDeploySteps {
  live(): Promise<LiveWorker>;
  /** Each available model's build expiry before the deploy; `required` fails the deploy when the catalog cannot be read. */
  available(required: boolean): Promise<ReadonlyMap<string, string | undefined>>;
  deploy(): Promise<void>;
  verify(availableBefore: ReadonlyMap<string, string | undefined>): Promise<void>;
  rollback(version: string): Promise<void>;
  /** Wait before the second verification. */
  againAfterMs?: number;
}

/**
 * Deploys the API Worker and verifies it; a failure is checked once more before it counts. A Worker that fails both
 * goes back to the version live before the deploy, and the deploy fails. Production refuses to deploy unless exactly
 * one version takes all traffic, or the Worker has never deployed; there a Worker that exists must also answer its
 * catalog first, so the check holds every published model to its earlier availability. Staging deploys without a
 * rollback target when none is read.
 */
export async function deployApi(environment: Environment, steps: ApiDeploySteps): Promise<void> {
  const live = await steps.live();
  if (live === 'unknown' && environment === 'production') throw new Error('Deployment: no single live Worker version read; production needs one to roll back to');
  const previous = typeof live === 'object' ? live.version : null;
  if (previous === null) console.warn('Deployment: no live Worker version recorded; a failed check cannot roll back');
  const availableBefore = await steps.available(environment === 'production' && previous !== null);
  await steps.deploy();
  try { await steps.verify(availableBefore); }
  catch (first) {
    console.warn(`Deployment: ${(first as Error).message}; checking again`);
    await delay(steps.againAfterMs ?? 30_000);
    try { await steps.verify(availableBefore); }
    catch (error) {
      console.error(`Deployment: the check failed twice: ${(error as Error).message}`);
      if (previous === null) throw error;
      console.error(`Deployment: rolling the Worker back to version ${previous}`);
      try { await steps.rollback(previous); }
      catch (rollbackError) {
        console.error(`Deployment: the rollback failed: ${(rollbackError as Error).message}`);
        throw new AggregateError([error, rollbackError], `Deployment check failed (${(error as Error).message}) and the rollback to ${previous} failed (${(rollbackError as Error).message})`);
      }
      throw error;
    }
  }
}

export function forecastPlanReport(plan: Pick<BuildPlan, 'model' | 'cycle' | 'groups'> | null, model: string) {
  if (!plan) return { shards: [], summary: `## ${model}\n\nThe selected cycle is already published; no batches needed.\n` };
  const shards = plan.groups.map((hours, id) => ({ id, hours: hours.map(hour => `f${String(hour).padStart(3, '0')}`).join(', ') }));
  const rows = plan.groups.map((hours, id) => `| ${id} | ${shards[id].hours} | ${hours.map(hour => new Date(Date.parse(plan.cycle) + hour * 3_600_000).toISOString()).join(', ')} |`);
  return { shards, summary: `## ${plan.model}\n\nCycle: ${plan.cycle}\n\n| Batch | Forecast hours | Valid times (UTC) |\n| --- | --- | --- |\n${rows.join('\n')}\n` };
}

const OPERATION_USAGE = `Usage: pnpm operations ${Object.keys(OPERATION_ENV).join('|')}`;
const OPERATION_HELP = `${OPERATION_USAGE}\n\nEnvironment:\n${Object.entries(OPERATION_ENV).map(([name, variables]) => `  ${name.padEnd(16)} ${variables.join(' ')}`).join('\n')}
\ngh reads GH_TOKEN for deploy, maintenance and forecast with RESUME_RUN_ID.`;
/** Check every variable `command` reads before it starts, reporting all problems at once. */
export function validateOperationInputs(command: string, env: NodeJS.ProcessEnv = process.env): asserts command is Operation {
  if (!Object.hasOwn(OPERATION_ENV, command)) throw new Error(OPERATION_USAGE);
  const parsed: { RESUME_RUN_ID?: string; ACTION?: 'rollback' | 'cleanup' | 'report'; BUILD_ID?: string } = parseWorkflowEnv(OPERATION_ENV[command as Operation], env);
  if (command.startsWith('forecast') && command !== 'forecast' && env.RESUME_RUN_ID) throw new Error('Only forecast accepts resume-run-id');
  if (parsed.ACTION === 'rollback' && !parsed.BUILD_ID) throw new Error('Rollback requires BUILD_ID');
  if (parsed.ACTION !== 'rollback' && parsed.BUILD_ID) throw new Error('Only rollback accepts a build ID');
}

/**
 * Each child is a normal package command; cancellation stops its complete process group. With `capture`, resolves to
 * its standard output, and a failure's message ends with its standard error, which still prints.
 */
async function pnpm(args: string[], env: NodeJS.ProcessEnv = process.env, capture = false): Promise<string> {
  const child = spawn('pnpm', args, { stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit', env, detached: true });
  const output: Buffer[] = [], errors: Buffer[] = [];
  child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
  child.stderr?.on('data', (chunk: Buffer) => { errors.push(chunk); process.stderr.write(chunk); });
  let cancelled = false, killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = (signal: NodeJS.Signals): void => {
    if (!child.pid) return;
    try { process.kill(-child.pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  };
  const abort = (): void => { cancelled = true; stop('SIGTERM'); killTimer ??= setTimeout(() => stop('SIGKILL'), 10_000); };
  process.once('SIGINT', abort); process.once('SIGTERM', abort);
  try {
    const code = await new Promise<number | null>((accept, reject) => { child.once('error', reject); child.once('close', accept); });
    if (cancelled || code !== 0) throw new Error(cancelled ? 'Operation interrupted' : `pnpm ${args.join(' ')} exited ${code}${errors.length ? `: ${Buffer.concat(errors).toString('utf8').trim()}` : ''}`);
    return Buffer.concat(output).toString('utf8');
  } finally {
    if (killTimer) clearTimeout(killTimer);
    if (cancelled) stop('SIGKILL');
    process.off('SIGINT', abort); process.off('SIGTERM', abort);
  }
}

/**
 * A push deploy of production that main has moved past ends green: the newer commit's push runs its own deploy next
 * (deploy.yml concurrency), and that run reports for both. A manual or staging deploy has no follower and still fails.
 */
async function superseded(): Promise<boolean> {
  if (await isCurrentMain()) return false;
  if (process.env.GITHUB_EVENT_NAME !== 'push' || process.env.TARGET_ENV !== 'production') throw new Error(SUPERSEDED);
  const note = 'Deploy skipped: main has a newer commit, and its deploy run follows';
  console.log(`::notice::${note}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${note}\n`);
  return true;
}

export async function runOperation(command: string): Promise<void> {
  validateOperationInputs(command);
  const run = () => parseWorkflowEnv(['GITHUB_SHA', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']);
  // A new build runs on the revision it started from; publication checks that the deployed API reads it. Resume, deploy and
  // maintenance need current main. The series copy changes nothing published: it writes the named build, or the pointer's latest.
  if (command === 'forecast-series') seriesWorkflowAuthority();
  else if (['forecast-terrain', 'forecast-plan', 'forecast-shard'].includes(command) || command === 'forecast' && !process.env.RESUME_RUN_ID) workflowAuthority();
  else if (command === 'deploy') { if (await superseded()) return; }
  else await assertCurrentMain();
  if (command === 'forecast-shard') {
    const config = validateShardEnvironment(process.env);
    const plan = await readBuildPlan('output/plan.json');
    if (plan.model !== process.env.MODEL) throw new Error('Forecast plan differs from the workflow model');
    const envelope = await readLocalFile('output/shard-credentials.json', 16 * 1024);
    const store = r2ShardStorage({ CLOUDFLARE_ACCOUNT_ID: config.accountId, R2_BUCKET: config.r2Bucket,
      FORECAST_SHARD_CREDENTIAL_KEY: config.credentialKey }, plan, envelope);
    delete process.env.FORECAST_SHARD_CREDENTIAL_KEY;
    const product = getProduct(plan.model);
    if (!product) throw new Error('Forecast shard requires a configured model');
    if (renderedLayers(product.layers).length > 0) await pnpm(['tools:pmtiles']);
    await runForecastShard(parseWorkflowEnv(['SHARD_ID']).SHARD_ID, store);
    return;
  }
  if (command !== 'deploy') {
    const { MODEL: model } = parseWorkflowEnv(['MODEL']);
    const config = validatePublicationEnvironment(process.env);
    const store = r2Storage({ ...process.env, R2_BUCKET: config.r2Bucket });
    if (command === 'forecast-terrain') {
      await prepareForecastTerrain(store);
    } else if (command === 'forecast-plan') {
      const key = parseWorkflowEnv(['FORECAST_SHARD_CREDENTIAL_KEY']).FORECAST_SHARD_CREDENTIAL_KEY;
      const plan = await planForecast(store);
      if (plan) {
        if (plan.model !== model) throw new Error('Forecast plan differs from the workflow model');
        const issuer = { ...process.env, R2_BUCKET: config.r2Bucket };
        await assertBuildBucketLock(issuer, plan);
        await uploadForecastControlPlan(store, 'output', plan);
        await writeFile('output/shard-credentials.json', sealShardCredentials({ ...issuer, FORECAST_SHARD_CREDENTIAL_KEY: key }, plan), { mode: 0o600 });
      }
      const { shards, summary } = forecastPlanReport(plan, model);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
      if (process.env.GITHUB_OUTPUT) {
        const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = run();
        const artifact = `forecast-plan-${model}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`;
        appendFileSync(process.env.GITHUB_OUTPUT, `ready=${plan !== null}\nshards=${JSON.stringify(shards)}\nartifact=${artifact}\n`);
      }
    } else if (command === 'forecast') {
      const downloadStarted = process.env.FORECAST_ARTIFACT_DOWNLOAD_STARTED_AT ? Number(process.env.FORECAST_ARTIFACT_DOWNLOAD_STARTED_AT) : Date.now();
      if (!Number.isSafeInteger(downloadStarted) || downloadStarted < 0 || downloadStarted > Date.now()) throw new Error('Invalid artifact download start time');
      const sourceRevision = process.env.RESUME_RUN_ID ? await downloadForecastArtifact(process.env.RESUME_RUN_ID) : undefined;
      const { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: revision } = run();
      await mkdir('output', { recursive: true });
      await writeFile('output/workflow.json', JSON.stringify({ runId, attempt: Number(attempt), model, environment: config.targetEnv, revision, artifactDownloadWallMs: Date.now() - downloadStarted }));
      if (sourceRevision) await resumePublication(sourceRevision, store);
      else await finalizeAndPublish(store);
    } else if (command === 'forecast-series') {
      const { writeWindSeries } = await import('../apps/batch/src/wind-series.js');
      const { SERIES_BUILD_ID: buildId } = parseWorkflowEnv(['SERIES_BUILD_ID']);
      const outcome = await writeWindSeries(store, model, buildId ? { buildId } : {});
      console.log(JSON.stringify(outcome));
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Series copy ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ''}: ${outcome.objects} objects, ${(outcome.bytes / 2 ** 30).toFixed(2)} GiB written, ${outcome.deleted} old objects removed\n`);
    } else {
      const { maintenanceWorkflow } = await import('../apps/batch/src/maintenance.js');
      const { ACTION: action, BUILD_ID: buildId } = parseWorkflowEnv(['ACTION', 'BUILD_ID']);
      const authority = workflowAuthority();
      let rollbackApiOrigin: string | undefined;
      if (action === 'rollback') {
        if (process.env.API_BASE_URL) {
          const apiUrl = parseWorkflowEnv(['API_BASE_URL']).API_BASE_URL;
          const workerName = loadWranglerConfig()[config.targetEnv].name;
          if (apiUrl.hostname.endsWith('.workers.dev') && !apiUrl.hostname.startsWith(`${workerName}.`)) {
            throw new Error(`API_BASE_URL must name Worker ${workerName}`);
          }
          rollbackApiOrigin = apiUrl.origin;
        } else {
          console.warn(JSON.stringify({ event: 'rollback-confirmation-skipped', model, reason: 'API_BASE_URL unset' }));
        }
      }
      const receipt = await maintenanceWorkflow({ action, model, buildId, authority, store });
      console.log(JSON.stringify(receipt));
      if (action === 'rollback' && receipt.activation && rollbackApiOrigin) {
        const { manifestV5Schema, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, parseBoundedJson } = await import('@av/contracts');
        const { confirmActivation } = await import('./activation-confirm.js');
        const { verifyPublishedForecast } = await import('./smoke-api.js');
        const manifestObject = await store.get(`builds/${model}/${receipt.activation.activation.buildId}/manifest.json`, undefined, MAX_MANIFEST_BYTES);
        if (manifestObject) {
          const manifest = manifestV5Schema.parse(parseBoundedJson(manifestObject.bytes, MAX_MANIFEST_JSON_TOKENS));
          const confirmed = await confirmActivation({
            store, environment: authority.environment, model, recorded: receipt.activation, apiBaseUrl: rollbackApiOrigin,
            probe: () => verifyPublishedForecast({ baseUrl: rollbackApiOrigin, manifest })
          });
          console.log(JSON.stringify({ event: 'rollback-confirmation', model, buildId: manifest.buildId, epoch: receipt.activation.epoch, seq: receipt.activation.activation.seq, status: confirmed.status, receiptWritten: confirmed.receiptWritten, ...(confirmed.receiptError ? { receiptError: confirmed.receiptError } : {}) }));
        }
      }
      if (receipt.report && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, (await import('../apps/batch/src/storage-report.js')).storageSummary(receipt.report));
    }
    return;
  }
  const cloud = validateCiEnvironment(process.env);
  const { GITHUB_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = run();
  const deploymentId = `${GITHUB_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`;
  deploymentMarker(deploymentId);
  await pnpm(['exec', 'vitest', 'run', '--project', 'unit', 'apps/api/test/retained-writers.test.ts', 'packages/contracts/src/descriptors.test.ts']);
  const pages = await verifyPagesProduction(cloud);
  await pnpm(['--filter', '@av/preview', 'build'], { ...process.env, AV_API_BASE: cloud.apiBaseUrl, VITE_BUILD_REVISION: deploymentId });
  if (await superseded()) return;
  // Every wrangler call names the Worker by the same package, working directory and environment as the deploy.
  const wrangler = (args: string[], capture = false) => pnpm(['--filter', '@av/api', 'exec', 'wrangler', ...args, '--env', cloud.targetEnv], process.env, capture);
  await deployApi(cloud.targetEnv, {
    live: () => wrangler(['deployments', 'status', '--json'], true).then(liveWorker, (error: unknown) => {
      if (FIRST_DEPLOY.test(String(error))) return 'first-deploy' as const;
      console.warn(`Deployment: no live Worker version read (${String(error)})`);
      return 'unknown' as const;
    }),
    available: required => availableModels({ baseUrl: cloud.apiBaseUrl, required }),
    deploy: () => wrangler(['deploy', '--var', `AV_DEPLOYMENT_ID:${deploymentId}`]).then(() => {}),
    verify: availableBefore => verifyApiDeployment({ baseUrl: cloud.apiBaseUrl, expectedDeploymentId: deploymentId, availableBefore }),
    rollback: async version => {
      await wrangler(['rollback', version, '-m', `${deploymentId} failed its deploy check`, '-y']);
      await verifyWorkerReadiness({ url: `${cloud.apiBaseUrl}/healthz` });
    }
  });
  await pnpm(['exec', 'wrangler', 'pages', 'deploy', 'apps/preview/dist', '--project-name', cloud.pagesProjectName, '--branch', 'main']);
  const pagesUrls = pagesVerificationUrls(cloud.targetEnv, pages.url);
  for (const origin of pagesUrls) {
    for (const path of PAGES_VERIFICATION_PATHS) {
      await verifyPagesRevision({ url: new URL(path, origin).href, expectedDeploymentId: deploymentId, apiBaseUrl: cloud.apiBaseUrl });
    }
  }
  console.log(`Deployed ${cloud.targetEnv}: ${cloud.apiBaseUrl} and ${pagesUrls.join(', ')}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Deployed ${cloud.targetEnv}\n\nAPI: ${cloud.apiBaseUrl}\n\nPages: ${pagesUrls.join(', ')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv.length === 3 ? process.argv[2]! : '';
  if (command === '--help') console.log(OPERATION_HELP);
  else {
    try {
      validateOperationInputs(command);
      runOperation(command).catch(error => { console.error(error); process.exitCode = 1; });
    } catch (error) {
      console.error((error as Error).message === OPERATION_USAGE ? OPERATION_HELP : (error as Error).message);
      process.exitCode = 2;
    }
  }
}
