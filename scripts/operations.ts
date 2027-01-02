import { HOUR_MS } from '@av/contracts/time';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { manifestV5Schema, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, parseBoundedJson } from '@av/contracts';
import { getProduct, type Environment } from '@av/contracts/models';
import * as z from 'zod';
import { readBuildPlan, type BuildPlan } from '../apps/batch/src/parallel.js';
import { seriesWorkflowAuthority, workflowAuthority, type PublicationAuthority } from '../apps/batch/src/authority.js';
import type { Preflight, RecordedActivation } from '../apps/batch/src/publication.js';
import { readProducerSourceState } from '../apps/batch/src/identity.js';
import { readLocalFile } from '../apps/batch/src/local-file.js';
import { assertBuildBucketLock, r2ShardStorage, r2Storage, sealShardCredentials, type ObjectStorage } from '../apps/batch/src/storage.js';
import { confirmActivation } from './activation-confirm.js';
import { ANALYTICS_ENV } from './analytics.js';
import { probeCandidate } from './candidate-probe.js';
import { assertCurrentMain, downloadForecastArtifact, isCurrentMain, servesRevision, SUPERSEDED, finalizeAndPublish, planForecast, prepareForecastTerrain, resumePublication, runForecastShard } from './publication-workflow.js';
import { uploadForecastControlPlan } from './forecast-control.js';
import { apiHealth, availableModels, htmlAssetPaths, MAX_ASSET_BYTES, mcpOrigin, moduleAssetPaths, pageApiOrigin, readResponseBytes, retryProbe, runPool, verifyApiDeployment, verifyMcpDeployment, verifyPublishedForecast, verifyWorkerReadiness, watchPagesAssets, type RetryOptions } from './smoke-api.js';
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
const workerVersionSchema = z.object({
  id: z.string(),
  resources: z.object({ bindings: z.array(z.object({ type: z.string(), name: z.string().optional(), text: z.string().optional() })) })
});
const pagesDeployment = z.object({
  id: z.string().regex(/^[\w-]+$/), environment: z.string(),
  deployment_trigger: z.object({ metadata: z.object({ commit_message: z.string().optional() }) }),
  latest_stage: z.object({ status: z.string() })
});
const pagesProjectSchema = z.object({ success: z.literal(true), result: z.object({
  name: z.string(), production_branch: z.string(), subdomain: z.string(),
  canonical_deployment: pagesDeployment.nullable(), latest_deployment: pagesDeployment.nullish()
}) });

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

function workerOrigin(url: URL, workerName: string) {
  if (url.hostname.endsWith('.workers.dev') && !url.hostname.startsWith(`${workerName}.`)) throw new Error(`API_BASE_URL must name Worker ${workerName}`);
  return url.origin;
}

export function validateCiEnvironment(env: NodeJS.ProcessEnv, config = loadWranglerConfig()): CiEnvironment {
  const { TARGET_ENV: targetEnv, CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: apiToken, PAGES_PROJECT_NAME: pagesProjectName, API_BASE_URL: url }
    = parseWorkflowEnv(['TARGET_ENV', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'PAGES_PROJECT_NAME', 'API_BASE_URL'], env);
  return { targetEnv, accountId, apiToken, pagesProjectName, apiBaseUrl: workerOrigin(url, config[targetEnv].name) };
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

async function pagesRequest(env: CiEnvironment, fetchImpl: typeof fetch, rollback?: string) {
  const path = rollback ? `/deployments/${encodeURIComponent(rollback)}/rollback` : '';
  const response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${env.accountId}/pages/projects/${env.pagesProjectName}${path}`, {
    method: rollback ? 'POST' : 'GET', redirect: 'error', headers: { authorization: `Bearer ${env.apiToken}` }, signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Pages project returned status ${response.status}`); }
  return JSON.parse(new TextDecoder().decode(await readResponseBytes(response))) as unknown;
}

/** Read the active production deployment. A preview can be newer. */
export async function verifyPagesProduction(env: CiEnvironment, fetchImpl: typeof fetch = fetch) {
  const body = pagesProjectSchema.safeParse(await pagesRequest(env, fetchImpl));
  const project = body.data?.result;
  if (!project || project.name !== env.pagesProjectName || project.production_branch !== 'main' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pages\.dev$/.test(project.subdomain)) throw new Error('Pages project must match the configured name, main branch and canonical pages.dev hostname');
  const active = project.canonical_deployment, latest = project.latest_deployment;
  if (active && active.environment !== 'production') throw new Error('Invalid canonical Pages deployment');
  return {
    url: `https://${project.subdomain}`, id: active?.id ?? null, revision: active?.deployment_trigger.metadata.commit_message,
    latest: latest?.environment === 'production' ? {
      id: latest.id, status: latest.latest_stage.status, revision: latest.deployment_trigger.metadata.commit_message
    } : undefined
  };
}

const PRODUCTION_PAGES_URL = 'https://www.windmark.app';
/** `apps/tiles/wrangler.json` routes each environment to its custom domain. */
const TILES_URLS: Record<Environment, string> = { production: 'https://tiles.windmark.app', staging: 'https://tiles-staging.windmark.app' };

export { mcpOrigin };
/** Where the satellite tile Worker answers. */
export function tilesOrigin(targetEnv: Environment): string { return TILES_URLS[targetEnv]; }

const TILES_SECRET_KEYS = [
  'MAPBOX_ACCESS_TOKEN', 'MAPTILER_API_KEY', 'LINZ_API_KEY', 'CDSE_WMTS_INSTANCE_ID',
  'SATELLITE_CONFIG', 'SATELLITE_API_KEY', 'SATELLITE_SEASONAL_KEY'
] as const;

