import { HOUR_MS } from '@av/contracts/time';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { DEFAULT_MODEL, getProduct, mapFrameCount, type Environment } from '@av/contracts/models';
import { DEFAULT_PROBE_TIMEOUT_MS, renderedFrames, type ClientManifestV5 } from '@av/contracts';
import { LAUNCH_ZOOM } from '@av/contracts/launch-file';
import { runRoot } from '@av/contracts/paths';
import { XC_OVERVIEW_ZOOM } from '@av/contracts/xc-file';
import type { ApiClientMetric } from '@av/client';
import { emptyLayersSchema } from '../apps/batch/src/summary.js';
import { mcpOrigin, probeApi, probeMcp, readResponseBytes, type ProbeReading } from './smoke-api.js';
import { monitoringEnvironment, selectWorkflowModels } from './workflow-models.js';

function forecastFindings(manifest: ClientManifestV5, now: number): string[] {
  const findings: string[] = [], product = getProduct(manifest.model);
  if (!product) return ['unknown-product: latest forecast model is not registered'];
  const cycleAgeHours = (now - Date.parse(manifest.cycle)) / HOUR_MS;
  const horizonHours = (Math.max(...renderedFrames(manifest).map(f => Date.parse(f.validTime))) - now) / HOUR_MS;
  if (cycleAgeHours > product.monitoring.maxCycleAgeHours) findings.push('upstream-lag: source cycle exceeds the admitted age');
  const daylightFiltered = product.capabilities.daylightFrames === 'regional-daylight';
  // Publication validates the selected frames; omitted night hours preserve source coverage.
  const coverageHours = daylightFiltered ? (product.mapEndHour ?? product.frameHours.at(-1)!) - cycleAgeHours : horizonHours;
  if (coverageHours < product.monitoring.minHorizonHours) findings.push(`shrinking-horizon: less than ${product.monitoring.minHorizonHours} hours of forecast remain`);
  if (horizonHours <= 0) findings.push('exhausted-horizon: no published forecast times remain');
  if (Date.parse(manifest.expiresAt) <= now) findings.push('expired-publication: retained build expired');
  const empty = emptyLayersSchema.safeParse(manifest.metrics.emptyLayers ?? {});
  if (!empty.success) findings.push('empty-layer: unreadable empty-layer counts in the manifest');
  else for (const [layer, count] of Object.entries(empty.data)) findings.push(`empty-layer: ${layer} has no data in ${count.empty} of ${count.frames} frames`);
  return findings;
}

/** Findings that do not fail the check: a configured point tail (the 7-day outlook) that the latest build lacks. */
function forecastWarnings(manifest: ClientManifestV5): string[] {
  const product = getProduct(manifest.model);
  if (!product || product.frameHours.length <= mapFrameCount(product) || renderedFrames(manifest).length < manifest.frames.length) return [];
  return ['outlook-missing: the latest build publishes no frames after the map prefix'];
}

const POST_PUBLISH_GRACE_MS = 2 * HOUR_MS;
const POST_PUBLISH_FILES = [
  { key: 'xc-missing', label: 'XC file', path: `xc/${XC_OVERVIEW_ZOOM}/0/0`, missing: 'xc-not-ready' },
  { key: 'launches-missing', label: 'launch file', path: `launches/${LAUNCH_ZOOM}/0/0`, missing: 'launches-not-ready' },
  { key: 'series-missing', label: 'series copy', path: 'series', missing: 'unknown-resource' }
] as const;

/** Warnings for post-publish files still missing more than 2 h after the build was created. */
async function postPublishWarnings(
  baseUrl: string,
  manifest: ClientManifestV5,
  now: number,
  options: { fetchImpl?: typeof fetch; environment?: Environment; signal?: AbortSignal }
): Promise<string[]> {
  if (now - Date.parse(manifest.createdAt) <= POST_PUBLISH_GRACE_MS) return [];
  const root = runRoot(baseUrl, { manifest }), request = options.fetchImpl ?? fetch;
  const environment = options.environment ?? 'production';
  const repair = `gh workflow run forecast-series.yml --ref main -f environment=${environment} -f model=${manifest.model} -f build-id=${manifest.buildId}`;
  const checked = await Promise.all(POST_PUBLISH_FILES.map(async file => {
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(DEFAULT_PROBE_TIMEOUT_MS)])
      : AbortSignal.timeout(DEFAULT_PROBE_TIMEOUT_MS);
    try {
      const response = await request(`${root}/${file.path}`, { cache: 'no-store', signal });
      if (response.status !== 404) { await response.body?.cancel().catch(() => {}); return undefined; }
      const body = await readResponseBytes(response, 16 * 1024);
      const problem = JSON.parse(new TextDecoder().decode(body)) as { title?: unknown };
      if (problem?.title === file.missing) return `${file.key}: ${manifest.model} build ${manifest.buildId} has no ${file.label}; run \`${repair}\``;
    } catch { /* Optional post-publish probes warn only; serving checks own failures. */ }
    return undefined;
  }));
  return checked.filter((warning): warning is string => warning !== undefined);
}

