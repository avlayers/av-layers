import { KPH_PER_MPS } from '@av/contracts/units';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { parseBoundedJson } from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import pMap from 'p-map';
import pRetry from 'p-retry';
import { isValidUtcDateString } from './compact-checkpoint.js';
import { compareObservationRevision, observationRecordSchema, type ObservationRecord } from './matchup.js';
import { compilePublicDomainRoster, isPublicDomainStationNetwork, type PublicDomainStationNetwork, type StationEpochInput } from './roster.js';
import { putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const KT_TO_MPS = 0.514444;
const KMH_TO_MPS = 1 / KPH_PER_MPS;
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 16;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_DECOMPRESSED_PART_BYTES = 32 * 1024 * 1024;
const MAX_OBS_JSON_TOKENS = 2_000_000;
const MAX_OBS_CONTAINER_ENTRIES = 100_000;
const DEFAULT_FETCH_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 200;

const DEFAULT_GUST_WINDOW_SECONDS_BY_NETWORK: Readonly<Record<PublicDomainStationNetwork, number>> = {
  awc: 600,
  iem: 600,
  raws: 3600,
  ndbc: 480,
  eccc: 600,
  snotel: 3600,
  wmo_nz: 600
};

/** Raw station observation accepted from public-domain feeds (generic JSON or AWC METAR JSON). */
export interface RawStationObservation {
  readonly sourceNetwork?: string;
  readonly stationId?: string;
  readonly icaoId?: string;
  readonly epochId?: string;
  readonly observedAt?: string | number;
  readonly obsTime?: string | number;
  readonly reportTime?: string;
  readonly receivedAt?: string;
  readonly windowSeconds?: number | null;
  readonly gustWindowSeconds?: number | null;
  readonly revision?: number;
  readonly retracted?: boolean;
  readonly qcPassed?: boolean;
  readonly windUMps?: number | null;
  readonly windVMps?: number | null;
  readonly windSpeedMps?: number | null;
  readonly windSpeedKt?: number | null;
  readonly windSpeedKmh?: number | null;
  readonly windDirDeg?: number | null;
  readonly gustMps?: number | null;
  readonly gustKt?: number | null;
  readonly gustKmh?: number | null;
  readonly tempC?: number | null;
  readonly dewpointC?: number | null;
  // AWC AviationWeather.gov METAR JSON aliases
  readonly wspd?: number | null;
  readonly wdir?: number | string | null;
  readonly wgst?: number | null;
  readonly temp?: number | null;
  readonly dewp?: number | null;
}

export interface StationObsFetchSource {
  readonly network: string;
  readonly url: string;
}

interface NormalizedBatchResult {
  readonly records: readonly ObservationRecord[];
  readonly rejectedByNetwork: number;
  readonly rejectedInvalid: number;
  readonly rejectedUnmapped: number;
  readonly deduplicatedCount: number;
}

interface ArchivedObsPartitionSummary {
  readonly dateUtc: string;
  readonly key: string;
  readonly count: number;
  readonly written: boolean;
  readonly sha256: string;
  readonly bytes: number;
}

interface StationObsSourceFailure {
  readonly network: string;
  readonly url: string;
  readonly error: string;
}

interface ArchiveStationObsResult {
  readonly environment: Environment;
  readonly totalReceived: number;
  readonly archivedCount: number;
  readonly deduplicatedCount: number;
  readonly rejectedByNetwork: number;
  readonly rejectedInvalid: number;
  readonly rejectedUnmapped: number;
  readonly sourceFailures: readonly StationObsSourceFailure[];
  readonly partitions: readonly ArchivedObsPartitionSummary[];
}

class TransientHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const asciiCompare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseTimestampIso(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = Math.abs(value) < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

function resolveWindVector(raw: RawStationObservation): {
  windUMps: number | null;
  windVMps: number | null;
  speedMps: number | null;
} {
  const directU = finiteNumber(raw.windUMps);
  const directV = finiteNumber(raw.windVMps);
  if (directU !== null && directV !== null) {
    return {
      windUMps: roundTo(directU, 4),
      windVMps: roundTo(directV, 4),
      speedMps: Math.hypot(directU, directV)
    };
  }
  let speedMps = finiteNumber(raw.windSpeedMps);
  if (speedMps === null) {
    const kt = finiteNumber(raw.windSpeedKt) ?? finiteNumber(raw.wspd);
    if (kt !== null) speedMps = kt * KT_TO_MPS;
  }
  if (speedMps === null) {
    const kmh = finiteNumber(raw.windSpeedKmh);
    if (kmh !== null) speedMps = kmh * KMH_TO_MPS;
  }
  if (speedMps === null) return { windUMps: null, windVMps: null, speedMps: null };
  if (speedMps === 0) return { windUMps: 0, windVMps: 0, speedMps: 0 };

  const dirDeg = finiteNumber(raw.windDirDeg) ?? finiteNumber(raw.wdir);
  if (dirDeg === null || dirDeg < 0 || dirDeg > 360) {
    return { windUMps: null, windVMps: null, speedMps };
  }
  const rad = (dirDeg * Math.PI) / 180;
  return {
    windUMps: roundTo(-speedMps * Math.sin(rad), 4),
    windVMps: roundTo(-speedMps * Math.cos(rad), 4),
    speedMps
  };
}

function resolveGustMps(raw: RawStationObservation): number | null {
  const mps = finiteNumber(raw.gustMps);
  if (mps !== null) return roundTo(mps, 4);
  const kt = finiteNumber(raw.gustKt) ?? finiteNumber(raw.wgst);
  if (kt !== null) return roundTo(kt * KT_TO_MPS, 4);
  const kmh = finiteNumber(raw.gustKmh);
  if (kmh !== null) return roundTo(kmh * KMH_TO_MPS, 4);
  return null;
}

function passesPhysicalQc(windSpeedMps: number | null, gustMps: number | null, tempC: number | null, dewpointC: number | null): boolean {
  if (windSpeedMps !== null && (windSpeedMps < 0 || windSpeedMps > 120)) return false;
  if (gustMps !== null && (gustMps < 0 || gustMps > 150)) return false;
  if (tempC !== null && (tempC < -90 || tempC > 65)) return false;
  if (dewpointC !== null && (dewpointC < -100 || dewpointC > 50)) return false;
  if (tempC !== null && dewpointC !== null && dewpointC > tempC + 1) return false;
  return true;
}

function resolveStationEpoch(
  rosterByKey: ReadonlyMap<string, readonly StationEpochInput[]>,
  network: PublicDomainStationNetwork,
  stationId: string,
  observedMs: number
): StationEpochInput | null {
  const epochs = rosterByKey.get(`${network}\0${stationId}`);
  if (!epochs) return null;
  for (const ep of epochs) {
    const startMs = Date.parse(ep.effectiveFrom);
    const endMs = ep.effectiveTo === null ? Number.POSITIVE_INFINITY : Date.parse(ep.effectiveTo);
    if (observedMs >= startMs && observedMs < endMs) return ep;
  }
  return null;
}

function retainObservation(byKey: Map<string, ObservationRecord>, row: ObservationRecord, keepRevisions: boolean) {
  const time = `${row.stationId}\0${row.epochId}\0${Date.parse(row.observedAt)}`;
  const key = keepRevisions ? `${time}\0${row.revision}\0${row.receivedAt}` : time;
  const prev = byKey.get(key);
  if (!prev || compareObservationRevision(row, prev) > 0) byKey.set(key, row);
}

function sortedObservations(byKey: Map<string, ObservationRecord>): ObservationRecord[] {
  return [...byKey.values()].sort((a, b) =>
    Date.parse(a.observedAt) - Date.parse(b.observedAt)
    || asciiCompare(a.stationId, b.stationId)
    || asciiCompare(a.epochId, b.epochId)
    || compareObservationRevision(a, b)
  );
}

/** Normalize licensed observations for the latest view or retain distinct revision receipts for archival. */
export function normalizeAndDeduplicateObservations(
  rawRecords: readonly RawStationObservation[],
  options: {
    readonly nowUtc: string;
    readonly defaultNetwork?: string;
    readonly keepRevisions?: boolean;
    readonly rosterStations?: readonly StationEpochInput[];
  }
): NormalizedBatchResult {
  const nowIso = parseTimestampIso(options.nowUtc);
  if (!nowIso) throw new RangeError(`Invalid nowUtc: ${options.nowUtc}`);

  const defaultNetwork = trimmedString(options.defaultNetwork).toLowerCase();
  const validatedDefaultNetwork = defaultNetwork && isPublicDomainStationNetwork(defaultNetwork)
    ? defaultNetwork
    : '';

  let rosterByKey: Map<string, StationEpochInput[]> | null = null;
  if (options.rosterStations !== undefined) {
    const compiled = compilePublicDomainRoster(options.rosterStations);
    rosterByKey = new Map();
    for (const ep of compiled.acceptedInputs) {
      const key = `${ep.sourceNetwork}\0${ep.stationId}`;
      const list = rosterByKey.get(key) ?? [];
      list.push(ep);
      rosterByKey.set(key, list);
    }
  }

  const byKey = new Map<string, ObservationRecord>();
  let accepted = 0;
  let rejectedByNetwork = 0;
  let rejectedInvalid = 0;
  let rejectedUnmapped = 0;

  for (const raw of rawRecords) {
    if (!raw || typeof raw !== 'object') {
      rejectedInvalid++;
      continue;
    }
    const explicitNetwork = trimmedString(raw.sourceNetwork).toLowerCase();
    const network = explicitNetwork || validatedDefaultNetwork;
    if (!isPublicDomainStationNetwork(network)) {
      rejectedByNetwork++;
      continue;
    }
    const stationId = trimmedString(raw.stationId) || trimmedString(raw.icaoId);
    const observedAt = parseTimestampIso(raw.observedAt ?? raw.obsTime ?? raw.reportTime);
    if (!stationId || !observedAt) {
      rejectedInvalid++;
      continue;
    }
    const observedMs = Date.parse(observedAt);
    let epochId = trimmedString(raw.epochId) || undefined;
    let rosterGustWindow: number | null = null;
    if (rosterByKey !== null) {
      const matchedEpoch = resolveStationEpoch(rosterByKey, network, stationId, observedMs);
      if (!matchedEpoch) {
        rejectedUnmapped++;
        continue;
      }
      epochId = matchedEpoch.epochId;
      rosterGustWindow = matchedEpoch.gustWindowSeconds;
    }
    if (!epochId) {
      epochId = `${network}-default`;
    }

    const receivedAt = parseTimestampIso(raw.receivedAt) ?? nowIso;
    const { windUMps, windVMps, speedMps } = resolveWindVector(raw);
    const gustMps = resolveGustMps(raw);
    const tempC = finiteNumber(raw.tempC) ?? finiteNumber(raw.temp);
    const dewpointC = finiteNumber(raw.dewpointC) ?? finiteNumber(raw.dewp);

    const gustWindowSeconds = typeof raw.gustWindowSeconds === 'number' && Number.isInteger(raw.gustWindowSeconds) && raw.gustWindowSeconds >= 0
      ? raw.gustWindowSeconds
      : rosterGustWindow ?? DEFAULT_GUST_WINDOW_SECONDS_BY_NETWORK[network];
    const windowSeconds = typeof raw.windowSeconds === 'number' && Number.isInteger(raw.windowSeconds) && raw.windowSeconds >= 0
      ? raw.windowSeconds
      : gustWindowSeconds;
    const revision = typeof raw.revision === 'number' && Number.isInteger(raw.revision) && raw.revision > 0 ? raw.revision : 1;
    const qcPassed = (raw.qcPassed ?? true) && passesPhysicalQc(speedMps, gustMps, tempC, dewpointC);

    const parsed = observationRecordSchema.safeParse({
      stationId,
      epochId,
      observedAt,
      windowSeconds,
      receivedAt,
      revision,
      ...(raw.retracted !== undefined ? { retracted: raw.retracted } : {}),
      qcPassed,
      windUMps,
      windVMps,
      gustMps,
      gustWindowSeconds,
      tempC,
      dewpointC
    });
    if (!parsed.success) {
      rejectedInvalid++;
      continue;
    }
    retainObservation(byKey, parsed.data, options.keepRevisions ?? false);
    accepted++;
  }

  return {
    records: sortedObservations(byKey),
    rejectedByNetwork,
    rejectedInvalid,
    rejectedUnmapped,
    deduplicatedCount: accepted - byKey.size
  };
}

function assertHttpsSourceUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid station obs source URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Station obs source URL must use https: ${rawUrl}`);
  }
  return parsed.toString();
}

function isTransientFetchError(error: unknown): boolean {
  if (error instanceof TransientHttpError) return true;
  if (!error || typeof error !== 'object') return false;
  const { name } = error as { name?: unknown };
  return name === 'TypeError' || name === 'TimeoutError';
}

async function readBoundedResponseBytes(response: Response, maxBytes: number, url: string): Promise<Uint8Array> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel();
      throw new Error(`Station obs response exceeds maxResponseBytes (${parsedLength} > ${maxBytes}): ${url}`);
    }
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`Station obs response exceeds maxResponseBytes (${buf.byteLength} > ${maxBytes}): ${url}`);
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Station obs stream exceeds maxResponseBytes (${total} > ${maxBytes}): ${url}`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function parseRawObservationsPayload(bytes: Uint8Array, defaultNetwork: PublicDomainStationNetwork): RawStationObservation[] {
  if (bytes.byteLength === 0) return [];
  const parsed = parseBoundedJson(bytes, MAX_OBS_JSON_TOKENS, MAX_OBS_CONTAINER_ENTRIES);
  const rows: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { observations?: unknown }).observations)
      ? (parsed as { observations: unknown[] }).observations
      : [];
  return rows
    .filter((item): item is RawStationObservation => Boolean(item) && typeof item === 'object')
    .map(item => (trimmedString(item.sourceNetwork) ? item : { ...item, sourceNetwork: defaultNetwork }));
}

