import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { DEFAULT_MODEL, getProduct, mapFrameCount } from '@av/contracts/models';
import { RETENTION_DAYS, renderedFrames, type ManifestV5 } from '@av/contracts';
import type { ApiClientMetric } from '@av/client';
import { probeApi, type ProbeReading } from './smoke-api.js';
import { monitoringEnvironment, selectWorkflowModels } from './workflow-models.js';

function forecastFindings(manifest: ManifestV5, now: number): string[] {
  const findings: string[] = [], product = getProduct(manifest.model);
  if (!product) return ['unknown-product: latest forecast model is not registered'];
  const cycleAgeHours = (now - Date.parse(manifest.cycle)) / 3600000;
  const horizonHours = (Math.max(...renderedFrames(manifest).map(f => Date.parse(f.validTime))) - now) / 3600000;
  if (cycleAgeHours > product.monitoring.maxCycleAgeHours) findings.push('upstream-lag: source cycle exceeds the admitted age');
  const daylightFiltered = product.capabilities.daylightFrames === 'regional-daylight';
  // Publication validates the selected frames; omitted night hours preserve source coverage.
  const coverageHours = daylightFiltered ? (product.mapEndHour ?? product.frameHours.at(-1)!) - cycleAgeHours : horizonHours;
  if (coverageHours < product.monitoring.minHorizonHours) findings.push(`shrinking-horizon: less than ${product.monitoring.minHorizonHours} hours of forecast remain`);
  if (horizonHours <= 0) findings.push('exhausted-horizon: no published forecast times remain');
  if (Date.parse(manifest.expiresAt) <= now) findings.push('expired-publication: retained build expired');
  return findings;
}

/**
 * Findings that do not fail the check: a configured point tail (the 7-day outlook) that the latest build lacks, and a
 * latest build the API serves past its stored expiry because no newer build has published.
 */
function forecastWarnings(manifest: ManifestV5): string[] {
  const warnings: string[] = [], product = getProduct(manifest.model);
  if (Date.parse(manifest.expiresAt) > Date.parse(manifest.createdAt) + RETENTION_DAYS * 86_400_000) warnings.push(`stale-publication: served past its stored expiry until ${manifest.expiresAt}`);
  if (product && product.frameHours.length > mapFrameCount(product) && renderedFrames(manifest).length === manifest.frames.length) warnings.push('outlook-missing: the latest build publishes no frames after the map prefix');
  return warnings;
}

/** Check live serving integrity and configured forecast freshness. */
export async function monitor(baseUrl: string, model = DEFAULT_MODEL, signal?: AbortSignal) {
  const findings: string[] = [], warnings: string[] = [], checkedAt = new Date().toISOString();
  const probes: Record<string, ProbeReading> = {};
  const clientRequests: Partial<Record<ApiClientMetric['route'], { count: number; retries: number; failed: number; maxElapsedMs: number }>> = {};
  let buildId: string | undefined, sourceRevision: string | undefined;
  try {
    if (!getProduct(model)) throw new Error('Unknown forecast model');
    await probeApi({ baseUrl, model, requireLive: false, signal,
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
      observeManifest(manifest) {
        buildId = manifest.buildId; sourceRevision = manifest.recipe.sourceRevision;
        findings.push(...forecastFindings(manifest, Date.now()));
        warnings.push(...forecastWarnings(manifest));
      }
    });
  } catch (error) { findings.push(signal?.aborted ? `timeout: no result in ${MODEL_TIMEOUT_MS / 60_000} min` : `serving-integrity: ${String(error)}`); }
  return { version: 1, checkedAt, baseUrl, model, buildId, sourceRevision, healthy: findings.length === 0, findings, warnings, probes, clientRequests, runbook: 'docs/operations.md#check-a-failure' };
}

const MODEL_TIMEOUT_MS = 5 * 60_000;

async function main(baseUrl: string): Promise<void> {
  // `all` checks every model enrolled for TARGET_ENV; a named model is checked even when unenrolled.
  const models = selectWorkflowModels({ selection: process.env.MODEL ?? DEFAULT_MODEL, kind: 'health', environment: monitoringEnvironment() });
  await mkdir('output/health', { recursive: true });
  for (let index = 0; index < models.length; index += 2) await Promise.all(models.slice(index, index + 2).map(async ({ model }) => {
    // Two probes keep eight five-minute deadlines inside the job's 30-minute budget.
    const result = await monitor(baseUrl.replace(/\/+$/, ''), model, AbortSignal.timeout(MODEL_TIMEOUT_MS));
    await writeFile(`output/health/${model}.json`, JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    // A GitHub Actions annotation keeps a warning visible on the run summary while the job stays green.
    for (const warning of result.warnings) console.log(`::warning title=${model}::${warning}`);
    if (!result.healthy) process.exitCode = 1;
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const baseUrl = process.env.API_BASE_URL;
  if (!baseUrl) { console.error('API_BASE_URL is required'); process.exitCode = 2; }
  // #232 found a handle that kept the process alive after the last model; none is named yet, so exit once the reports are written.
  else await main(baseUrl).then(() => process.exit(), error => { console.error(error); process.exit(1); });
}