type ClientTotals = { count: number; retries: number; failed: number; maxElapsedMs: number };
/** Limits per check on the API client's requests, about twice the worst of 40 green runs (December 2026, #1955). */
const CLIENT_LIMITS = { repeatedRequests: 2, slowestMs: { catalog: 5_000, latest: 5_000, sample: 5_000, samples: 5_000, profile: 15_000 } } as const;

/** Faults a check survived by asking again, or answers too slow for a pilot. Names the route and value: a runner's bad link looks the same. */
function clientFindings(requests: Partial<Record<ApiClientMetric['route'], ClientTotals>>): string[] {
  const findings: string[] = [], entries = Object.entries(requests) as [ApiClientMetric['route'], ClientTotals][];
  for (const [route, totals] of entries) if (totals.failed) findings.push(`failed-request: ${route} failed ${totals.failed} of ${totals.count} requests`);
  const repeated = entries.filter(([, totals]) => totals.retries);
  const retries = repeated.reduce((sum, [, totals]) => sum + totals.retries, 0);
  if (retries > CLIENT_LIMITS.repeatedRequests) findings.push(`repeated-requests: ${retries} in one check (${repeated.map(([route, totals]) => `${route} ${totals.retries}`).join(', ')})`);
  for (const [route, totals] of entries) {
    const limit = (CLIENT_LIMITS.slowestMs as Partial<Record<ApiClientMetric['route'], number>>)[route];
    if (limit !== undefined && totals.maxElapsedMs > limit) findings.push(`slow-answer: ${route} took ${(totals.maxElapsedMs / 1000).toFixed(1)} s, limit ${limit / 1000} s${totals.retries ? ` (${totals.retries} repeated)` : ''}`);
  }
  return findings;
}

/** Check live serving integrity and configured forecast freshness. */
export async function monitor(
  baseUrl: string,
  model = DEFAULT_MODEL,
  signal?: AbortSignal,
  options?: { fetchImpl?: typeof fetch; environment?: Environment }
) {
  const findings: string[] = [], warnings: string[] = [], checkedAt = new Date().toISOString();
  const probes: Record<string, ProbeReading> = {};
  const clientRequests: Partial<Record<ApiClientMetric['route'], ClientTotals>> = {};
  let buildId: string | undefined, sourceRevision: string | undefined, manifest: ClientManifestV5 | undefined;
  try {
    if (!getProduct(model)) throw new Error('Unknown forecast model');
    manifest = await probeApi({ baseUrl, model, requireLive: false, signal, fetchImpl: options?.fetchImpl,
      observeProbe(route, reading) {
        const previous = probes[route];
        const success = (status: number) => status >= 200 && status < 300;
        if (!previous || (!success(previous.status) && success(reading.status))) probes[route] = reading;
      },
      observeClient({ route, attempts, outcome, elapsedMs }) {
        const totals = clientRequests[route] ??= { count: 0, retries: 0, failed: 0, maxElapsedMs: 0 };
        totals.count++;
        totals.retries += Math.max(0, attempts - 1);
        totals.failed += Number(outcome !== 'success');
        totals.maxElapsedMs = Math.max(totals.maxElapsedMs, Math.round(elapsedMs * 100) / 100);
      },
      observeManifest(observed) {
        buildId = observed.buildId; sourceRevision = observed.recipe.sourceRevision;
        findings.push(...forecastFindings(observed, Date.now()));
        warnings.push(...forecastWarnings(observed));
      }
    });
    // A probe that failed reports itself below; its requests would say it twice.
    findings.push(...clientFindings(clientRequests));
  } catch (error) { findings.push(signal?.aborted ? `timeout: no result in ${MODEL_TIMEOUT_MS / 60_000} min` : `serving-integrity: ${String(error)}`); }
  if (manifest && !signal?.aborted) {
    warnings.push(...await postPublishWarnings(baseUrl, manifest, Date.now(), { ...options, signal }));
  }
  return { version: 1, checkedAt, baseUrl, model, buildId, sourceRevision, healthy: findings.length === 0, findings, warnings, probes, clientRequests, runbook: 'docs/operations.md#check-a-failure' };
}