async function fetchSourceObservations(options: {
  readonly network: PublicDomainStationNetwork;
  readonly url: string;
  readonly fetchFn: typeof fetch;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly maxAttempts: number;
  readonly retryBaseDelayMs: number;
  readonly signal?: AbortSignal;
}): Promise<RawStationObservation[]> {
  const { network, url, fetchFn, timeoutMs, maxResponseBytes, maxAttempts, retryBaseDelayMs, signal } = options;
  return pRetry(
    async () => {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const attemptSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      const response = await fetchFn(url, { signal: attemptSignal, headers: { accept: 'application/json' } });
      if (!response.ok) {
        await response.body?.cancel();
        const message = `Station obs fetch failed (${response.status}) for ${network}: ${url}`;
        if (response.status === 429 || response.status >= 500) {
          throw new TransientHttpError(response.status, message);
        }
        throw new Error(message);
      }
      const bytes = await readBoundedResponseBytes(response, maxResponseBytes, url);
      return parseRawObservationsPayload(bytes, network);
    },
    {
      signal,
      retries: maxAttempts - 1,
      minTimeout: retryBaseDelayMs,
      maxTimeout: 5_000,
      randomize: false,
      shouldRetry: ({ error }) => isTransientFetchError(error)
    }
  );
}

/** Stream sorted observations into the same bounded JSON arrays accepted by the reader. */
function* observationParts(records: readonly ObservationRecord[]) {
  const rows: string[] = [];
  let dateUtc = '', bytes = 2, tokens = 1;
  for (const record of records) {
    const date = record.observedAt.slice(0, 10);
    const row = JSON.stringify(record), size = Buffer.byteLength(row);
    if (size + 2 > MAX_DECOMPRESSED_PART_BYTES) throw new RangeError('Observation exceeds archive part byte budget');
    // Each flat row adds two braces, a colon per field and one comma per field including the row separator.
    const cost = 2 + 2 * Object.keys(record).length;
    if (rows.length && (date !== dateUtc || rows.length >= MAX_OBS_CONTAINER_ENTRIES ||
      bytes + 1 + size > MAX_DECOMPRESSED_PART_BYTES || tokens + cost > MAX_OBS_JSON_TOKENS)) {
      yield { dateUtc, count: rows.length, payload: Buffer.from(`[${rows.join(',')}]`) };
      rows.length = 0;
      bytes = 2;
      tokens = 1;
    }
    dateUtc = date;
    bytes += size + (rows.length ? 1 : 0);
    tokens += cost;
    rows.push(row);
  }
  if (rows.length) yield { dateUtc, count: rows.length, payload: Buffer.from(`[${rows.join(',')}]`) };
}

