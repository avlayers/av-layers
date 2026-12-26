import { MAX_SPLIT_OBJECT_BYTES, SPLIT_GRIB_USER_AGENT, type SplitGribNormalization, type SplitSource } from './source.js';
import { copySourceIndices, sourceWindowStart } from '../source.js';
import { recoverTrailingWindow } from '@av/forecast/intervals';
import { createHash } from 'node:crypto';
import { access, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import pRetry from 'p-retry';
import { setTimeout as delay } from 'node:timers/promises';
import { connectFailure, retriable } from '../retriable.js';
import { createNodeJ2kDecoderPool, type J2kDecoderPool } from '@azohra/meteo.grib/j2k-node';
import { gridVectorToEarth, prepareGridGeometry, sourceIntervalHours } from '@av/contracts';
import { bulkRichardsonBoundaryLayerHeightM, kelvinToCelsius, omegaFromGeometricWPaS, specificHumidityFromDewPointKgKg } from '@av/thermodynamics';
import type { IsobaricFrame, ModelLevelFrame, NormalizedFrame } from '@av/forecast';
import { readBoundedBody } from '../http-body.js';
import { readLocalFile, sha256, writeFileAtomic } from '../local-file.js';
import { discoverSplitGribRun } from './discover.js';
import {
  formatSplitGribRunStamp,
  splitGribFieldUrl,
  validateSplitGribCycle,
  verifySplitGribFieldMetadata
} from './fields.js';
import { decodeSplitGribFieldAsync, MAX_REGION_DECODE_POINTS, type DecodedSplitGribField } from './grib.js';
import { createAuxiliaryTargets, type NormalizedFrameTarget } from '../provider.js';
import { runConcurrent } from '../concurrent.js';
import type { AuxSurfaceId, AuxLevelId, AuxField } from '@av/forecast/inputs';
import { prepareNativeMapping } from './native-grid.js';
import { parseFields, parseProduct } from '@azohra/meteo.grib';
import { createStacResolver, readAllMessages, readUniformMessages, stacAssetKey } from './stac.js';

const DEFAULT_CONCURRENCY = 8;
const MAX_CONCURRENCY = 32;
/** DWD's ICON global server times out a few objects per frame; one shard fails the whole build, so reads get more tries. */
const MAX_TRANSFER_ATTEMPTS = 5;
/** First retry waits about this long, doubling for each later try. */
const RETRY_BACKOFF_MS = 1_000;
const RETRYABLE_HTTP_STATUS = [408, 429, 500, 502, 503, 504];
/** A session stops reading from a mirror once it has failed this many objects and more than a fifth of its tries. */
const MIRROR_FAILURE_LIMIT = 3;
/** A mirror read gets less time than the primary so a stalled mirror costs little before the fallback. */
const MIRROR_TIMEOUT_MS = 10_000;
/**
 * A primary read is abandoned once it has had no response or body bytes for this long. Global ICON objects reach 4.8 MB and
 * DWD serves some below 100 kB/s, so a fixed limit on the whole transfer failed slow reads that were still making progress.
 */
const OBJECT_STALL_MS = 30_000;
/**
 * Upper bound on one primary read however steadily it trickles: 4.8 MB at 13 kB/s, so the object deadline fits about two.
 * Some GitHub runners read DWD at 50-200 kB/s per connection with slower outliers, and a new connection from the
 * same runner is no faster; a retry continues from the bytes it has where the server allows it.
 */
const OBJECT_TIMEOUT_MS = 360_000;
/** All tries of one object, backoff included, so a server that trickles every read cannot hold a fetch slot for long. */
const OBJECT_DEADLINE_MS = 12 * 60_000;
/**
 * Wait after a try that never reached the server. Some runners lose their route to dd.weather.gc.ca or opendata.dwd.de
 * for minutes while other runners read the same objects, so such tries keep waiting until the object deadline instead of
 * spending the five tries in about 100 s.
 */
const CONNECT_RETRY_MS = 30_000;
/**
 * Fail fast when a session has never reached the primary host: a runner that cannot route to DWD/ECCC should exit
 * in ~60 s so a rerun can move the shard to a fresh runner instead of waiting the full 12 min object deadline.
 */
const INITIAL_CONNECT_DEADLINE_MS = 60_000;

interface SplitGribObjectReceipt {
  readonly field: string;
  readonly hour: number;
  readonly level: number | null;
  readonly url: string;
  readonly compressedBytes: number;
  readonly expandedBytes: number;
  readonly sha256: string;
  readonly cacheHit: boolean;
  readonly normalization?: SplitGribNormalization;
}

interface SplitGribTransportStats {
  [key: string]: unknown;
  downloads: number;
  cacheHits: number;
  downloadedBytes: number;
  retries: number;
  /** Summed wall time of object transfers, including failed mirror and primary tries but not retry backoff; overlapping transfers each count. */
  downloadMs: number;
  /** Summed wall time of object decodes, including any wait for a JPEG 2000 decoder worker. */
  decodeMs: number;
  mirrorDownloads: number;
  mirrorFallbacks: number;
  /** Primary retries that continued a partial object with a range request instead of restarting it. */
  resumes: number;
  /** Primary tries that could not connect and waited `CONNECT_RETRY_MS` without spending one of the object's tries. */
  connectWaits: number;
}

/** A field object's canonical URL (receipts and cache key) and the hosts to read it from, fastest first. */
interface SplitGribObjectLocation {
  readonly url: string;
  readonly mirrors: readonly { readonly url: string; readonly mirror: MirrorHealth }[];
}

interface MirrorHealth { tries: number; failures: number }

const mirrorUsable = ({ tries, failures }: MirrorHealth): boolean => failures < MIRROR_FAILURE_LIMIT || failures * 5 < tries;

interface SplitGribAcquisitionOptions {
  readonly cycle?: string;
  readonly activeIndices: Uint32Array;
  readonly cacheDir: string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly concurrency?: number;
  readonly signal?: AbortSignal;
  readonly readOnlyCache?: boolean;
  readonly offline?: boolean;
  /** Primary read limits; tests shorten them. */
  readonly transferTiming?: TransferTiming;
}

interface TransferTiming { readonly stallMs: number; readonly timeoutMs: number; readonly deadlineMs: number; readonly initialConnectDeadlineMs: number; readonly backoffMs: number; readonly connectRetryMs: number }
const TRANSFER_TIMING: TransferTiming = { stallMs: OBJECT_STALL_MS, timeoutMs: OBJECT_TIMEOUT_MS, deadlineMs: OBJECT_DEADLINE_MS, initialConnectDeadlineMs: INITIAL_CONNECT_DEADLINE_MS, backoffMs: RETRY_BACKOFF_MS, connectRetryMs: CONNECT_RETRY_MS };

/** The innermost cause's code and message: undici reports a reset socket as TypeError('fetch failed') with the code on its cause. */
function transferFailure(error: unknown): string {
  let inner = error;
  for (let depth = 0; depth < 4 && inner instanceof Error && inner.cause !== undefined; depth++) inner = inner.cause;
  const describe = (value: unknown): string => value instanceof Error ? `${value.name}: ${value.message}` : String(value);
  // A DOMException carries a legacy numeric code (23 for TimeoutError); only string codes name a socket or errno failure.
  const code = inner && typeof inner === 'object' && 'code' in inner && typeof inner.code === 'string' ? ` (${inner.code})` : '';
  return inner === error ? `${describe(error)}${code}` : `${describe(error)}; cause ${describe(inner)}${code}`;
}

interface SplitGribStaticGeometryCache {
  readonly cycle: string;
  readonly terrainM: Float32Array;
  readonly missingTerrain: Uint8Array;
  readonly hgtM: Float32Array[];
  readonly missingHgt: Uint8Array[];
  readonly receipts: readonly SplitGribObjectReceipt[];
}


class InvalidSplitGribResponse extends Error {}

/** Where an object, or one message of a multi-message object (`#L<level>` key), is cached. */
export function splitGribCachePath(cacheDir: string, url: string): string {
  const keyHash = createHash('sha256').update(url).digest('hex');
  const [path, message] = url.split('#'), name = `${path!.split('/').at(-1) || `${keyHash}.grib2`}${message === undefined ? '' : `#${message}`}`;
  return join(cacheDir, 'objects', `${keyHash.slice(0, 16)}-${name.replace(/[^\w.-]/g, '_')}`);
}

/** MeteoSwiss reads in flight per session: each holds up to one object's selected levels (about 100 MB for ICON-CH1). */
const STAC_OBJECT_CONCURRENCY = 2;

async function loadSplitGribField(
  location: SplitGribObjectLocation,
  cacheDir: string,
  stats: SplitGribTransportStats,
  options: { readonly fetchImpl?: typeof fetch; readonly signal?: AbortSignal; readonly readOnlyCache?: boolean; readonly offline?: boolean; readonly timing?: TransferTiming; readonly connection: { primaryConnected: boolean };
    /** False for a message this session just wrote to the cache: it was downloaded, not reused. */
    readonly countCacheHit?: boolean },
  decode: (bytes: Uint8Array) => Promise<DecodedSplitGribField> | DecodedSplitGribField
): Promise<{ readonly decoded: DecodedSplitGribField; readonly compressedBytes: number; readonly sha256: string; readonly cacheHit: boolean }> {
  options.signal?.throwIfAborted();
  const { url } = location;
  const timedDecode = async (bytes: Uint8Array): Promise<DecodedSplitGribField> => {
    const started = performance.now();
    try { return await decode(bytes); } finally { stats.decodeMs += performance.now() - started; }
  };
  const cachePath = splitGribCachePath(cacheDir, url);

  let cached: Buffer | undefined;
  try {
    cached = await readLocalFile(cachePath, MAX_SPLIT_OBJECT_BYTES);
    options.signal?.throwIfAborted();
    const decoded = await timedDecode(cached);
    options.signal?.throwIfAborted();
    if (options.countCacheHit !== false) stats.cacheHits += 1;
    return { decoded, compressedBytes: cached.byteLength, sha256: sha256(cached), cacheHit: true };
  } catch (error) {
    options.signal?.throwIfAborted();
    if (options.readOnlyCache || options.offline) {
      throw new Error(`Split GRIB offline cache miss or invalid object ${url}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (!cached && code && code !== 'ENOENT') throw error;
  }

  const fetchFn = options.fetchImpl ?? fetch;
  /**
   * One read of `target`. `accept` sees every response first and may return a sink that keeps each body chunk;
   * `complete` then turns this response's body into the whole object, from the kept chunks after a resume.
   * A 416 is retryable only for a range request, whose `accept` has already dropped the stale range.
   */
  const transfer = async (target: string, stallMs: number, timeoutMs: number, signal = options.signal, range?: Record<string, string>,
    accept?: (response: Response) => ((chunk: Uint8Array) => void) | undefined, complete?: (body: Buffer) => Uint8Array, onResponse?: () => void): Promise<Uint8Array> => {
    const stalled = new AbortController();
    const stall = (ms: number) => () => stalled.abort(new DOMException(`No bytes for ${ms / 1000} s from ${target}`, 'TimeoutError'));
    // Connecting and the response headers get twice the gap allowed between body chunks, as a busy server answers slowly.
    let timer = setTimeout(stall(2 * stallMs), 2 * stallMs);
    const limit = setTimeout(() => stalled.abort(new DOMException(`Read of ${target} exceeded ${timeoutMs / 1000} s`, 'TimeoutError')), timeoutMs);
    const signals = [stalled.signal, ...signal ? [signal] : []];
    try {
      const response = await fetchFn(target, { headers: { 'User-Agent': SPLIT_GRIB_USER_AGENT, ...range }, signal: AbortSignal.any(signals) });
      onResponse?.();
      clearTimeout(timer); timer = setTimeout(stall(stallMs), stallMs);
      let sink: ((chunk: Uint8Array) => void) | undefined;
      try { sink = accept?.(response); } catch (error) { await response.body?.cancel().catch(() => {}); throw error; }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        const message = `HTTP ${response.status} for ${target}`;
        if (!RETRYABLE_HTTP_STATUS.includes(response.status) && !(range && response.status === 416)) throw new InvalidSplitGribResponse(message);
        throw new Error(message);
      }
      const body = await readBoundedBody(response, MAX_SPLIT_OBJECT_BYTES, reason => new InvalidSplitGribResponse(`${reason === 'missing' ? 'Empty Split GRIB object body' : 'Split GRIB object byte length out of bounds'} from ${target}`),
        undefined, undefined, chunk => { clearTimeout(timer); timer = setTimeout(stall(stallMs), stallMs); sink?.(chunk); });
      return complete ? complete(body) : body;
    } finally { clearTimeout(timer); clearTimeout(limit); }
  };
  const keep = async (buffer: Uint8Array, decoded: DecodedSplitGribField) => {
    stats.downloads += 1;
    stats.downloadedBytes += buffer.byteLength;
    await mkdir(dirname(cachePath), { recursive: true });
    await writeFileAtomic(cachePath, buffer, options.signal);
    return { decoded, compressedBytes: buffer.byteLength, sha256: sha256(buffer), cacheHit: false };
  };

  // A mirror serves the same path. It gets one try per object, decode included, so an error page or a truncated
  // object falls back to the primary instead of failing the frame; the primary keeps its own retries.
  for (const { url: mirrorUrl, mirror } of location.mirrors) {
    if (!mirrorUsable(mirror)) continue;
    mirror.tries += 1;
    const started = performance.now();
    let bytes: Uint8Array;
    try { bytes = await transfer(mirrorUrl, MIRROR_TIMEOUT_MS / 2, MIRROR_TIMEOUT_MS); } catch {
      options.signal?.throwIfAborted();
      mirror.failures += 1;
      stats.mirrorFallbacks += 1;
      continue;
    } finally { stats.downloadMs += performance.now() - started; }
    let decoded: DecodedSplitGribField;
    try { decoded = await timedDecode(bytes); } catch {
      options.signal?.throwIfAborted();
      mirror.failures += 1;
      stats.mirrorFallbacks += 1;
      continue;
    }
    options.signal?.throwIfAborted();
    stats.mirrorDownloads += 1;
    return await keep(bytes, decoded);
  }

  const timing = options.timing ?? TRANSFER_TIMING;
  const deadline = AbortSignal.timeout(timing.deadlineMs);
  const noConnect = options.connection.primaryConnected ? undefined : new AbortController();
  const noConnectTimer = noConnect
    ? setTimeout(() => {
        if (!options.connection.primaryConnected) {
          noConnect.abort(new DOMException(`No connection to primary host within ${timing.initialConnectDeadlineMs / 1000} s`, 'TimeoutError'));
        }
      }, timing.initialConnectDeadlineMs)
    : undefined;
  const objectSignal = AbortSignal.any([deadline, ...(noConnect ? [noConnect.signal] : []), ...(options.signal ? [options.signal] : [])]);
  // Bytes kept across tries of this object. A retry asks for the rest only when the first response named a strong
  // validator and a length, so If-Range makes a changed object come back whole (200) instead of spliced.
  let partial: { readonly header: 'etag' | 'last-modified'; readonly validator: string; readonly total: number; chunks: Uint8Array[]; length: number } | undefined, resumes = 0;
  const resumable = (response: Response) => {
    const etag = response.headers.get('etag'), header = etag && !etag.startsWith('W/') ? 'etag' as const : 'last-modified' as const;
    const validator = response.headers.get(header), total = Number(response.headers.get('content-length') ?? NaN);
    return validator && !response.headers.has('content-encoding') && Number.isSafeInteger(total) && total > 0 ? { header, validator, total, chunks: [], length: 0 } : undefined;
  };
  const primary = async (signal: AbortSignal): Promise<Uint8Array> => {
    if (partial && partial.length === partial.total) return Buffer.concat(partial.chunks, partial.total);
    const resume = partial && partial.length > 0 ? partial : undefined;
    if (!resume) partial = undefined;
    return await transfer(url, timing.stallMs, timing.timeoutMs, signal, resume && { Range: `bytes=${resume.length}-`, 'If-Range': resume.validator }, response => {
      if (response.status === 416 || (!response.ok && !RETRYABLE_HTTP_STATUS.includes(response.status))) partial = undefined;
      else if (response.ok && response.status !== 206) partial = resumable(response);
      else if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
        const sent = resume && response.headers.get(resume.header);
        if (!resume || response.headers.has('content-encoding') || !range || (sent !== null && sent !== resume.validator)
          || Number(range[1]) !== resume.length || Number(range[2]) !== resume.total - 1 || Number(range[3]) !== resume.total) {
          partial = undefined;
          throw new Error(`Unusable range response for ${url}`);
        }
        resumes += 1; stats.resumes += 1;
      }
      const kept = response.ok ? partial : undefined;
      return kept && (chunk => {
        if (chunk.byteLength > kept.total - kept.length) { partial = undefined; throw new Error(`Split GRIB object ${url} sent more than its ${kept.total} bytes`); }
        kept.chunks.push(chunk); kept.length += chunk.byteLength;
      });
    }, body => {
      const kept = partial;
      if (!kept) return body;
      if (kept.length !== kept.total) throw new Error(`Split GRIB object ${url} ended at ${kept.length} of ${kept.total} bytes`);
      return resume ? Buffer.concat(kept.chunks, kept.total) : body;
    }, () => {
      options.connection.primaryConnected = true;
      clearTimeout(noConnectTimer);
    });
  };
  let buffer: Uint8Array, tries = 0, failedTries = 0, lastFailure: unknown;
  try {
    buffer = await pRetry(async attempt => {
      tries = attempt;
      if (attempt > 1) stats.retries += 1;
      const started = performance.now();
      try { return await primary(objectSignal); }
      catch (error) { if (!deadline.aborted && !noConnect?.signal.aborted) { failedTries += 1; lastFailure = error; } throw retriable(error); }
      finally { stats.downloadMs += performance.now() - started; }
    }, { retries: MAX_TRANSFER_ATTEMPTS - 1, minTimeout: timing.backoffMs, randomize: true, signal: objectSignal,
      shouldConsumeRetry: ({ error }) => !connectFailure(error),
      onFailedAttempt: async ({ error, retriesLeft }) => {
        if (!connectFailure(error) || retriesLeft === 0) return;
        stats.connectWaits += 1;
        await delay(timing.connectRetryMs, undefined, { signal: objectSignal });
      },
      shouldRetry: ({ error }) => !(error instanceof InvalidSplitGribResponse) });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof InvalidSplitGribResponse) throw error;
    // The failure log must name the object and why its tries failed; a bare timeout reason says neither.
    // Past the object deadline p-retry throws the deadline's reason; the last finished try says why the earlier tries failed.
    const plural = (count: number) => `${count} ${count === 1 ? 'try' : 'tries'}`;
    const failureDetail = lastFailure === undefined ? '' : `; last failure: ${transferFailure(lastFailure)}`;
    const message = noConnect?.signal.aborted
      ? `Split GRIB object ${url} made no connection within ${timing.initialConnectDeadlineMs / 1000} s after ${plural(tries)} (${failedTries} failed, ${tries - failedTries} cut off)${failureDetail}`
      : deadline.aborted
        ? `Split GRIB object ${url} passed its ${timing.deadlineMs / 1000} s deadline after ${plural(tries)} (${failedTries} failed, ${tries - failedTries} cut off${resumes ? `, ${resumes} resumed` : ''}${partial?.length ? `, ${partial.length} of ${partial.total} bytes kept` : ''})${failureDetail}`
        : `Split GRIB object ${url} failed after ${plural(tries)}: ${transferFailure(error)}`;
    throw new Error(message, { cause: lastFailure ?? error });
  } finally {
    clearTimeout(noConnectTimer);
  }
  options.signal?.throwIfAborted();
  const decoded = await timedDecode(buffer);
  options.signal?.throwIfAborted();
  return await keep(buffer, decoded);
}

type WindowField = Pick<DecodedSplitGribField, 'values' | 'missing' | 'product'> & Partial<Pick<DecodedSplitGribField, 'representation'>>;

/** Recover the configured trailing flux mean and orientation. */
export function recoverSplitGribFlux(source: SplitSource, role: 'sensibleHeatFlux' | 'latentHeatFlux',
  current: WindowField, previous: WindowField | null, hour: number
): { readonly values: Float32Array; readonly missing: Uint8Array } {
  return recoverWindow(source, current, previous, hour, 'mean', source.upstream.fields[role].scale);
}

function recoverWindow(source: SplitSource, current: WindowField, previous: WindowField | null, hour: number,
  statistic: 'mean' | 'accumulation', outputSign: 1 | -1 = 1
): { readonly values: Float32Array; readonly missing: Uint8Array } {
  if (!Number.isInteger(hour) || hour < 1) {
    throw new Error(`Split GRIB window recovery requires forecast hour >= 1, got ${hour}`);
  }
  const start = sourceWindowStart(source.model.forecast, hour), previousHour = hour - sourceIntervalHours(source.model.forecast, hour);
  if (previousHour > start && !previous) {
    throw new Error(`Split GRIB window recovery for f${hour} requires companion f${hour - sourceIntervalHours(source.model.forecast, hour)}`);
  }
  return recoverTrailingWindow({
    currentValues: current.values,
    currentMissing: current.missing,
    companionValues: previousHour > start ? previous!.values : null,
    companionMissing: previousHour > start ? previous!.missing : null,
    currentHours: hour - start,
    previousHours: previousHour - start,
    statistic,
    packingErrorCurrent: current.representation?.packingError ?? 0,
    packingErrorPrevious: previous?.representation?.packingError ?? 0,
    outputSign
  });
}

function frameValues({ values }: DecodedSplitGribField): Float32Array {
  if (!(values instanceof Float32Array)) throw new Error('Split GRIB frame values require Float32 data');
  return values;
}

type FieldValues = Pick<DecodedSplitGribField, 'values' | 'missing'>;

/** Bulk Richardson boundary-layer depth above terrain; levels ascend from the ground. */
function deriveBoundaryLayerHeight(output: AuxField, geometry: Pick<SplitGribStaticGeometryCache, 'terrainM' | 'missingTerrain' | 'hgtM' | 'missingHgt'>,
  levels: Record<'temperature' | 'pressure' | 'humidity' | 'u' | 'v', readonly FieldValues[]>
): void {
  const column = Array.from({ length: levels.temperature.length }, () => ({ heightM: NaN, temperatureK: NaN, pressureHpa: NaN, specificHumidityKgKg: NaN, uMps: NaN, vMps: NaN }));
  for (let i = 0; i < output.values.length; i++) {
    let valid = !geometry.missingTerrain[i];
    for (let k = 0; valid && k < column.length; k++) {
      valid = !geometry.missingHgt[k]![i] && !levels.temperature[k]!.missing[i] && !levels.pressure[k]!.missing[i]
        && !levels.humidity[k]!.missing[i] && !levels.u[k]!.missing[i] && !levels.v[k]!.missing[i];
      const level = column[k]!;
      level.heightM = geometry.hgtM[k]![i]!; level.temperatureK = levels.temperature[k]!.values[i]!; level.pressureHpa = levels.pressure[k]!.values[i]! / 100;
      level.specificHumidityKgKg = levels.humidity[k]!.values[i]!; level.uMps = levels.u[k]!.values[i]!; level.vMps = levels.v[k]!.values[i]!;
    }
    const depth = valid ? bulkRichardsonBoundaryLayerHeightM(geometry.terrainM[i]!, column) : NaN;
    output.values[i] = depth;
    output.missing[i] = Number.isFinite(depth) ? 0 : 1;
  }
}

/** Build midpoint heights from configured interfaces and verify ground agreement. */
function computeSplitGribModelLevelHeights(source: SplitSource,
  hsurf: FieldValues,
  halfLevelsByLevel: ReadonlyMap<number, FieldValues>,
  modelLevels: readonly number[] = source.modelLevels
): { readonly hgtM: Float32Array[]; readonly missingHgt: Uint8Array[] } {
  const count = hsurf.values.length;
  const bottomHalfLevel = source.halfLevels.at(-1)!;
  const bottomHalf = halfLevelsByLevel.get(bottomHalfLevel);
  if (!bottomHalf) {
    throw new Error(`Split GRIB static geometry requires HHL half-level ${bottomHalfLevel}`);
  }

  for (let i = 0; i < count; i += 1) {
    if (hsurf.missing[i] === 0 && bottomHalf.missing[i] === 0) {
      const diff = Math.abs(bottomHalf.values[i]! - hsurf.values[i]!);
      if (diff > 1.0) {
        throw new Error(
          `Split GRIB HHL level ${bottomHalfLevel} (${bottomHalf.values[i]}) disagrees with HSURF (${hsurf.values[i]}) at active cell ${i}`
        );
      }
    }
  }

  const hgtM: Float32Array[] = [];
  const missingHgt: Uint8Array[] = [];

  for (const level of modelLevels) {
    const upper = halfLevelsByLevel.get(level);
    const lower = halfLevelsByLevel.get(level + 1);
    if (!upper || !lower) {
      throw new Error(`Split GRIB missing HHL half-level ${level} or ${level + 1}`);
    }
    const levelHgt = new Float32Array(count);
    const levelMissing = new Uint8Array(count);

    for (let i = 0; i < count; i += 1) {
      if (
        upper.missing[i] !== 0 ||
        lower.missing[i] !== 0 ||
        !Number.isFinite(upper.values[i]!) ||
        !Number.isFinite(lower.values[i]!)
      ) {
        levelHgt[i] = NaN;
        levelMissing[i] = 1;
        continue;
      }
      const upperM = upper.values[i]!;
      const lowerM = lower.values[i]!;
      if (upperM <= lowerM) {
        throw new Error(
          `Split GRIB HHL half-levels inverted at level ${level} (upper=${upperM}, lower=${lowerM})`
        );
      }
      levelHgt[i] = 0.5 * (upperM + lowerM);
      levelMissing[i] = 0;
    }

    hgtM.push(levelHgt);
    missingHgt.push(levelMissing);
  }

  return { hgtM, missingHgt };
}


export async function createSplitGribAcquisitionSession(source: SplitSource, options: SplitGribAcquisitionOptions) {
  options.signal?.throwIfAborted();
  const baseUrl = options.baseUrl;
  const maxConcurrency = source.upstream.nativeGrid ? DEFAULT_CONCURRENCY : MAX_CONCURRENCY;
  const concurrency = options.concurrency ?? source.upstream.fetchConcurrency ?? DEFAULT_CONCURRENCY;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > maxConcurrency) throw new Error(`Split GRIB concurrency must be an integer from 1 to ${maxConcurrency}`);
  const activeIndices = copySourceIndices(options.activeIndices, source.grid.width * source.grid.height);
  const cycle = validateSplitGribCycle(source, options.cycle ?? await discoverSplitGribRun(source, { baseUrl, fetchImpl: options.fetchImpl, signal: options.signal }));

  const stats: SplitGribTransportStats = {
    downloads: 0,
    cacheHits: 0,
    downloadedBytes: 0,
    retries: 0,
    downloadMs: 0,
    decodeMs: 0,
    mirrorDownloads: 0,
    mirrorFallbacks: 0,
    resumes: 0,
    connectWaits: 0
  };
  // A test or fixture base URL replaces every host, so mirrors apply only to the configured upstream.
  const mirrors = baseUrl ? [] : (source.upstream.mirrorUrlTemplates ?? []).map(template => ({ template, health: { tries: 0, failures: 0 } }));
  const connection = { primaryConnected: false };

  let staticGeometryPromise: Promise<SplitGribStaticGeometryCache> | null = null;
  let nativeMappingPromise: Promise<{ indices: Uint32Array; receipts: SplitGribObjectReceipt[]; sha256: string }> | null = null;
  let j2kPoolPromise: Promise<J2kDecoderPool> | null = null;
  let closingPromise: Promise<void> | null = null;
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const closeJ2kPool = async (): Promise<void> => {
    const pending = j2kPoolPromise;
    j2kPoolPromise = null;
    if (pending) {
      const pool = await pending.catch(() => null);
      await pool?.close();
    }
  };
  signal.addEventListener('abort', () => { void closeJ2kPool(); }, { once: true });
  // Whole-image decodes (any session past the region-decode limit) run fastest in OpenJPEG's WASM build;
  // a few-point session keeps the pure-TypeScript codec, the only one that decodes a region.
  const j2kCodec = activeIndices.length > MAX_REGION_DECODE_POINTS ? 'wasm' as const : 'j2k' as const;
  const getJ2kPool = (): Promise<J2kDecoderPool> => {
    signal.throwIfAborted();
    return j2kPoolPromise ??= createNodeJ2kDecoderPool({ size: Math.min(concurrency, 4), codec: j2kCodec }).then(async pool => {
      if (signal.aborted) {
        await pool.close();
        signal.throwIfAborted();
      }
      return pool;
    }, error => {
      j2kPoolPromise = null;
      throw error;
    });
  };
  let active: Promise<NormalizedFrame> | undefined;
  const fluxCache = new Map<
    string,
    Promise<{ readonly decoded: DecodedSplitGribField; readonly receipt: SplitGribObjectReceipt }>
  >();
  const isIsobaric = source.model.capabilities.verticalCoordinate === 'isobaric';
  const needsWindRotation = source.grid.kind === 'rotated-latlon' &&
    Boolean(source.upstream.auxSurface?.u10mMps || source.upstream.auxLevels?.uWindMps);
  let windRotations: { cos: Float32Array; sin: Float32Array } | null = needsWindRotation ? (() => {
    const geometry = prepareGridGeometry(source.grid);
    const width = source.grid.width;
    const cos = new Float32Array(activeIndices.length);
    const sin = new Float32Array(activeIndices.length);
    for (let i = 0; i < activeIndices.length; i++) {
      const cell = activeIndices[i]!;
      const x = cell % width, y = (cell - x) / width;
      const geo = geometry.gridToGeographic(x, y);
      const metrics = geo ? geometry.rotationAndMetrics(geo.lat, geo.lon) : null;
      if (!metrics) throw new Error(`Invalid rotated wind metrics at active cell ${cell}`);
      cos[i] = metrics.cos;
      sin[i] = metrics.sin;
    }
    return { cos, sin };
  })() : null;

  // MeteoSwiss: each object is read once per session, split into its messages, and cached per message key, so the
  // per-level loads below always read the cache. Reads queue behind STAC_OBJECT_CONCURRENCY to bound memory.
  const stac = source.upstream.stac;
  const stacResolver = stac ? createStacResolver(source, cycle, { fetchImpl: options.fetchImpl, signal }) : undefined;
  const stacReads = new Map<string, Promise<void>>(), stacFetched = new Set<string>();
  let stacSlots = STAC_OBJECT_CONCURRENCY;
  const stacWaiters: (() => void)[] = [];
  const withStacSlot = async <T>(work: () => Promise<T>): Promise<T> => {
    while (stacSlots === 0) await new Promise<void>(resolve => stacWaiters.push(resolve));
    stacSlots -= 1;
    try { return await work(); } finally { stacSlots += 1; stacWaiters.shift()?.(); }
  };
  const keepStacMessage = async (key: string, message: Uint8Array): Promise<void> => {
    const path = splitGribCachePath(options.cacheDir, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, message, signal);
    stacFetched.add(key);
  };
  const readStacObject = async (field: string, hour: number, objectKey: string): Promise<void> => {
    const started = performance.now();
    let bytes: number;
    if (source.specs[field]!.kind === 'time-invariant') {
      const vertical = objectKey === stacAssetKey(stac!, stac!.verticalConstants);
      const read = await readAllMessages(await stacResolver!.asset(vertical ? stac!.verticalConstants : stac!.horizontalConstants), { fetchImpl: options.fetchImpl, signal });
      bytes = read.bytes;
      const constants = Object.values(source.specs).filter(spec => spec.kind === 'time-invariant');
      const needed = new Set((vertical ? source.halfLevels.map(level => ({ field: source.fields.halfLevelHeight!, level }))
        : constants.filter(spec => spec.field !== source.fields.halfLevelHeight).map(spec => ({ field: spec.field, level: null })))
        .map(({ field, level }) => splitGribFieldUrl(source, field, cycle, { level })));
      const written = new Set<string>();
      for (const message of read.messages) {
        const [parsed] = parseFields(message), product = parsed && parseProduct(parsed.section4);
        const spec = product && constants.find(candidate => candidate.discipline === parsed.discipline
          && candidate.parameterCategory === product.parameterCategory && candidate.parameterNumber === product.parameterNumber
          && candidate.firstFixedSurfaceType === product.typeOfFirstFixedSurface);
        if (!spec) continue;
        const level = spec.field === source.fields.halfLevelHeight ? product.scaledValueOfFirstFixedSurface : null;
        if (level !== null && !source.halfLevels.includes(level!)) continue;
        const key = splitGribFieldUrl(source, spec.field, cycle, { level: level ?? null });
        if (!needed.has(key)) continue;
        if (written.has(key)) throw new Error(`MeteoSwiss constants hold two messages for ${key}`);
        await keepStacMessage(key, message);
        written.add(key);
      }
      const absent = [...needed].filter(key => !written.has(key));
      if (absent.length) throw new Error(`MeteoSwiss constants lack ${absent.slice(0, 3).join(', ')}`);
    } else {
      const kind = source.specs[field]!.kind;
      const levels = kind === 'model-level' ? source.modelLevels : kind === 'half-level' ? source.halfLevels : [null];
      const count = kind === 'model-level' ? stac!.levelCount : kind === 'half-level' ? stac!.levelCount + 1 : 1;
      const read = await readUniformMessages(await stacResolver!.object(field, hour), count, levels.map(level => level === null ? 0 : level - 1),
        { fetchImpl: options.fetchImpl, signal });
      bytes = read.bytes;
      for (const level of levels) await keepStacMessage(splitGribFieldUrl(source, field, cycle, { hour, level }), read.messages.get(level === null ? 0 : level - 1)!);
    }
    stats.downloads += 1;
    stats.downloadedBytes += bytes;
    stats.downloadMs += performance.now() - started;
  };
  const stageStacField = async (field: string, hour: number, key: string): Promise<void> => {
    if (options.readOnlyCache || options.offline || await access(splitGribCachePath(options.cacheDir, key)).then(() => true, () => false)) return;
    const objectKey = key.split('#')[0]!;
    let pending = stacReads.get(objectKey);
    if (!pending) {
      pending = withStacSlot(() => readStacObject(field, hour, objectKey)).catch(error => { stacReads.delete(objectKey); throw error; });
      stacReads.set(objectKey, pending);
    }
    await pending;
  };

  const loadDecodedField = async (
    field: string,
    hour: number,
    level: number | null = null,
    target?: { values: Float32Array; missing: Uint8Array },
    indices?: Uint32Array
  ): Promise<{ readonly decoded: DecodedSplitGribField; readonly receipt: SplitGribObjectReceipt }> => {
    const selected = indices ?? (source.upstream.nativeGrid ? (await getNativeMapping()).indices : activeIndices);
    const url = splitGribFieldUrl(source, field, cycle, { hour, level, baseUrl });
    if (stac) await stageStacField(field, hour, url);
    const location: SplitGribObjectLocation = { url, mirrors: mirrors.map(({ template, health }) => ({
      url: splitGribFieldUrl(source, field, cycle, { hour, level, urlTemplate: template }), mirror: health })) };
    const spec = source.specs[field]!;
    const normalization = spec.normalization;
    const native = source.upstream.nativeGrid;
    const coordinateLimit = native ? (field === native.latitude.field ? 90 : field === native.longitude.field ? 180 : null) : null;
    const { decoded, compressedBytes, sha256, cacheHit } = await loadSplitGribField(
      location,
      options.cacheDir,
      stats,
      { fetchImpl: options.fetchImpl, signal, readOnlyCache: options.readOnlyCache || Boolean(stac), offline: options.offline, timing: options.transferTiming, connection,
        countCacheHit: !stacFetched.has(url) },
      async bytes => {
        const decoded = await decodeSplitGribFieldAsync(source, bytes, selected, target, {
          sentinel: spec.sentinel,
          j2kPool: getJ2kPool
        });
        verifySplitGribFieldMetadata(source, decoded, field, cycle, { hour, level });
        if (coordinateLimit !== null) for (let i = 0; i < decoded.values.length; i++) {
          if (decoded.missing[i] || !Number.isFinite(decoded.values[i]) || Math.abs(decoded.values[i]!) > coordinateLimit) {
            throw new Error(`Invalid native coordinate ${field} at cell ${selected[i]}`);
          }
        }
        return decoded;
      }
    );
    return {
      decoded,
      receipt: {
        field,
        hour,
        level,
        url,
        compressedBytes,
        expandedBytes: decoded.expandedBytes,
        sha256,
        cacheHit: stac ? !stacFetched.has(url) : cacheHit,
        ...(normalization ? { normalization } : {})
      }
    };
  };

  const getNativeMapping = () => nativeMappingPromise ??= (async () => {
    const native = source.upstream.nativeGrid!;
    const indices = Uint32Array.from({ length: native.pointCount }, (_, i) => i);
    const latitude = await loadDecodedField(native.latitude.field, 0, null, undefined, indices);
    const longitude = await loadDecodedField(native.longitude.field, 0, null, undefined, indices);
    signal.throwIfAborted();
    if (source.grid.kind !== 'regular-latlon') throw new Error('Native mapping requires a regular-latlon output grid');
    const mapping = prepareNativeMapping(source.grid, activeIndices, latitude.decoded.values, longitude.decoded.values, native.maxMappingDistanceM);
    return { indices: mapping, receipts: [latitude.receipt, longitude.receipt], sha256: sha256(new Uint8Array(mapping.buffer)) };
  })().catch(error => { nativeMappingPromise = null; throw error; });

  const getFluxField = (
    field: string,
    hour: number
  ): Promise<{ readonly decoded: DecodedSplitGribField; readonly receipt: SplitGribObjectReceipt }> => {
    const key = `${field}:${hour}`;
    const existing = fluxCache.get(key);
    if (existing) {
      return existing;
    }
    const pending = loadDecodedField(field, hour, null).catch(error => {
      fluxCache.delete(key);
      throw error;
    });
    fluxCache.set(key, pending);
    return pending;
  };

  const getStaticGeometry = (): Promise<SplitGribStaticGeometryCache> => {
    if (staticGeometryPromise) {
      return staticGeometryPromise;
    }
    staticGeometryPromise = (async () => {
      const hsurfRes = await loadDecodedField(source.fields.staticTerrain, 0, null);
      const mappingReceipts = source.upstream.nativeGrid ? (await getNativeMapping()).receipts : [];
      if (isIsobaric) {
        return {
          cycle,
          terrainM: frameValues(hsurfRes.decoded),
          missingTerrain: hsurfRes.decoded.missing,
          hgtM: [],
          missingHgt: [],
          receipts: [...mappingReceipts, hsurfRes.receipt]
        };
      }
      const hhlResults = await runConcurrent(source.halfLevels, concurrency, level =>
        loadDecodedField(source.fields.halfLevelHeight!, 0, level)
      );
      const halfMap = new Map<number, DecodedSplitGribField>();
      for (let i = 0; i < source.halfLevels.length; i += 1) {
        halfMap.set(source.halfLevels[i]!, hhlResults[i]!.decoded);
      }
      const { hgtM, missingHgt } = computeSplitGribModelLevelHeights(source,
        hsurfRes.decoded,
        halfMap,
        source.modelLevels
      );
      return {
        cycle,
        terrainM: frameValues(hsurfRes.decoded),
        missingTerrain: hsurfRes.decoded.missing,
        hgtM,
        missingHgt,
        receipts: [...mappingReceipts, hsurfRes.receipt, ...hhlResults.map(r => r.receipt)]
      };
    })().catch(error => {
      staticGeometryPromise = null;
      throw error;
    });
    return staticGeometryPromise;
  };

  const scaleInstantaneousFlux = (role: 'sensibleHeatFlux' | 'latentHeatFlux', decoded: DecodedSplitGribField): { readonly values: Float32Array; readonly missing: Uint8Array } => {
    const scale = source.upstream.fields[role].scale;
    const values = frameValues(decoded);
    const missing = decoded.missing;
    for (let i = 0; i < values.length; i++) {
      if (missing[i] || !Number.isFinite(values[i]!)) {
        values[i] = NaN;
        missing[i] = 1;
      } else {
        const scaled = values[i]! * scale;
        values[i] = Object.is(scaled, -0) ? 0 : scaled;
      }
    }
    return { values, missing };
  };

  const acquireFrame = async (hour: number, target?: NormalizedFrameTarget): Promise<NormalizedFrame> => {
    const previousHour = hour - sourceIntervalHours(source.model.forecast, hour);
    for (const key of fluxCache.keys()) if (!key.endsWith(`:${previousHour}`)) fluxCache.delete(key);
    const staticGeom = await getStaticGeometry();
    const levels = source.levels;
    const instantaneousFluxes = source.specs[source.fields.sensibleHeatFlux]!.templateNumber === 0 &&
      source.specs[source.fields.latentHeatFlux]!.templateNumber === 0;
    const windowNeedsCompanion = previousHour > sourceWindowStart(source.model.forecast, hour);
    const fluxNeedsCompanion = !instantaneousFluxes && windowNeedsCompanion;
    const resetHours = source.model.forecast.statisticsResetHours;
    const retainCompanion = resetHours === null || hour % resetHours !== 0;
    const { auxSurface, auxLevels } = createAuxiliaryTargets(activeIndices.length, levels.length,
      [...Object.keys(source.upstream.auxSurface ?? {}), ...Object.keys(source.upstream.derivedSurface ?? {})] as AuxSurfaceId[],
      Object.keys(source.upstream.auxLevels ?? {}) as AuxLevelId[], target);
    const auxiliaryTargets = new Map<string, AuxField>();
    const auxiliaryRequests = [
      ...Object.entries(source.upstream.auxSurface ?? {}).map(([id, spec]) => {
        auxiliaryTargets.set(`${spec.field}:null`, auxSurface[id as AuxSurfaceId]!);
        return { field: spec.field, hour, level: null };
      }),
      ...Object.entries(source.upstream.auxLevels ?? {}).flatMap(([id, spec]) => spec.kind === 'half-level' ? [] : levels.map((level, index) => {
        auxiliaryTargets.set(`${spec.field}:${level}`, auxLevels[id as AuxLevelId]![index]!);
        return { field: spec.field, hour, level };
      }))
    ];
    // Half-level w decodes into its own buffers, then averages onto the full levels below.
    const halfLevelW = source.upstream.auxLevels?.omegaPaS?.kind === 'half-level' ? source.upstream.auxLevels.omegaPaS : undefined;
    const halfLevelRequests = halfLevelW ? source.halfLevels.map(level => ({ field: halfLevelW.field, hour, level })) : [];

    const surfaceFields = [source.fields.surfacePressure, source.fields.temperature2m, source.fields.specificHumidity2m, source.fields.sensibleHeatFlux, source.fields.latentHeatFlux];
    const precipitationField = source.model.layers.includes('precip-rate') ? source.fields.precipitation : undefined;
    const precipitationNeedsCompanion = Boolean(precipitationField) && windowNeedsCompanion;
    const precipitationRequests = precipitationField ? [
      { field: precipitationField, hour, level: null },
      ...(precipitationNeedsCompanion ? [{ field: precipitationField, hour: previousHour, level: null }] : [])
    ] : [];
    const profileFields = isIsobaric
      ? [source.fields.height!, source.fields.temperature]
      : [source.fields.temperature, source.fields.pressure!];
    const requests = [
      ...surfaceFields.map(field => ({ field, hour, level: null })),
      ...(fluxNeedsCompanion ? [source.fields.sensibleHeatFlux, source.fields.latentHeatFlux].map(field => ({ field, hour: previousHour, level: null })) : []),
      ...profileFields.flatMap(field => levels.map(level => ({ field, hour, level }))),
      ...precipitationRequests,
      ...auxiliaryRequests,
      ...halfLevelRequests
    ];
    const fields = await runConcurrent(requests, concurrency, request => {
      const isStatisticalWindow = ((request.field === source.fields.sensibleHeatFlux || request.field === source.fields.latentHeatFlux) && !instantaneousFluxes) || request.field === precipitationField;
      if (isStatisticalWindow && (request.hour === previousHour || retainCompanion)) {
        return getFluxField(request.field, request.hour);
      }
      return loadDecodedField(request.field, request.hour, request.level, auxiliaryTargets.get(`${request.field}:${request.level}`) ?? (target ? (() => {
        if (request.field === source.fields.surfacePressure) return { values: target.surfacePressurePa, missing: target.missing.surfacePressure };
        if (request.field === source.fields.temperature2m) return { values: target.temp2mK, missing: target.missing.temp2m };
        if (request.field === source.fields.specificHumidity2m) return { values: target.specificHumidity2mKgKg, missing: target.missing.humidity2m };
        if (request.field === source.fields.sensibleHeatFlux) return instantaneousFluxes ? { values: target.sensibleHeatFluxWm2, missing: target.missing.sensibleHeatFlux } : undefined;
        if (request.field === source.fields.latentHeatFlux) return instantaneousFluxes ? { values: target.latentHeatFluxWm2, missing: target.missing.latentHeatFlux } : undefined;
        if (request.field === precipitationField || request.field === halfLevelW?.field) return undefined;
        const index = levels.indexOf(request.level!);
        if (request.field === source.fields.height) return { values: target.hgtM[index]!, missing: target.missing.hgt[index]! };
        return request.field === source.fields.temperature ? { values: target.tempK[index]!, missing: target.missing.temp[index]! }
          : { values: target.pressurePa![index]!, missing: target.missing.pressure![index]! };
      })() : undefined));
    });
    const [psRes, t2mRes, qv2mRes, ashflCurr, alhflCurr] = fields;
    if (source.upstream.fields.specificHumidity2m.conversion === 'dewpoint-to-specific-humidity') {
      const humidity = qv2mRes.decoded, pressure = psRes.decoded;
      for (let i = 0; i < humidity.values.length; i++) {
        const q = humidity.missing[i] || pressure.missing[i] ? NaN
          : specificHumidityFromDewPointKgKg(kelvinToCelsius(humidity.values[i]!), pressure.values[i]! / 100);
        humidity.values[i] = q;
        humidity.missing[i] = Number.isFinite(q) ? 0 : 1;
      }
    }
    const ashflPrev = fluxNeedsCompanion ? fields[surfaceFields.length] : null;
    const alhflPrev = fluxNeedsCompanion ? fields[surfaceFields.length + 1] : null;
    const profileOffset = surfaceFields.length + (fluxNeedsCompanion ? 2 : 0);
    const firstProfileResults = fields.slice(profileOffset, profileOffset + levels.length);
    const secondProfileResults = fields.slice(profileOffset + levels.length, profileOffset + 2 * levels.length);
    const precipitationIndex = profileOffset + 2 * levels.length;
    const precipitation = precipitationField ? recoverWindow(source, fields[precipitationIndex]!.decoded,
      precipitationNeedsCompanion ? fields[precipitationIndex + 1]!.decoded : null, hour, 'accumulation') : undefined;
    if (halfLevelW) {
      const halfOffset = requests.length - halfLevelRequests.length;
      const w = (level: number) => fields[halfOffset + source.halfLevels.indexOf(level)]!.decoded;
      for (let index = 0; index < levels.length; index++) {
        const upper = w(levels[index]!), lower = w(levels[index]! + 1), output = auxLevels.omegaPaS![index]!;
        const temperature = firstProfileResults[index]!.decoded, pressure = secondProfileResults[index]!.decoded, humidity = auxLevels.spfhKgKg?.[index];
        for (let i = 0; i < output.values.length; i++) {
          let value = NaN;
          if (!upper.missing[i] && !lower.missing[i] && !temperature.missing[i] && !pressure.missing[i]) {
            const q = humidity && !humidity.missing[i] ? humidity.values[i]! : 0;
            value = omegaFromGeometricWPaS((upper.values[i]! + lower.values[i]!) / 2, pressure.values[i]! / 100, kelvinToCelsius(temperature.values[i]!), q >= 0 && q < 1 ? q : 0);
          }
          output.values[i] = value;
          output.missing[i] = Number.isFinite(value) ? 0 : 1;
        }
      }
    }
    for (const [configured, output] of [[source.upstream.auxSurface, auxSurface], [source.upstream.auxLevels, auxLevels]] as const) {
      for (const [name, spec] of Object.entries(configured ?? {})) {
        const selected = output[name as keyof typeof output] as AuxField | readonly AuxField[];
        for (const field of Array.isArray(selected) ? selected : [selected as AuxField]) {
          if (spec.scale !== 1) for (let i = 0; i < field.values.length; i++) if (!field.missing[i]) field.values[i] *= spec.scale;
        }
      }
    }
    const gridRelativeByKey = new Map<string, boolean>();
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i]!, grid = fields[i]!.decoded.grid;
      gridRelativeByKey.set(`${req.field}:${req.level}`, grid.kind === 'rotated-latlon' && grid.uvRelativeToGrid);
    }
    const shouldRotatePair = (uField: string | undefined, vField: string | undefined, level: number | null): boolean => {
      if (!uField || !vField || source.grid.kind !== 'rotated-latlon') return false;
      const uRel = gridRelativeByKey.get(`${uField}:${level}`) ?? false;
      const vRel = gridRelativeByKey.get(`${vField}:${level}`) ?? false;
      if (uRel !== vRel) throw new Error(`Split GRIB wind component uvRelativeToGrid mismatch for ${uField}/${vField}`);
      return uRel;
    };
    const normalizeWind = (u: AuxField | undefined, v: AuxField | undefined, rotate: boolean) => {
      if (!u || !v) return;
      for (let i = 0; i < activeIndices.length; i++) {
        if (u.missing[i] || v.missing[i] || !Number.isFinite(u.values[i]) || !Number.isFinite(v.values[i])) {
          u.missing[i] = v.missing[i] = 1; u.values[i] = v.values[i] = NaN;
        } else if (rotate && windRotations) {
          const earth = gridVectorToEarth(u.values[i]!, v.values[i]!, { cos: windRotations.cos[i]!, sin: windRotations.sin[i]! });
          u.values[i] = earth.east;
          v.values[i] = earth.north;
        }
      }
    };
    normalizeWind(auxSurface.u10mMps, auxSurface.v10mMps, shouldRotatePair(source.upstream.auxSurface?.u10mMps?.field, source.upstream.auxSurface?.v10mMps?.field, null));
    for (let i = 0; i < levels.length; i++) {
      normalizeWind(auxLevels.uWindMps?.[i], auxLevels.vWindMps?.[i], shouldRotatePair(source.upstream.auxLevels?.uWindMps?.field, source.upstream.auxLevels?.vWindMps?.field, levels[i]!));
    }

    if (source.upstream.derivedSurface) deriveBoundaryLayerHeight(auxSurface.pblHeightM!, staticGeom,
      { temperature: firstProfileResults.map(result => result.decoded), pressure: secondProfileResults.map(result => result.decoded),
        humidity: auxLevels.spfhKgKg as readonly AuxField[], u: auxLevels.uWindMps as readonly AuxField[], v: auxLevels.vWindMps as readonly AuxField[] });

    const sensible = instantaneousFluxes
      ? scaleInstantaneousFlux('sensibleHeatFlux', ashflCurr.decoded)
      : recoverSplitGribFlux(source, 'sensibleHeatFlux', ashflCurr.decoded, ashflPrev?.decoded ?? null, hour);
    const latent = instantaneousFluxes
      ? scaleInstantaneousFlux('latentHeatFlux', alhflCurr.decoded)
      : recoverSplitGribFlux(source, 'latentHeatFlux', alhflCurr.decoded, alhflPrev?.decoded ?? null, hour);
    if (target) {
      target.terrainM.set(staticGeom.terrainM); target.missing.terrain.set(staticGeom.missingTerrain);
      if (!isIsobaric) {
        for (let i = 0; i < staticGeom.hgtM.length; i++) { target.hgtM[i]!.set(staticGeom.hgtM[i]!); target.missing.hgt[i]!.set(staticGeom.missingHgt[i]!); }
      }
      if (!instantaneousFluxes) {
        target.sensibleHeatFluxWm2.set(sensible.values); target.missing.sensibleHeatFlux.set(sensible.missing);
        target.latentHeatFluxWm2.set(latent.values); target.missing.latentHeatFlux.set(latent.missing);
      }
      if (precipitation && target.precipitationMmPerHour && target.missing.precipitation) {
        target.precipitationMmPerHour.set(precipitation.values); target.missing.precipitation.set(precipitation.missing);
      }
    }

    const cycleMs = Date.parse(cycle);
    const startIso = new Date(cycleMs + previousHour * 3_600_000).toISOString();
    const endIso = new Date(cycleMs + hour * 3_600_000).toISOString();
    const sourceStartIso = new Date(cycleMs + sourceWindowStart(source.model.forecast, hour) * 3_600_000).toISOString();
    const capturedAt = new Date().toISOString();
    const runStamp = formatSplitGribRunStamp(source, cycle);
    const precipitationOutput = precipitation && target?.precipitationMmPerHour && target.missing.precipitation
      ? { values: target.precipitationMmPerHour, missing: target.missing.precipitation } : precipitation;

    const hourlyReceipts: SplitGribObjectReceipt[] = fields.map(result => result.receipt);
    const commonFrame = {
      cycle,
      hour,
      validAt: endIso,
      capturedAt,
      grid: source.grid,
      activeIndices: new Uint32Array(activeIndices),
      terrainM: target?.terrainM ?? new Float32Array(staticGeom.terrainM),
      surfacePressurePa: frameValues(psRes.decoded),
      temp2mK: frameValues(t2mRes.decoded),
      specificHumidity2mKgKg: frameValues(qv2mRes.decoded),
      sensibleHeatFluxWm2: target?.sensibleHeatFluxWm2 ?? sensible.values,
      latentHeatFluxWm2: target?.latentHeatFluxWm2 ?? latent.values,
      ...(precipitationOutput ? { precipitationMmPerHour: precipitationOutput.values } : {}),
      ...(Object.keys(auxSurface).length ? { auxSurface } : {}),
      ...(Object.keys(auxLevels).length ? { auxLevels } : {}),
      intervals: {
        profileTime: endIso,
        fluxWindow: { start: startIso, end: endIso },
        fluxSourceWindow: instantaneousFluxes ? { start: endIso, end: endIso } : { start: sourceStartIso, end: endIso },
        ...(precipitation ? { precipitationWindow: { start: startIso, end: endIso }, precipitationSourceWindow: { start: sourceStartIso, end: endIso } } : {}),
        usedCompanion: fluxNeedsCompanion || precipitationNeedsCompanion
      }
    };

    const gridReceipt = source.upstream.nativeGrid ? {
      gridKind: 'regridded-regular-lat-lon',
      nativeGrid: { number: source.upstream.nativeGrid.number, uuid: source.upstream.nativeGrid.uuid, pointCount: source.upstream.nativeGrid.pointCount },
      remapping: { method: 'nearest-cell', maxDistanceM: source.upstream.nativeGrid.maxMappingDistanceM, sha256: (await getNativeMapping()).sha256 },
      ...(source.upstream.derivedSurface ? { derivedSurface: source.upstream.derivedSurface } : {})
    } : {
      gridKind: source.grid.kind
    };

    if (isIsobaric) {
      const hgtResults = firstProfileResults;
      const tempResults = secondProfileResults;
      const frame: IsobaricFrame = {
        ...commonFrame,
        pressureLevelsHpa: [...source.pressureLevelsHpa],
        hgtM: target?.hgtM ?? hgtResults.map(r => frameValues(r.decoded)),
        tempK: target?.tempK ?? tempResults.map(r => frameValues(r.decoded)),
        missing: {
          terrain: target?.missing.terrain ?? new Uint8Array(staticGeom.missingTerrain),
          surfacePressure: psRes.decoded.missing,
          temp2m: t2mRes.decoded.missing,
          humidity2m: qv2mRes.decoded.missing,
          sensibleHeatFlux: target?.missing.sensibleHeatFlux ?? sensible.missing,
          latentHeatFlux: target?.missing.latentHeatFlux ?? latent.missing,
          ...(precipitationOutput ? { precipitation: precipitationOutput.missing } : {}),
          hgt: target?.missing.hgt ?? hgtResults.map(r => r.decoded.missing),
          temp: target?.missing.temp ?? tempResults.map(r => r.decoded.missing)
        },
        receipt: {
          schemaVersion: 1,
          provider: source.upstream.provider,
          model: source.model.modelId,
          ...gridReceipt,
          runStamp,
          cycle,
          hour,
          validAt: endIso,
          capturedAt,
          pressureLevelsHpa: [...source.pressureLevelsHpa],
          staticObjects: staticGeom.receipts.length,
          hourlyObjects: hourlyReceipts.length,
          objects: [...staticGeom.receipts, ...hourlyReceipts]
        }
      };
      return frame;
    }

    const modelTResults = firstProfileResults;
    const modelPResults = secondProfileResults;
    const frame: ModelLevelFrame = {
      ...commonFrame,
      pressurePa: modelPResults.map(r => frameValues(r.decoded)),
      hgtM: target?.hgtM ?? staticGeom.hgtM.map(arr => new Float32Array(arr)),
      tempK: modelTResults.map(r => frameValues(r.decoded)),
      missing: {
        terrain: target?.missing.terrain ?? new Uint8Array(staticGeom.missingTerrain),
        surfacePressure: psRes.decoded.missing,
        temp2m: t2mRes.decoded.missing,
        humidity2m: qv2mRes.decoded.missing,
        sensibleHeatFlux: target?.missing.sensibleHeatFlux ?? sensible.missing,
        latentHeatFlux: target?.missing.latentHeatFlux ?? latent.missing,
        ...(precipitationOutput ? { precipitation: precipitationOutput.missing } : {}),
        pressure: modelPResults.map(r => r.decoded.missing),
        hgt: target?.missing.hgt ?? staticGeom.missingHgt.map(arr => new Uint8Array(arr)),
        temp: modelTResults.map(r => r.decoded.missing)
      },
      receipt: {
        schemaVersion: 1,
        provider: source.upstream.provider,
        model: source.model.modelId,
        ...gridReceipt,
        runStamp,
        cycle,
        hour,
        validAt: endIso,
        capturedAt,
        modelLevels: [...source.modelLevels],
        staticObjects: staticGeom.receipts.length,
        hourlyObjects: hourlyReceipts.length,
        objects: [...staticGeom.receipts, ...hourlyReceipts]
      }
    };
    return frame;
  };

  return {
    cycle,
    /** Stage the cycle's compressed surface analysis for the shard workers. */
    async cacheTerrain() {
      return (await loadDecodedField(source.fields.staticTerrain, 0)).receipt;
    },
    /** Stage every constant the shards read (terrain, native coordinates, half-level heights), each checked on one cell. */
    async cacheStatics() {
      const one = Uint32Array.of(0), native = source.upstream.nativeGrid;
      const fields = [source.fields.staticTerrain, ...native ? [native.latitude.field, native.longitude.field] : []];
      const receipts = await runConcurrent(fields, concurrency, field => loadDecodedField(field, 0, null, undefined, one));
      const heights = source.fields.halfLevelHeight === undefined ? [] : await runConcurrent(source.halfLevels, concurrency,
        level => loadDecodedField(source.fields.halfLevelHeight!, 0, level, undefined, one));
      return [...receipts, ...heights].map(result => result.receipt);
    },
    get stats(): Readonly<SplitGribTransportStats> {
      return { ...stats };
    },
    async acquire(hour: number, target?: NormalizedFrameTarget): Promise<NormalizedFrame> {
      signal.throwIfAborted();
      if (!source.model.forecast.hours.includes(hour)) {
        throw new Error(`Unsupported Split GRIB forecast hour ${hour}`);
      }
      if (active) throw new Error('Split GRIB acquisition session already has an active frame');
      active = acquireFrame(hour, target);
      try {
        const frame = await active;
        signal.throwIfAborted();
        return frame;
      } finally {
        // Only this hour's pair can be reused as the next frame's companions.
        for (const key of fluxCache.keys()) if (!key.endsWith(`:${hour}`)) fluxCache.delete(key);
        // Decoder workers retain their WASM heaps between frames.
        await closeJ2kPool();
        active = undefined;
      }
    },
    close(): Promise<void> {
      controller.abort(new Error('Split GRIB acquisition session is closed'));
      return closingPromise ??= (async () => {
        await Promise.allSettled([active, closeJ2kPool()]);
        fluxCache.clear();
        staticGeometryPromise = null;
        nativeMappingPromise = null;
        windRotations = null;
      })();
    }
  };
}