const MODEL_TIMEOUT_MS = 5 * 60_000;

/** Check live MCP serving and spend allowance via /healthz and one point call. */
export async function monitorMcp(origin: string, signal?: AbortSignal, options?: { fetchImpl?: typeof fetch; retries?: number }) {
  const baseUrl = origin.replace(/\/+$/, ''), findings: string[] = [], warnings: string[] = [], checkedAt = new Date().toISOString();
  try {
    await probeMcp({ origin: baseUrl, signal, fetchImpl: options?.fetchImpl, retries: options?.retries });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    findings.push(signal?.aborted ? `timeout: no result in ${MODEL_TIMEOUT_MS / 60_000} min` : message.startsWith('allowance-spent:') ? message : `mcp-serving: ${message}`);
  }
  return { version: 1, checkedAt, baseUrl, model: 'mcp', healthy: findings.length === 0, findings, warnings, runbook: 'docs/operations.md#check-a-failure' };
}

const STALE_FINDING_PREFIXES = ['upstream-lag:', 'shrinking-horizon:', 'exhausted-horizon:', 'expired-publication:'] as const;

function isStaleFinding(finding: string): boolean {
  return STALE_FINDING_PREFIXES.some(prefix => finding.startsWith(prefix));
}

/** Partition health results into serving failures and stale-model findings so a stale model does not page as a dead site. */
export function summarizeHealth(results: readonly { model: string; findings: readonly string[] }[]): { servingFailed: boolean; staleModels: string[] } {
  let servingFailed = false;
  const staleModels: string[] = [];
  for (const { model, findings } of results) {
    if (findings.some(finding => !isStaleFinding(finding))) servingFailed = true;
    if (findings.some(isStaleFinding)) staleModels.push(model);
  }
  staleModels.sort();
  return { servingFailed, staleModels };
}

async function record(name: string, result: { healthy: boolean; warnings: string[] }): Promise<void> {
  await writeFile(`output/health/${name}.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  // A GitHub Actions annotation keeps a warning visible on the run summary while the job stays green.
  for (const warning of result.warnings) console.log(`::warning title=${name}::${warning}`);
  if (!result.healthy) process.exitCode = 1;
}

async function main(baseUrl?: string): Promise<void> {
  const environment = monitoringEnvironment(), selection = process.env.MODEL ?? DEFAULT_MODEL;
  const results: { model: string; findings: string[] }[] = [];
  await mkdir('output/health', { recursive: true });
  if (selection !== 'mcp') {
    // `all` checks every model enrolled for TARGET_ENV; a named model is checked even when unenrolled.
    const models = selectWorkflowModels({ selection, kind: 'health', environment });
    for (let index = 0; index < models.length; index += 2) await Promise.all(models.slice(index, index + 2).map(async ({ model }) => {
      // Two probes keep eight five-minute deadlines inside the job's 30-minute budget.
      const result = await monitor(baseUrl!.replace(/\/+$/, ''), model, AbortSignal.timeout(MODEL_TIMEOUT_MS), { environment });
      results.push(result);
      await record(model, result);
    }));
  }
  if (selection === 'all' || selection === 'mcp' || !process.env.MODEL || Boolean(process.env.MCP_BASE_URL)) {
    const origin = (process.env.MCP_BASE_URL || mcpOrigin(environment)).replace(/\/+$/, '');
    const result = await monitorMcp(origin, AbortSignal.timeout(MODEL_TIMEOUT_MS));
    results.push(result);
    await record('mcp', result);
  }
  if (process.env.GITHUB_OUTPUT) {
    const { servingFailed, staleModels } = summarizeHealth(results);
    await appendFile(process.env.GITHUB_OUTPUT, `serving_failed=${servingFailed}\nstale_models=${staleModels.join(',')}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const baseUrl = process.env.API_BASE_URL;
  if (!baseUrl && process.env.MODEL !== 'mcp') { console.error('API_BASE_URL is required'); process.exitCode = 2; }
  // #232 found a handle that kept the process alive after the last model; none is named yet, so exit once the reports are written.
  else await main(baseUrl).then(() => process.exit(), error => { console.error(error); process.exit(1); });
}