/**
 * Fetches (optionally) and archives normalized, deduplicated public-domain station observations
 * into UTC-date-partitioned Zstd JSON parts under `observations/v1/{env}/{YYYY-MM-DD}/{sha256}.json.zst`.
 */
export async function archiveStationObservations(options: {
  readonly archiveStore: ArchiveWriteStore;
  readonly environment: Environment;
  readonly inputs?: readonly RawStationObservation[];
  readonly sources?: readonly StationObsFetchSource[];
  readonly rosterStations?: readonly StationEpochInput[];
  readonly fetchFn?: typeof fetch;
  readonly concurrency?: number;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxFetchAttempts?: number;
  readonly retryBaseDelayMs?: number;
  readonly nowUtc?: string;
  readonly signal?: AbortSignal;
}): Promise<ArchiveStationObsResult> {
  const {
    archiveStore,
    environment,
    inputs = [],
    sources = [],
    rosterStations,
    fetchFn = fetch,
    concurrency = DEFAULT_CONCURRENCY,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
    maxFetchAttempts = DEFAULT_FETCH_ATTEMPTS,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    nowUtc = new Date().toISOString(),
    signal
  } = options;

  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    throw new RangeError(`Invalid concurrency: ${concurrency} (expected 1..${MAX_CONCURRENCY})`);
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100) {
    throw new RangeError(`Invalid timeoutMs: ${timeoutMs}`);
  }
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1024) {
    throw new RangeError(`Invalid maxResponseBytes: ${maxResponseBytes}`);
  }
  if (!Number.isSafeInteger(maxFetchAttempts) || maxFetchAttempts < 1 || maxFetchAttempts > 5) {
    throw new RangeError(`Invalid maxFetchAttempts: ${maxFetchAttempts}`);
  }

  let rejectedSourceNetwork = 0;
  const allowedSources: { network: PublicDomainStationNetwork; url: string }[] = [];
  for (const src of sources) {
    const net = trimmedString(src.network).toLowerCase();
    if (!isPublicDomainStationNetwork(net)) {
      rejectedSourceNetwork++;
      continue;
    }
    allowedSources.push({ network: net, url: assertHttpsSourceUrl(src.url) });
  }

  const sourceFailures: StationObsSourceFailure[] = [];
  const fetchedBatches = await pMap(
    allowedSources,
    async (src): Promise<RawStationObservation[]> => {
      try {
        return await fetchSourceObservations({
          network: src.network,
          url: src.url,
          fetchFn,
          timeoutMs,
          maxResponseBytes,
          maxAttempts: maxFetchAttempts,
          retryBaseDelayMs,
          signal
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        sourceFailures.push({
          network: src.network,
          url: src.url,
          error: error instanceof Error ? error.message : String(error)
        });
        return [];
      }
    },
    { concurrency, signal }
  );

  const combined: RawStationObservation[] = [...inputs];
  for (const batch of fetchedBatches) {
    combined.push(...batch);
  }

  const normalized = normalizeAndDeduplicateObservations(combined, { nowUtc, rosterStations, keepRevisions: true });
  const partitions: ArchivedObsPartitionSummary[] = [];
  for (const { dateUtc, count, payload } of observationParts(normalized.records)) {
    signal?.throwIfAborted();
    const batchHash = sha256Hex(payload);
    const compressed = zstdCompressSync(payload);
    if (compressed.byteLength > MAX_DECOMPRESSED_PART_BYTES) throw new RangeError('Compressed observation part exceeds read budget');
    const key = `observations/v1/${environment}/${dateUtc}/${batchHash}.json.zst`;
    const put = await putImmutableVerified(
      archiveStore,
      key,
      compressed,
      'application/zstd',
      signal,
      { records: String(count), payloadSha256: batchHash },
      existingBytes => {
        try {
          const decoded = zstdDecompressSync(existingBytes, { maxOutputLength: MAX_DECOMPRESSED_PART_BYTES });
          return sha256Hex(decoded) === batchHash;
        } catch {
          return false;
        }
      }
    );
    partitions.push({
      dateUtc,
      key,
      count,
      written: put.written,
      sha256: put.sha256,
      bytes: put.bytes
    });
  }

  return {
    environment,
    totalReceived: combined.length,
    archivedCount: normalized.records.length,
    deduplicatedCount: normalized.deduplicatedCount,
    rejectedByNetwork: normalized.rejectedByNetwork + rejectedSourceNetwork,
    rejectedInvalid: normalized.rejectedInvalid,
    rejectedUnmapped: normalized.rejectedUnmapped,
    sourceFailures,
    partitions
  };
}

/** Latest revision per observation, optionally as received through an inclusive UTC truth cutoff. */
export async function readArchivedObservations(
  archiveStore: ArchiveReadStore,
  environment: Environment,
  datesUtc: readonly string[],
  options: AbortSignal | { signal?: AbortSignal; truthCutoffUtc?: string } = {}
): Promise<readonly ObservationRecord[]> {
  const { signal, truthCutoffUtc } = 'aborted' in options ? { signal: options, truthCutoffUtc: undefined } : options;
  const cutoff = truthCutoffUtc === undefined ? Infinity : Date.parse(observationRecordSchema.shape.receivedAt.parse(truthCutoffUtc));
  for (const dateUtc of datesUtc) {
    if (!isValidUtcDateString(dateUtc)) {
      throw new RangeError(`Invalid UTC date (expected YYYY-MM-DD): ${dateUtc}`);
    }
  }
  const byKey = new Map<string, ObservationRecord>();
  for (const dateUtc of datesUtc) {
    const prefix = `observations/v1/${environment}/${dateUtc}/`;
    const items = await archiveStore.list(prefix, signal);
    for (const item of items) {
      if (!item.key.endsWith('.json.zst')) continue;
      const obj = await archiveStore.get(item.key, undefined, MAX_DECOMPRESSED_PART_BYTES, signal);
      if (!obj) continue;
      const raw = zstdDecompressSync(obj.bytes, { maxOutputLength: MAX_DECOMPRESSED_PART_BYTES });
      const parsed = parseBoundedJson(raw, MAX_OBS_JSON_TOKENS, MAX_OBS_CONTAINER_ENTRIES);
      if (!Array.isArray(parsed)) {
        throw new Error(`Archived observation part must contain a JSON array: ${item.key}`);
      }
      for (const row of parsed) {
        const record = observationRecordSchema.parse(row);
        if (Date.parse(record.receivedAt) > cutoff || Date.parse(record.observedAt) > cutoff) continue;
        retainObservation(byKey, record, false);
      }
    }
  }
  return sortedObservations(byKey);
}
