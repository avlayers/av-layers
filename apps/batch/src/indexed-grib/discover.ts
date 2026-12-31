import { MINUTE_MS } from '@av/contracts/time';
import { sourceIntervalHours } from '@av/contracts';
import pRetry from 'p-retry';
import { recentSourceCycles } from '../source.js';
import { runConcurrent } from '../concurrent.js';
import type { IndexedSource } from './source.js';
import { IndexedGribError } from './errors.ts';
import { cycleStamp, indexedGribCompanionSpecs, indexedGribCurrentSpecs, indexedGribFileUrl, indexedGribWindowNeedsCompanion } from './fields.ts';
import { IndexedGribTransport, selectIndexedGribRecord, type IndexResult, type IndexedGribTransportStats } from './transport.ts';
import type { DiscoverIndexedGribRunOptions, IndexedGribFieldSpec } from './types.ts';

function unavailableRun(error: unknown): boolean {
  return error instanceof IndexedGribError && (error.code === 'record-missing' ||
    (error.code === 'transport' && error.details?.reason === 'upstream-not-ready'));
}

async function checkSpecList(source: IndexedSource,
  cycle: string,
  transport: IndexedGribTransport,
  indexes: Map<string, IndexResult>,
  specs: readonly IndexedGribFieldSpec[],
  hour: number,
  role: 'current' | 'companion'
): Promise<void> {
  for (const spec of specs) {
    const index = indexes.get(`${spec.product}:${hour}`);
    if (!index) throw new IndexedGribError('run-unavailable', `Missing ${role === 'companion' ? 'companion ' : ''}Indexed GRIB index for ${spec.key}`);
    const url = indexedGribFileUrl(source, cycle, hour, source.upstream.products[spec.product]);
    await selectIndexedGribRecord(transport, url, index, spec);
  }
}

/** Resolves to `cycle` once every configured record is inventoried and unambiguous. */
async function checkRun(source: IndexedSource, cycle: string, transport: IndexedGribTransport, refresh = false): Promise<string> {
  const stamp = cycleStamp(cycle);
  const indexes = new Map<string, IndexResult>();
  const lastHour = source.model.forecast.hours.at(-1)!;
  const loadInventory = async ({ hour, product }: { hour: number; product: string }): Promise<void> => {
    const index = await transport.index(`${indexedGribFileUrl(source, cycle, hour, source.upstream.products[product])}.idx`, stamp, refresh);
    indexes.set(`${product}:${hour}`, index);
  };
  for (const product of Object.keys(source.upstream.products)) await loadInventory({ hour: lastHour, product });
  await checkSpecList(source, cycle, transport, indexes, indexedGribCurrentSpecs(source, lastHour), lastHour, 'current');
  const inventoryJobs = new Map<string, { hour: number; product: string }>();
  const addInventory = (hour: number, product: string) => inventoryJobs.set(`${product}:${hour}`, { hour, product });
  for (const hour of source.model.forecast.hours) {
    for (const product of Object.keys(source.upstream.products)) addInventory(hour, product);
    for (const spec of indexedGribCompanionSpecs(source, hour)) addInventory(hour - sourceIntervalHours(source.model.forecast, hour), spec.product);
  }
  let terminalFailure: { error: unknown } | undefined;
  try {
    await runConcurrent([...inventoryJobs.values()].filter(({ hour, product }) => !indexes.has(`${product}:${hour}`)), 8, async job => {
      try { await loadInventory(job); }
      catch (error) { if (!unavailableRun(error)) terminalFailure ??= { error }; throw error; }
    });
  } catch (error) { throw terminalFailure?.error ?? error; }
  for (const hour of source.model.forecast.hours) {
    if (hour !== lastHour) await checkSpecList(source, cycle, transport, indexes, indexedGribCurrentSpecs(source, hour), hour, 'current');
    if (indexedGribWindowNeedsCompanion(source, hour)) {
      await checkSpecList(source, cycle, transport, indexes, indexedGribCompanionSpecs(source, hour), hour - sourceIntervalHours(source.model.forecast, hour), 'companion');
    }
  }
  return cycle;
}

const ADMISSION_WAIT_MINUTES = 25;

/** Waits up to 25 min for a pinned cycle: NOAA's AWS sync can land earlier hours after the last one, and a
 * trigger can fire a few minutes before the run is complete. The build deadline starts after admission. */
export async function admitIndexedGribRun(source: IndexedSource, cycle: string, options: DiscoverIndexedGribRunOptions = {}): Promise<string> {
  const transport = new IndexedGribTransport(options);
  let refresh = false;
  // Retries are bounded by the clock as well as the count, so slow inventory reads cannot outlast the plan job.
  const deadline = Date.now() + ADMISSION_WAIT_MINUTES * MINUTE_MS;
  return pRetry(() => checkRun(source, cycle, transport, refresh), {
    retries: ADMISSION_WAIT_MINUTES, factor: 1, minTimeout: MINUTE_MS, maxTimeout: MINUTE_MS, randomize: false, ...(options.signal ? { signal: options.signal } : {}),
    shouldRetry: ({ error }) => unavailableRun(error) && Date.now() + MINUTE_MS <= deadline,
    onFailedAttempt: ({ error }) => {
      refresh = error instanceof IndexedGribError && error.code === 'record-missing';
      console.error(JSON.stringify({ phase: 'cycle-admission', cycle, state: 'waiting', error: error.message }));
    },
  });
}

export async function discoverIndexedGribRun(source: IndexedSource, options: DiscoverIndexedGribRunOptions = {}, stats?: IndexedGribTransportStats): Promise<string> {
  const transport = new IndexedGribTransport({ ...options, stats });
  return discoverIndexedGribRunWithTransport(source, options, transport);
}

// Shared transport keeps admitted inventories and duplicate evidence build-owned.
export async function discoverIndexedGribRunWithTransport(source: IndexedSource, options: DiscoverIndexedGribRunOptions, transport: IndexedGribTransport): Promise<string> {
  const candidates = recentSourceCycles(options.now ?? new Date(), source.model.forecast.cycleHoursUtc, source.upstream.discoveryLagHours, source.upstream.discoveryCandidates).map(value => value.replace('.000Z', 'Z'));
  const failures: string[] = [];
  for (const cycle of candidates) {
    options.signal?.throwIfAborted();
    try {
      try { return await checkRun(source, cycle, transport); }
      catch (error) {
        // A cached inventory can have been captured while the provider was still writing it.
        // Refresh once only for missing records; scientific conflicts and corrupt bytes stay terminal.
        if (!(error instanceof IndexedGribError) || error.code !== 'record-missing') throw error;
        return await checkRun(source, cycle, transport, true);
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (!unavailableRun(error)) throw error;
      failures.push(`${cycle}: ${(error as Error).message}`);
    }
  }
  throw new IndexedGribError('run-unavailable', 'No inventory-complete Indexed GRIB primary/secondary run found', {
    candidates, failures,
  });
}