/** @internal Stages non-empty `@av/tiles` GitHub secrets into a private JSON `--secrets-file` and strips them from child env. */
export async function withTilesSecrets<T>(
  env: NodeJS.ProcessEnv,
  runWith: (extraArgs: string[], childEnv: NodeJS.ProcessEnv) => Promise<T>
): Promise<T> {
  const secrets: Record<string, string> = {};
  const childEnv: NodeJS.ProcessEnv = { ...env };
  for (const key of TILES_SECRET_KEYS) {
    const value = env[key]?.trim();
    if (value) secrets[key] = value;
    delete childEnv[key];
  }
  if (Object.keys(secrets).length === 0) return runWith([], childEnv);
  const dir = mkdtempSync(join(tmpdir(), 'av-tiles-'));
  const file = join(dir, 'secrets.json');
  try {
    writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
    return await runWith(['--secrets-file', file], childEnv);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** `/v1/` is v1 once v2 is in front; before that it redirects to `/`. */
export const PAGES_VERIFICATION_PATHS = ['/', '/launches', '/v1/', '/v2/'] as const;
/** Cloudflare Pages per-deployment file limit (https://developers.cloudflare.com/pages/platform/limits/#files). */
export const PAGES_MAX_FILES = 20_000;
/** Number of prior releases whose hashed `/assets/*` files are copied into the new Pages upload. */
export const RETAINED_ASSET_RELEASES = 3;
/** Root-level manifest (outside `/assets/`, so not served immutable) tracking retained hashed assets by release. */
export const ASSETS_MANIFEST_PATH = 'assets-manifest.json';
/** Preview branch used to upload content-hashed files into the Pages project before promoting `main`. */
const PAGES_PREWARM_BRANCH = 'prewarm';
const ASSET_CONCURRENCY = 16;
const HASHED_ASSET_RE = /^(?!.*\.\.)[A-Za-z0-9._-]+\.(?:js|css|wasm|woff2?|png|svg|webp)$/;

const assetManifestSchema = z.object({
  releases: z.array(z.object({
    revision: z.string().min(1),
    assets: z.array(z.string().regex(HASHED_ASSET_RE))
  }))
});

function parseJsonOrNull(text: string): unknown {
  try { return JSON.parse(text); }
  catch { return null; }
}

async function countFiles(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    total += entry.isDirectory() ? await countFiles(join(dir, entry.name)) : 1;
  }
  return total;
}

/** Extracts the deployment-specific preview URL printed by `wrangler pages deploy`. */
export function parsePagesDeployUrl(output: string, pagesUrl: string): string | null {
  const host = new URL(pagesUrl).hostname.replaceAll('.', '\\.');
  return new RegExp(`https://[a-z0-9-]+\\.${host}\\b`, 'i').exec(output)?.[0] ?? null;
}

async function discoverLiveAssets(liveOrigin: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<{ revision: string | null; assets: string[] }> {
  const seen = new Set<string>();
  let revision: string | null = null;
  let wave: string[] = [];
  for (const path of PAGES_VERIFICATION_PATHS) {
    const response = await fetchImpl(new URL(path, liveOrigin), {
      cache: 'no-store',
      headers: { accept: 'text/html' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) { await response.body?.cancel(); continue; }
    const html = new TextDecoder().decode(await readResponseBytes(response));
    revision ??= /name="build-deployment" content="([^"]+)"/.exec(html)?.[1] ?? null;
    for (const assetPath of htmlAssetPaths(html)) {
      const name = assetPath.slice('/assets/'.length);
      if (HASHED_ASSET_RE.test(name) && !seen.has(name)) {
        seen.add(name);
        wave.push(name);
      }
    }
  }
  const precache = await fetchImpl(new URL('/v2/precache.json', liveOrigin), {
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  }).catch(() => null);
  if (precache) {
    if (precache.ok && !precache.headers.get('content-type')?.includes('text/html')) {
      const parsed = z.object({ urls: z.array(z.string()) }).safeParse(
        parseJsonOrNull(new TextDecoder().decode(await readResponseBytes(precache)))
      );
      if (parsed.success) {
        for (const url of parsed.data.urls) {
          if (!url.startsWith('/assets/')) continue;
          const name = url.slice('/assets/'.length);
          if (HASHED_ASSET_RE.test(name) && !seen.has(name)) {
            seen.add(name);
            wave.push(name);
          }
        }
      }
    } else {
      await precache.body?.cancel();
    }
  }
  while (wave.length > 0) {
    const jsWave = wave.filter(name => name.endsWith('.js'));
    const next: string[] = [];
    await runPool(jsWave, ASSET_CONCURRENCY, async name => {
      const response = await fetchImpl(new URL(`/assets/${name}`, liveOrigin), { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok || response.headers.get('content-type')?.includes('text/html') || !response.body) {
        await response.body?.cancel();
        return;
      }
      const js = new TextDecoder().decode(await readResponseBytes(response, MAX_ASSET_BYTES));
      for (const depPath of moduleAssetPaths(js)) {
        const dep = depPath.slice('/assets/'.length);
        if (HASHED_ASSET_RE.test(dep) && !seen.has(dep)) {
          seen.add(dep);
          next.push(dep);
        }
      }
    });
    wave = next;
  }
  return { revision, assets: [...seen].sort() };
}

async function readLiveAssetReleases(
  liveOrigin: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<Array<{ revision: string; assets: string[] }>> {
  const response = await fetchImpl(new URL(`/${ASSETS_MANIFEST_PATH}`, liveOrigin), {
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.ok && !response.headers.get('content-type')?.includes('text/html')) {
    const parsed = assetManifestSchema.safeParse(
      parseJsonOrNull(new TextDecoder().decode(await readResponseBytes(response)))
    );
    if (parsed.success) return parsed.data.releases;
  } else {
    await response.body?.cancel();
  }
  const live = await discoverLiveAssets(liveOrigin, fetchImpl, timeoutMs);
  return live.assets.length > 0 ? [{ revision: live.revision ?? 'live', assets: live.assets }] : [];
}

/**
 * Copies hashed `/assets/*` files from recent live releases into `distDir/assets` so pages still open or cached keep
 * loading across a deploy, drops releases older than `maxPriorReleases` or over `maxPagesFiles`, and writes
 * `assets-manifest.json` at the root of `distDir`.
 */
export async function stageRetainedAssets(options: {
  distDir: string;
  revision: string;
  liveOrigin: string | null;
  fetchImpl?: typeof fetch;
  maxPriorReleases?: number;
  maxPagesFiles?: number;
  timeoutMs?: number;
  tolerateFetchError?: boolean;
}): Promise<{ baseFiles: number; copied: number; totalFiles: number; retainedReleases: number }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxPriorReleases = options.maxPriorReleases ?? RETAINED_ASSET_RELEASES;
  const maxPagesFiles = options.maxPagesFiles ?? PAGES_MAX_FILES;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const assetsDir = join(options.distDir, 'assets');
  await mkdir(assetsDir, { recursive: true });
  const currentAssets = (await readdir(assetsDir)).filter(name => HASHED_ASSET_RE.test(name)).sort();
  const currentSet = new Set(currentAssets);
  const manifestPath = join(options.distDir, ASSETS_MANIFEST_PATH);
  const manifestDelta = existsSync(manifestPath) ? 0 : 1;
  const baseFiles = await countFiles(options.distDir);
  if (baseFiles + manifestDelta > maxPagesFiles) {
    throw new Error(`Pages deployment has ${baseFiles + manifestDelta} files, exceeding the ${maxPagesFiles}-file limit`);
  }

  let priorReleases: Array<{ revision: string; assets: string[] }> = [];
  if (options.liveOrigin && maxPriorReleases > 0) {
    try {
      priorReleases = (await readLiveAssetReleases(options.liveOrigin, fetchImpl, timeoutMs))
        .filter(release => release.revision !== options.revision)
        .slice(0, maxPriorReleases);
    } catch (error) {
      if (!options.tolerateFetchError) throw error;
      console.warn(`Deployment: could not read live assets to retain (${String(error)}); continuing with current release only`);
    }
  }

  const remainingBudget = maxPagesFiles - baseFiles - manifestDelta;
  const planned = new Set<string>();
  const selectedReleases: Array<{ revision: string; assets: string[] }> = [];
  for (const release of priorReleases) {
    const needed = release.assets.filter(name => !currentSet.has(name) && !planned.has(name));
    if (planned.size + needed.length > remainingBudget) {
      console.warn(`Deployment: dropping retained assets from ${release.revision} to stay within the ${maxPagesFiles}-file Pages limit`);
      break;
    }
    for (const name of needed) planned.add(name);
    selectedReleases.push(release);
  }

  const copied = new Set<string>();
  if (options.liveOrigin && planned.size > 0) {
    const origin = options.liveOrigin;
    await runPool([...planned], ASSET_CONCURRENCY, async name => {
      try {
        const response = await fetchImpl(new URL(`/assets/${name}`, origin), { signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
          await response.body?.cancel();
          console.warn(`Deployment: skipped missing prior asset /assets/${name} (status ${response.status})`);
          return;
        }
        const bytes = await readResponseBytes(response, MAX_ASSET_BYTES);
        await writeFile(join(assetsDir, name), bytes);
        copied.add(name);
      } catch (error) {
        console.warn(`Deployment: skipped prior asset /assets/${name} (${String(error)})`);
      }
    });
  }

  const keptReleases = selectedReleases
    .map(release => ({
      revision: release.revision,
      assets: release.assets.filter(name => currentSet.has(name) || copied.has(name))
    }))
    .filter(release => release.assets.length > 0);

  await writeFile(manifestPath, JSON.stringify({
    releases: [{ revision: options.revision, assets: currentAssets }, ...keptReleases]
  }));

  return {
    baseFiles,
    copied: copied.size,
    totalFiles: baseFiles + copied.size + manifestDelta,
    retainedReleases: keptReleases.length
  };
}

/** Environment for building the Pages front ends; enables Cloudflare Web Analytics only on production. */
export function pagesBuildEnv(
  targetEnv: Environment,
  apiBaseUrl: string,
  deploymentId: string,
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, AV_API_BASE: apiBaseUrl, VITE_BUILD_REVISION: deploymentId };
  if (targetEnv === 'production') env[ANALYTICS_ENV] = '1';
  else delete env[ANALYTICS_ENV];
  return env;
}

/** The dev API both apps fall back to when `AV_API_BASE` is unset (v2 main.ts, v1 app/services.ts), as `http:` or `ws:` URLs. */
const LOCAL_API = '//localhost:8787';

/**
 * Refuse a built site that still calls the local dev API, so a build that lost `apiBase` (its `AV_API_BASE`) is not served. Source maps are
 * skipped, since their `sourcesContent` keeps the fallback literal.
 */
export async function assertNoLocalApi(siteDir: string, apiBase: string | undefined): Promise<void> {
  const found: string[] = [];
  for (const entry of await readdir(siteDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith('.map')) continue;
    const file = join(entry.parentPath, entry.name), text = readFileSync(file, 'latin1'), at = text.indexOf(LOCAL_API);
    if (at >= 0) found.push(`${relative(siteDir, file)}: ${JSON.stringify(text.slice(Math.max(0, at - 40), at + 40))}`);
  }
  if (found.length) throw new Error(`The site calls localhost:8787 (built with AV_API_BASE=${apiBase ?? 'unset'}). Usually a sub-build lost AV_API_BASE; otherwise a dependency carries the literal.\n${found.sort().slice(0, 10).join('\n')}${found.length > 10 ? `\n…and ${found.length - 10} more` : ''}`);
}

/** The Pages origins a deploy verifies after publishing: the canonical pages.dev host, plus the custom domain on production. */
export function pagesVerificationUrls(targetEnv: Environment, pagesUrl: string): string[] {
  return targetEnv === 'production' ? [pagesUrl, PRODUCTION_PAGES_URL] : [pagesUrl];
}

export function deploymentMarker(expectedDeploymentId: string): string {
  if (!/^[0-9a-f]{40}-\d{1,20}-\d{1,10}$/i.test(expectedDeploymentId)) throw new Error('EXPECTED_DEPLOYMENT_ID must be a commit SHA, run ID and run attempt');
  return `name="build-deployment" content="${expectedDeploymentId}"`;
}

/** Read the live Pages revision marker and the API origin its CSP was built with. */
export async function readPriorPage(
  origin: string,
  fallbackApi: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ revision: string; apiBaseUrl: string }> {
  const response = await fetchImpl(origin, { cache: 'no-store', signal: AbortSignal.timeout(30_000) });
  const marker = /name="build-deployment" content="([^"]+)"/.exec(new TextDecoder().decode(await readResponseBytes(response)))?.[1];
  if (!response.ok || !marker) throw new Error('Missing prior Pages revision');
  deploymentMarker(marker);
  return { revision: marker, apiBaseUrl: pageApiOrigin(response.headers.get('content-security-policy')) ?? fallbackApi };
}
export async function verifyPagesRevision(options: RetryOptions & {
  url: string; expectedDeploymentId: string; apiBaseUrl: string; fetchImpl?: typeof fetch; timeoutMs?: number;
}): Promise<void> {
  const marker = deploymentMarker(options.expectedDeploymentId);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 30_000;
  await retryProbe('Pages revision', async () => {
    const response = await fetchImpl(options.url, { cache: 'no-store', headers: { accept: 'text/html' }, signal: AbortSignal.timeout(timeoutMs) });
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
    const initialAssets = htmlAssetPaths(html);
    if (!initialAssets.some(path => path.endsWith('.js'))) throw new Error('served HTML references no /assets/*.js bundle');
    const seen = new Set(initialAssets);
    let wave = initialAssets;
    while (wave.length > 0) {
      const next: string[] = [];
      await runPool(wave, ASSET_CONCURRENCY, async path => {
        const isJs = path.endsWith('.js');
        const asset = await fetchImpl(new URL(path, options.url), {
          method: isJs ? 'GET' : 'HEAD',
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!asset.ok || asset.headers.get('content-type')?.includes('text/html')) {
          await asset.body?.cancel();
          throw new Error(`asset ${path} status ${asset.status}`);
        }
        if (!asset.headers.get('cache-control')?.includes('immutable')) {
          await asset.body?.cancel();
          throw new Error('hashed assets are not served immutable');
        }
        if (!isJs || !asset.body) { await asset.body?.cancel(); return; }
        const js = new TextDecoder().decode(await readResponseBytes(asset, MAX_ASSET_BYTES));
        for (const dep of moduleAssetPaths(js)) {
          if (!seen.has(dep)) {
            seen.add(dep);
            next.push(dep);
          }
        }
      });
      wave = next;
    }
  }, options);
}

/** Checks that `${url}/tiles.json` serves a valid non-empty airspace tile index (not 404 or HTML fallback). */
export async function isAirspaceLive(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 30_000): Promise<boolean> {
  const tilesUrl = `${url.replace(/\/+$/, '')}/tiles.json`;
  try {
    const response = await fetchImpl(tilesUrl, { cache: 'no-store', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 200 || response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel();
      return false;
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(await readResponseBytes(response, 512 * 1024)));
    return Array.isArray(parsed) && parsed.length > 0 && parsed.every(key => typeof key === 'number' && Number.isInteger(key) && key >= 0 && key < 16384);
  } catch {
    return false;
  }
}

/** Wrangler's text for a Worker with no deployment yet, or one not created yet (Cloudflare error 10007). */
const FIRST_DEPLOY = /has no deployments|\[code: 10007\]|does not exist on your account/;

// The JSON starts a line. A pnpm warning before it can carry braces mid-line.
function wranglerJson(output: string): unknown {
  const start = output.search(/^\{/m);
  try { return start < 0 ? null : JSON.parse(output.slice(start)); }
  catch { return null; }
}

/**
 * The live Worker from `wrangler deployments status --json`: the version taking all traffic, a first deploy when the
 * Worker has none or does not exist yet, else unknown (split traffic or unreadable output).
 */
export function liveWorker(output: string): LiveWorker {
  if (FIRST_DEPLOY.test(output)) return 'first-deploy';
  const versions = workerDeploymentSchema.safeParse(wranglerJson(output)).data?.versions;
  return versions?.length === 1 && versions[0]!.percentage === 100 ? { version: versions[0]!.version_id } : 'unknown';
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

/**
 * Deploys the MCP Worker like the API (`deployApi`). Pilots never reach it through the app, so a failure (a check that
 * rolled back, a failed rollback, a first deploy with nothing to roll back to, no live version read) warns, sets the
 * `mcp_failed` step output the deploy workflow files an issue from, and leaves the release green. `wrangler deploy` can
 * fail after the new version is live (a custom domain it could not attach), so a failed deploy is still checked, then
 * rolled back to the version live before it and counted as failed; success sets `mcp_deployed`.
 */
export async function deployMcp(environment: Environment, steps: Omit<ApiDeploySteps, 'available'>): Promise<boolean> {
  let deployError: unknown = null, previous: string | null = null;
  const output = (line: string) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`); };
  try {
    await deployApi(environment, {
      ...steps,
      available: async () => new Map(),
      live: async () => { const live = await steps.live(); previous = typeof live === 'object' ? live.version : null; return live; },
      deploy: () => steps.deploy().catch(async (error: unknown) => {
        // Failed before going live (a build or sign-in error, also when the status read fails the same way): the
        // version live before, or none on a first deploy, is still live, so there is nothing to check or roll back.
        const live = await steps.live().catch(() => 'unknown' as const);
        if (typeof live === 'object' ? live.version === previous : true) throw error;
        deployError = error;
      })
    });
    if (deployError) {
      const failed = deployError;
      if (previous) {
        const version = previous;
        await steps.rollback(version).catch((rollbackError: unknown) => {
          throw new AggregateError([failed, rollbackError], `Deploy failed (${String(failed)}) and the rollback to ${version} failed (${String(rollbackError)})`);
        });
      }
      throw failed;
    }
    output('mcp_deployed=true');
    return true;
  } catch (error) {
    // A failed rollback outranks the deploy error that led to it.
    const cause = error instanceof AggregateError ? error : deployError ?? error;
    const message = ((cause instanceof Error ? cause.message : String(cause)) || 'unknown error').replaceAll(/[\r\n]+/g, ' ');
    console.log(`::warning title=MCP Worker deploy failed::${message.replaceAll('%', '%25')}`);
    output(`mcp_failed=${[...message].slice(0, 500).join('')}`);
    return false;
  }
}

function parseWorkerVersion(output: string, expectedId: string) {
  const version = workerVersionSchema.safeParse(wranglerJson(output)).data;
  return version?.id === expectedId ? version : null;
}

function plainTextBinding(version: z.infer<typeof workerVersionSchema>, name: string): string | undefined {
  const bindings = version.resources.bindings.filter(binding => binding.name === name);
  return bindings.length === 1 && bindings[0]!.type === 'plain_text' ? bindings[0]!.text : undefined;
}

/**
 * `AV_API_CODE`: the digest of what `wrangler deploy --outdir` wrote to `bundleDir`, with the Worker's config, Wrangler's
 * version and the airspace binding. Source maps and the README name their build's paths, so they stay out.
 */
export async function apiCode(bundleDir: string, config: string, wranglerVersion: string, airspaceUrl = ''): Promise<string> {
  const hash = createHash('sha256').update(JSON.stringify([config, wranglerVersion, airspaceUrl]));
  const files = (await readdir(bundleDir, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && !entry.name.endsWith('.map') && entry.name !== 'README.md')
    .map(entry => join(entry.parentPath, entry.name)).sort();
  for (const file of files) hash.update(`\0${file.slice(bundleDir.length)}\0`).update(readFileSync(file));
  return hash.digest('hex');
}

/** The newest version in `wrangler versions list --json` output, which prints an array after its banner. */
export function newestVersion(output: string): string | undefined {
  const start = output.search(/^\[/m);
  const versions = z.array(z.object({ id: z.string(), metadata: z.object({ created_on: z.string() }) })).parse(JSON.parse(output.slice(start)));
  return versions.reduce<(typeof versions)[number] | undefined>((newest, version) =>
    !newest || version.metadata.created_on > newest.metadata.created_on ? version : newest, undefined)?.id;
}

type Pages = Awaited<ReturnType<typeof verifyPagesProduction>>;

interface PairSteps extends Omit<ApiDeploySteps, 'deploy'> {
  /** Skip pre-deploy checks against the live API and app (manual repair deploy). */
  repair?: boolean;
  deploy(airspaceUrl?: string): Promise<string>;
  /**
   * The digest of what the Worker would deploy with `airspaceUrl` (`AV_API_CODE`). A live version with the same one is kept,
   * so its Workers Cache partition stays warm (#2529).
   */
  code?(airspaceUrl?: string): Promise<string>;
  /** The newest uploaded Worker version. */
  latestVersion?(): Promise<string | undefined>;
  /** Target `AV_AIRSPACE_URL` for this release; deferred until Pages serves it live. */
  airspaceUrl?: string;
  /** Checks whether `${url}/tiles.json` is already live on Pages. */
  airspaceReady?(url: string): Promise<boolean>;
  pages(): Promise<Pages>;
  revision(): Promise<string>;
  workerVersion(version: string): Promise<string>;
  compatible(revision: string, local: boolean): Promise<void>;
  /** Upload the built Pages files to a preview branch before promoting production. */
  stagePages?(): Promise<void>;
  /** Polls live Pages assets through promotion until aborted. */
  watchPages?(signal: AbortSignal): Promise<void>;
  promote(): Promise<void>;
  verifyPages(revision: string): Promise<void>;
  restore(id: string): Promise<void>;
  superseded(): Promise<boolean>;
  report(stage: string, pages: string | null, worker: LiveWorker, revision?: string): void;
  retry?: RetryOptions;
}

/** A release owns both writes until a different version or production deployment appears. */
export async function deployPair(environment: Environment, revision: string, steps: PairSteps): Promise<boolean> {
  const repair = Boolean(steps.repair);
  const prior = await steps.pages(), worker = await steps.live();
  const old = prior.id && !repair ? await steps.revision() : undefined;
  let oldShellHealthy = Boolean(old);
  steps.report('before', prior.id, worker, old);
  const skipped = new Error('Deployment superseded');
  const replaced = new Error('Deployment ownership changed');
  let candidate: string | undefined, pagesId: string | undefined;
  const sameWorker = (a: LiveWorker, b: LiveWorker) =>
    typeof a === 'object' ? typeof b === 'object' && a.version === b.version : a === b;
  const newerWorker = (live: LiveWorker, expected: LiveWorker) =>
    typeof live === 'object' && !sameWorker(live, expected) && (typeof worker !== 'object' || live.version !== worker.version);
  const newerPages = (current: Pages, expected: string | null) =>
    current.id !== null && current.id !== expected && current.id !== prior.id;
  const pendingPages = (current: Pages) =>
    Boolean(current.latest && !['failure', 'success', 'canceled'].includes(current.latest.status));
  const checkLive = async (id: string | null, version: LiveWorker) => {
    const live = await steps.live();
    const current = await steps.pages();
    if (pendingPages(current)) throw new Error('Pending Pages deployment');
    const workerMatch = sameWorker(version, live), pagesMatch = current.id === id;
    if (!workerMatch || !pagesMatch) {
      const onlyNewer = (workerMatch || newerWorker(live, version)) && (pagesMatch || newerPages(current, id));
      throw onlyNewer ? replaced : new Error('Deployment ownership changed');
    }
  };
  const owned = async (id: string | null, version: LiveWorker) => {
    if (await steps.superseded()) throw skipped;
    await checkLive(id, version);
  };
  const isReplaced = (error: unknown) =>
    error === replaced || (error instanceof AggregateError && error.errors.includes(replaced));
  const rollbackFrom = async (expectedVersion: string | undefined, targetVersion: string, checkCompatibility: boolean) => {
    if (!expectedVersion) throw new Error('Unknown candidate Worker');
    const live = await steps.live();
    if (!sameWorker({ version: expectedVersion }, live)) {
      throw newerWorker(live, { version: expectedVersion }) ? replaced : new Error('Deployment ownership changed');
    }
    await steps.rollback(targetVersion);
    await retryProbe('Restore Worker', async () => {
      const restored = await steps.live();
      if (typeof restored !== 'object' || restored.version !== targetVersion) throw new Error('Previous Worker is not active');
    }, steps.retry);
    if (checkCompatibility && old && oldShellHealthy && (await steps.pages()).id === prior.id) await steps.compatible(old, false);
  };
  const rollback = (version: string) => rollbackFrom(candidate, version, true);
  const deployWorkerVersion = async (
    expectedPagesId: string | null,
    fromWorker: LiveWorker,
    airspaceUrl: string | undefined,
    requireAirspaceBinding: boolean,
    checkSuperseded: boolean
  ): Promise<string> => {
    if (checkSuperseded) await owned(expectedPagesId, fromWorker);
    else await checkLive(expectedPagesId, fromWorker);
    try { return await steps.deploy(airspaceUrl); }
    catch (error) {
      // An edge can still serve our /healthz after a successor takes traffic. Check the version's own marker.
      const live = await steps.live();
      if (sameWorker(fromWorker, live)) throw error;
      if (typeof live !== 'object') throw new Error('Cannot confirm promoted Worker version', { cause: error });
      await retryProbe('Reconcile Worker', async () => {
        const version = parseWorkerVersion(await steps.workerVersion(live.version), live.version);
        const marker = version ? plainTextBinding(version, 'AV_DEPLOYMENT_ID') : undefined;
        const airspace = version ? plainTextBinding(version, 'AV_AIRSPACE_URL') : undefined;
        if (!version || marker !== revision || (requireAirspaceBinding && airspace !== airspaceUrl)) {
          throw new Error('Cannot confirm Worker deployment marker', { cause: error });
        }
      }, steps.retry);
      await checkLive(expectedPagesId, live);
      console.warn(`Deployment: confirmed Worker version ${live.version} after ambiguous Wrangler output`);
      return live.version;
    }
  };
  const readCandidate = async (reconcile = false) => {
    const current = await steps.pages();
    const latest = current.latest;
    if (reconcile && current.id === prior.id && latest?.status === 'failure' && latest.revision === revision
      && latest.id !== prior.latest?.id) return;
    if (!current.id || current.id === prior.id || current.revision !== revision) {
      throw new Error('Cannot confirm candidate Pages deployment');
    }
    pagesId = current.id;
  };
  const recover = async (attempted: boolean) => {
    if (!candidate) throw new Error('Unknown candidate Worker');
    if (attempted && !pagesId) {
      // Wrangler can time out while promotion is still running. Wait for a terminal result.
      await retryProbe('Reconcile Pages', () => readCandidate(true), steps.retry);
    }
    if (pagesId) {
      if (!prior.id) throw new Error('First Pages deploy has no recovery target');
      const current = await steps.pages();
      if (pendingPages(current)) throw new Error('Pending Pages deployment');
      if (current.id !== pagesId) {
        throw newerPages(current, pagesId) ? replaced : new Error('Deployment ownership changed');
      }
      try { await steps.restore(prior.id); }
      catch (failure) { console.warn('Pages rollback needs reconciliation', failure); }
      await retryProbe('Restore Pages', async () => {
        if ((await steps.pages()).id !== prior.id) throw new Error('Previous Pages deployment is not active');
      }, steps.retry);
      if (old) await steps.verifyPages(old);
    }
    if (typeof worker === 'object' && candidate !== worker.version) await rollback(worker.version);
  };
  try {
    if (!repair && typeof worker === 'object') {
      await steps.compatible(revision, true);
      if (old) {
        try { await steps.compatible(old, false); }
        catch (error) {
          oldShellHealthy = false;
          console.warn(`Deployment: live app failed its pre-deploy check (${String(error)}); skipping old-shell compatibility checks`);
        }
      }
    }
    const targetAirspace = steps.airspaceUrl;
    const airspaceLiveBefore = targetAirspace
      ? (steps.airspaceReady ? await steps.airspaceReady(targetAirspace) : false)
      : true;
    let initialAirspace: string | undefined = targetAirspace;
    if (!airspaceLiveBefore) {
      if (typeof worker === 'object') {
        const priorVersion = parseWorkerVersion(await steps.workerVersion(worker.version), worker.version);
        if (!priorVersion) throw new Error('Cannot read prior Worker bindings');
        initialAirspace = plainTextBinding(priorVersion, 'AV_AIRSPACE_URL');
      } else {
        initialAirspace = undefined;
      }
    }
    const needsAirspaceCutover = Boolean(targetAirspace && !airspaceLiveBefore && initialAirspace !== targetAirspace);
    const liveCode = async (version: string) => {
      // A Worker rolled back past a newer upload is replaced, so that `wrangler secret put` (the cache flush) works again.
      if (await steps.latestVersion?.() !== version) return undefined;
      const live = parseWorkerVersion(await steps.workerVersion(version), version);
      return live ? plainTextBinding(live, 'AV_API_CODE') : undefined;
    };
    const kept = !repair && typeof worker === 'object' && steps.code !== undefined
      && await liveCode(worker.version).catch((error: unknown) => { console.warn(`Deployment: live Worker code unread (${String(error)}); deploying`); }) === await steps.code(initialAirspace);
    if (kept) {
      await owned(prior.id, worker);
      candidate = worker.version;
      console.log(`::notice::Worker ${worker.version} already serves this code; kept`);
    } else await deployApi(environment, {
      ...steps,
      available: repair ? async () => new Map() : steps.available,
      live: async () => worker,
      rollback,
      deploy: async () => {
        candidate = await deployWorkerVersion(prior.id, worker, initialAirspace, false, true);
      }
    });
    if (!candidate) throw new Error('Unknown candidate Worker');
    let attempted = false;
    let cutoverStuck = false;
    try {
      if (old && oldShellHealthy) await steps.compatible(old, false);
      await checkLive(prior.id, { version: candidate });
      if (steps.stagePages) {
        await steps.stagePages();
        await checkLive(prior.id, { version: candidate });
      }
      const watchAbort = steps.watchPages ? new AbortController() : null;
      const watchDone = watchAbort ? steps.watchPages!(watchAbort.signal).catch(error => {
        console.warn(`Pages deploy watcher failed: ${String(error)}`);
      }) : null;
      try {
        attempted = true;
        await steps.promote();
        await retryProbe('Candidate Pages', readCandidate, steps.retry);
        await steps.verifyPages(revision);
      } finally {
        watchAbort?.abort();
        await watchDone;
      }
      if (targetAirspace && !airspaceLiveBefore && steps.airspaceReady) {
        await retryProbe('Airspace assets', async () => {
          if (!await steps.airspaceReady!(targetAirspace)) throw new Error('Airspace assets are not live');
        }, steps.retry);
      }
      if (needsAirspaceCutover) {
        const previousCandidate = candidate;
        let cutover: string | undefined;
        await deployApi(environment, {
          ...steps,
          live: async () => ({ version: previousCandidate }),
          rollback: async version => {
            try { await rollbackFrom(cutover, version, false); }
            catch (rollbackError) {
              if (!isReplaced(rollbackError)) cutoverStuck = true;
              throw rollbackError;
            }
          },
          deploy: async () => {
            try {
              cutover = await deployWorkerVersion(pagesId!, { version: previousCandidate }, targetAirspace, true, false);
            } catch (err) {
              const live = await steps.live().catch(() => 'unknown' as const);
              if (!sameWorker({ version: previousCandidate }, live) && !isReplaced(err)) cutoverStuck = true;
              throw err;
            }
          }
        });
        if (!cutover) throw new Error('Unknown candidate Worker');
        candidate = cutover;
      }
      await checkLive(pagesId!, { version: candidate });
      return true;
    } catch (error) {
      if (isReplaced(error) || cutoverStuck) throw error;
      try {
        await recover(attempted);
      } catch (recovery) {
        throw new AggregateError([error, recovery], `Release failed (${String(error)}), recovery unresolved (${String(recovery)})`);
      }
      throw error;
    }
  } catch (error) {
    if (error === skipped) return false;
    if (isReplaced(error)) {
      try { if (await steps.superseded()) return false; }
      catch { /* Preserve the original deployment error if superseded() throws. */ }
    }
    throw error;
  } finally {
    const [current, live] = await Promise.all([steps.pages().catch(() => null), steps.live().catch(() => 'unknown' as const)]);
    steps.report('after', current ? current.id : 'unknown', live, current?.revision);
  }
}

export function forecastPlanReport(plan: Pick<BuildPlan, 'model' | 'cycle' | 'groups'> | null, model: string) {
  if (!plan) return { shards: [], summary: `## ${model}\n\nThe selected cycle is already published; no batches needed.\n` };
  const shards = plan.groups.map((hours, id) => ({ id, hours: hours.map(hour => `f${String(hour).padStart(3, '0')}`).join(', ') }));
  const rows = plan.groups.map((hours, id) => `| ${id} | ${shards[id].hours} | ${hours.map(hour => new Date(Date.parse(plan.cycle) + hour * HOUR_MS).toISOString()).join(', ')} |`);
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
 * A push deploy of production that main has moved past still releases unless production already serves this commit or
 * a later one; then it ends green. deploy.yml's concurrency runs one deploy at a time and the newest push after it, so
 * a newer commit that fails its checks no longer strands this one, and production never moves back. A manual or
 * staging deploy of an old commit still fails. Production serves the later of the API's commit and the site's, which a
 * release that leaves the API as it was moves alone.
 */
async function superseded(): Promise<boolean> {
  if (await isCurrentMain()) return false;
  if (process.env.GITHUB_EVENT_NAME !== 'push' || process.env.TARGET_ENV !== 'production') throw new Error(SUPERSEDED);
  const cloud = validateCiEnvironment(process.env);
  const health = await apiHealth(new URL(cloud.apiBaseUrl), { retries: 2 });
  const api = commitOf(health.deploymentId);
  if (!api) throw new Error('Deployment: /healthz names no served commit, so a deploy that main moved past cannot tell if it is still needed');
  let served: string | undefined = await servesRevision(api) ? api : undefined;
  if (!served) {
    const site = commitOf(await readPriorPage(pagesOrigin(cloud.pagesProjectName), cloud.apiBaseUrl).then(page => page.revision, () => undefined));
    if (site && site !== api && await servesRevision(site)) served = site;
  }
  if (!served) return false;
  const note = `Deploy skipped: production already serves ${served}, which includes this commit`;
  console.log(`::notice::${note}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${note}\n`);
  return true;
}
/** The commit of a deployment ID (`{sha}-{run}-{attempt}`). */
const commitOf = (deploymentId?: string): string | undefined => /^([a-f0-9]{40})-/.exec(deploymentId ?? '')?.[1];
/** The site's canonical origin, which carries the release marker of every environment. */
const pagesOrigin = (project: string): string => `https://${project}.pages.dev`;

function rollbackCheck(store: ObjectStorage, authority: PublicationAuthority) {
  const { model, environment } = authority;
  if (!process.env.API_BASE_URL) {
    console.warn(JSON.stringify({ event: 'rollback-confirmation-skipped', model, reason: 'API_BASE_URL unset' }));
    return {};
  }
  const apiBaseUrl = workerOrigin(parseWorkflowEnv(['API_BASE_URL']).API_BASE_URL, loadWranglerConfig()[environment].name);
  return {
    preflight: (...[manifest, entry, digest, signal]: [...Parameters<Preflight>, AbortSignal]) =>
      probeCandidate({ store, authority, apiBaseUrl, signal }, { manifest, entry, digest }),
    confirmServing: async (recorded: RecordedActivation, signal: AbortSignal) => {
      const { buildId, cycle, seq } = recorded.activation;
      const { status, probeError, receiptWritten, receiptError } = await confirmActivation({
        store, environment, model, recorded, apiBaseUrl, signal,
        async probe() {
          const object = await store.get(`builds/${model}/${buildId}/manifest.json`, undefined, MAX_MANIFEST_BYTES, signal);
          if (!object) throw new Error('Rollback manifest missing');
          const manifest = manifestV5Schema.parse(parseBoundedJson(object.bytes, MAX_MANIFEST_JSON_TOKENS));
          if (manifest.model !== model || manifest.buildId !== buildId || manifest.cycle !== cycle) throw new Error('Rollback manifest does not match activation');
          await verifyPublishedForecast({ baseUrl: apiBaseUrl, manifest, signal });
        }
      });
      console.log(JSON.stringify({ event: 'rollback-confirmation', model, buildId, epoch: recorded.epoch, seq, status, receiptWritten, receiptError }));
      if (status === 'failed') throw probeError ?? new Error('Rollback serving check failed');
      if (status !== 'verified') console.log(`::warning::Rollback serving check ${status} for ${model} ${buildId}`);
      return status;
    }
  };
}

export async function runOperation(command: string): Promise<void> {
  validateOperationInputs(command);
  const run = () => parseWorkflowEnv(['GITHUB_SHA', 'GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']);
  // A new build runs on the commit the environment served when it started (forecast-model.yml); publication checks that the
  // deployed API reads it. Resume, deploy and maintenance need current main. The series copy and launch file change nothing published: each writes for the named build, or the pointer's latest.
  if (command === 'forecast-series' || command === 'launch-file' || command === 'xc-file') seriesWorkflowAuthority();
  else if (['forecast-terrain', 'forecast-plan', 'forecast-shard', 'forecast-xc'].includes(command) || command === 'forecast' && !process.env.RESUME_RUN_ID) workflowAuthority();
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
    if (!getProduct(plan.model)) throw new Error('Forecast shard requires a configured model');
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
      // `source` is the build's code commit, which resume matches against `recipe.sourceRevision`.
      const source = sourceRevision ?? (await readProducerSourceState()).revision;
      await writeFile('output/workflow.json', JSON.stringify({ runId, attempt: Number(attempt), model, environment: config.targetEnv, revision, source, artifactDownloadWallMs: Date.now() - downloadStarted }));
      if (sourceRevision) await resumePublication(sourceRevision, store);
      else await finalizeAndPublish(store);
    } else if (command === 'forecast-series') {
      const { writeWindSeries } = await import('../apps/batch/src/wind-series.js');
      const { SERIES_BUILD_ID: buildId } = parseWorkflowEnv(['SERIES_BUILD_ID']);
      const outcome = await writeWindSeries(store, model, buildId ? { buildId } : {});
      console.log(JSON.stringify(outcome));
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Series copy ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ''}: ${outcome.objects} objects, ${(outcome.bytes / 2 ** 30).toFixed(2)} GiB written, ${outcome.deleted} old objects removed\n`);
    } else if (command === 'launch-file') {
      const { writeLaunchFile } = await import('./launch-file.js');
      const { SERIES_BUILD_ID: buildId } = parseWorkflowEnv(['SERIES_BUILD_ID']), started = performance.now();
      const outcome = { ...await writeLaunchFile(store, model, { ...buildId && { buildId }, history: config.targetEnv === 'production' }), seconds: Math.round((performance.now() - started) / 1000), peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) };
      console.log(JSON.stringify(outcome));
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Launch file: \`${JSON.stringify(outcome)}\`\n`);
    } else if (command === 'xc-file' || command === 'forecast-xc') {
      const { writePlannedXcFile, writeXcFile } = await import('./xc-file.js');
      const started = performance.now();
      let written;
      if (command === 'forecast-xc') written = await writePlannedXcFile(store, model, 'output');
      else {
        const { SERIES_BUILD_ID: buildId } = parseWorkflowEnv(['SERIES_BUILD_ID']);
        written = await writeXcFile(store, model, buildId ? { buildId } : {});
      }
      const outcome = { ...written, seconds: Math.round((performance.now() - started) / 1000), peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) };
      console.log(JSON.stringify(outcome));
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `XC file: \`${JSON.stringify(outcome)}\`\n`);
    } else {
      const { maintenanceWorkflow } = await import('../apps/batch/src/maintenance.js');
      const { ACTION: action, BUILD_ID: buildId } = parseWorkflowEnv(['ACTION', 'BUILD_ID']);
      const authority = workflowAuthority();
      const { preflight, confirmServing } = action === 'rollback' ? rollbackCheck(store, authority) : {};
      const receipt = await maintenanceWorkflow({ action, model, buildId, authority, store, preflight, confirmServing });
      console.log(JSON.stringify(receipt));
      if (receipt.report && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, (await import('../apps/batch/src/storage-report.js')).storageSummary(receipt.report));
    }
    return;
  }
  const cloud = validateCiEnvironment(process.env);
  const { REPAIR: repair } = parseWorkflowEnv(['REPAIR']);
  if (repair && process.env.GITHUB_EVENT_NAME === 'push') throw new Error('Repair deploys must be started manually');
  const { GITHUB_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = run();
  const deploymentId = `${GITHUB_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`;
  deploymentMarker(deploymentId);
  await pnpm(['exec', 'vitest', 'run', '--project', 'unit', 'apps/api/test/retained-writers.test.ts', 'packages/contracts/src/descriptors.test.ts']);
  const pages = await verifyPagesProduction(cloud);
  const buildEnv = pagesBuildEnv(cloud.targetEnv, cloud.apiBaseUrl, deploymentId);
  await pnpm(['--filter', '@av/preview', 'build'], buildEnv);
  // Adds v2 (docs/swap.md).
  await pnpm(['fronts'], buildEnv);
  if (await superseded()) return;
  await assertNoLocalApi('apps/preview/dist', buildEnv.AV_API_BASE);
  const retained = await stageRetainedAssets({
    distDir: 'apps/preview/dist',
    revision: deploymentId,
    liveOrigin: pages.id ? pages.url : null,
    tolerateFetchError: repair
  });
  const retainedNote = `Pages upload: ${retained.totalFiles}/${PAGES_MAX_FILES} files (${retained.copied} retained from ${retained.retainedReleases} prior release(s))`;
  console.log(retainedNote);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${retainedNote}\n`);
  if (process.env.VITE_SATELLITE_TILES) {
    const tiles = (args: string[], capture = false, childEnv: NodeJS.ProcessEnv = process.env) =>
      pnpm(['--filter', '@av/tiles', 'exec', 'wrangler', ...args, '--env', cloud.targetEnv], childEnv, capture);
    const tilesUrl = tilesOrigin(cloud.targetEnv);
    await deployApi(cloud.targetEnv, {
      live: () => tiles(['deployments', 'status', '--json'], true).then(liveWorker, (error: unknown) => {
        if (FIRST_DEPLOY.test(String(error))) return 'first-deploy' as const;
        console.warn(`Tiles deployment: no live Worker version read (${String(error)})`);
        return 'unknown' as const;
      }),
      available: async () => new Map(),
      deploy: async () => {
        await withTilesSecrets(process.env, (secretArgs, childEnv) =>
          tiles(['deploy', '--var', `AV_DEPLOYMENT_ID:${deploymentId}`, ...secretArgs], false, childEnv));
      },
      verify: () => verifyWorkerReadiness({ url: `${tilesUrl}/healthz`, expectedDeploymentId: deploymentId, retries: 18, signal: AbortSignal.timeout(4 * 60_000) }),
      rollback: async version => {
        await tiles(['rollback', version, '-m', `${deploymentId} failed its deploy check`, '-y']);
        await verifyWorkerReadiness({ url: `${tilesUrl}/healthz` });
      }
    });
  }
  // Every wrangler call names the Worker by the same package, working directory and environment as the deploy.
  const wrangler = (args: string[], capture = false) => pnpm(['--filter', '@av/api', 'exec', 'wrangler', ...args, '--env', cloud.targetEnv], process.env, capture);
  const pagesUrls = pagesVerificationUrls(cloud.targetEnv, pages.url);
  const targetAirspaceUrl = process.env.VITE_AIRSPACE
    ? new URL(`/airspace/${process.env.VITE_AIRSPACE}`, pagesUrls.at(-1) ?? pages.url).href
    : undefined;
  let priorApiBaseUrl = cloud.apiBaseUrl;
  const codes = new Map<string, Promise<string>>();
  const code = (airspaceUrl = '') => {
    let digest = codes.get(airspaceUrl);
    if (!digest) {
      digest = (async () => {
        const out = mkdtempSync(join(tmpdir(), 'av-api-bundle-'));
        try {
          await wrangler(['deploy', '--dry-run', '--outdir', out]);
          const { version } = z.object({ version: z.string() }).parse(JSON.parse(readFileSync('apps/api/node_modules/wrangler/package.json', 'utf8')));
          return await apiCode(out, readFileSync('apps/api/wrangler.json', 'utf8'), version, airspaceUrl);
        } finally { rmSync(out, { recursive: true, force: true }); }
      })();
      codes.set(airspaceUrl, digest);
    }
    return digest;
  };
  const deployed = await deployPair(cloud.targetEnv, deploymentId, {
    repair,
    airspaceUrl: targetAirspaceUrl,
    airspaceReady: url => isAirspaceLive(url),
    pages: () => verifyPagesProduction(cloud),
    workerVersion: version => wrangler(['versions', 'view', version, '--json'], true),
    revision: async () => {
      const prior = await readPriorPage(pages.url, cloud.apiBaseUrl);
      priorApiBaseUrl = prior.apiBaseUrl;
      return prior.revision;
    },
    superseded,
    code,
    latestVersion: async () => newestVersion(await wrangler(['versions', 'list', '--json'], true)),
    compatible: async (revision, local) => {
      const { checkShell } = await import('./check-shell.js');
      await checkShell(pages.url, local ? cloud.apiBaseUrl : priorApiBaseUrl, revision, local);
    },
    stagePages: async () => {
      const output = await pnpm(['exec', 'wrangler', 'pages', 'deploy', 'apps/preview/dist', '--project-name', cloud.pagesProjectName,
        '--branch', PAGES_PREWARM_BRANCH, '--commit-hash', GITHUB_SHA, '--commit-message', deploymentId], process.env, true);
      const previewUrl = parsePagesDeployUrl(output, pages.url);
      if (!previewUrl) throw new Error('Missing preview URL in Wrangler pages deploy output');
      for (const path of PAGES_VERIFICATION_PATHS) {
        await verifyPagesRevision({ url: new URL(path, previewUrl).href, expectedDeploymentId: deploymentId, apiBaseUrl: cloud.apiBaseUrl });
      }
    },
    watchPages: pages.id ? async signal => {
      const result = await watchPagesAssets({ origins: pagesUrls, paths: ['/', '/v1/', '/v2/'], signal });
      const summary = JSON.stringify({ event: 'pages-deploy-watch', polls: result.polls, assetChecks: result.assetChecks, failures: result.failures.length });
      console.log(summary);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n    ${summary}\n`);
      if (result.failures.length > 0) {
        const sample = result.failures.slice(0, 5).map(item => `${item.status} ${item.url}`).join(', ');
        console.log(`::warning title=Pages deploy asset 404::${result.failures.length} asset failure(s) during promotion (${sample})`);
      }
    } : undefined,
    promote: async () => {
      await pnpm(['exec', 'wrangler', 'pages', 'deploy', 'apps/preview/dist', '--project-name', cloud.pagesProjectName,
        '--branch', 'main', '--commit-hash', GITHUB_SHA, '--commit-message', deploymentId]);
    },
    verifyPages: async revision => {
      const apiBaseUrl = revision === deploymentId ? cloud.apiBaseUrl : priorApiBaseUrl;
      for (const origin of pagesUrls) {
        for (const path of PAGES_VERIFICATION_PATHS) {
          await verifyPagesRevision({ url: new URL(path, origin).href, expectedDeploymentId: revision, apiBaseUrl });
        }
        if (revision === deploymentId && process.env.VITE_AIRSPACE) {
          const originAirspaceUrl = new URL(`/airspace/${process.env.VITE_AIRSPACE}`, origin).href;
          await retryProbe('Pages airspace', async () => {
            if (!await isAirspaceLive(originAirspaceUrl)) throw new Error(`${originAirspaceUrl}/tiles.json is not live`);
          });
        }
      }
    },
    restore: async id => {
      z.object({ success: z.literal(true) }).parse(await pagesRequest(cloud, fetch, id));
    },
    report: (stage, pages, worker, revision) => {
      const entry = JSON.stringify({ stage, target: cloud.targetEnv, pages, worker, revision });
      console.log(entry);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n    ${entry}\n`);
    },
    live: () => wrangler(['deployments', 'status', '--json'], true).then(liveWorker, (error: unknown) => {
      if (FIRST_DEPLOY.test(String(error))) return 'first-deploy' as const;
      console.warn(`Deployment: no live Worker version read (${String(error)})`);
      return 'unknown' as const;
    }),
    available: required => availableModels({ baseUrl: cloud.apiBaseUrl, required }),
    deploy: async airspaceUrl => {
      const output = await wrangler([
        'deploy', '--var', `AV_DEPLOYMENT_ID:${deploymentId}`, '--var', `AV_API_CODE:${await code(airspaceUrl)}`,
        ...(airspaceUrl ? ['--var', `AV_AIRSPACE_URL:${airspaceUrl}`] : [])
      ], true);
      const id = /Current Version ID:\s*([a-f\d-]{36})/i.exec(output)?.[1];
      if (!id) throw new Error('Missing Worker version in Wrangler output');
      return id;
    },
    verify: availableBefore => verifyApiDeployment({ baseUrl: cloud.apiBaseUrl, expectedDeploymentId: deploymentId, availableBefore }),
    rollback: async version => {
      await wrangler(['rollback', version, '-m', `${deploymentId} failed its deploy check`, '-y']);
      await verifyWorkerReadiness({ url: `${cloud.apiBaseUrl}/healthz` });
    }
  });
  if (!deployed) return;
  // deploy.yml's alert closes the deploy-failure issue only on a run that released and passed its `/healthz` check.
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'deployed=true\n');
  // The MCP Worker calls the API Worker just deployed and links to the app's public origin.
  const mcp = (args: string[], capture = false) => pnpm(['--filter', '@av/mcp', 'exec', 'wrangler', ...args, '--env', cloud.targetEnv], process.env, capture);
  const mcpUrl = mcpOrigin(cloud.targetEnv);
  const mcpDeployed = await deployMcp(cloud.targetEnv, {
    live: () => mcp(['deployments', 'status', '--json'], true).then(liveWorker, (error: unknown) => {
      if (FIRST_DEPLOY.test(String(error))) return 'first-deploy' as const;
      console.warn(`MCP deployment: no live Worker version read (${String(error)})`);
      return 'unknown' as const;
    }),
    deploy: async () => { await mcp(['deploy', '--var', `AV_DEPLOYMENT_ID:${deploymentId}`, '--var', `AV_APP_ORIGIN:${pagesUrls.at(-1)!}`, '--var', `AV_API_ORIGIN:${new URL(cloud.apiBaseUrl).origin}`]); },
    // Each of the two checks stops within 4 minutes, so a hung Worker or domain rolls back well inside the job's timeout.
    verify: () => verifyMcpDeployment({ origin: mcpUrl, expectedDeploymentId: deploymentId, retries: 6, signal: AbortSignal.timeout(4 * 60_000) }),
    rollback: async version => { await mcp(['rollback', version, '-m', `${deploymentId} failed its deploy check`, '-y']); }
  });
  const mcpLine = mcpDeployed ? `${mcpUrl}/mcp` : `${mcpUrl}/mcp (deploy failed)`;
  console.log(`Deployed ${cloud.targetEnv}: ${cloud.apiBaseUrl}, ${mcpLine} and ${pagesUrls.join(', ')}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Deployed ${cloud.targetEnv}\n\nAPI: ${cloud.apiBaseUrl}\n\nMCP: ${mcpLine}\n\nPages: ${pagesUrls.join(', ')}\n`);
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
