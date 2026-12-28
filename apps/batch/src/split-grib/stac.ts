import pRetry, { AbortError } from 'p-retry';
import * as z from 'zod';
import { sourceIntervalHours } from '@av/contracts';
import { readBoundedBody } from '../http-body.js';
import { runConcurrent } from '../concurrent.js';
import { retriable } from '../retriable.js';
import { sourceWindowStart } from '../source.js';
import { SPLIT_GRIB_USER_AGENT, type SplitSource } from './source.js';

/**
 * MeteoSwiss Open Data (STAC on data.geo.admin.ch) lookups. Each object's only readable URL is a pre-signed one from a
 * search item or a collection asset, so a session resolves URLs here and keys everything else on the stable object path.
 */

/** A search page holds at most 100 items; one variable of one cycle is at most 121 steps. */
const PAGE_LIMIT = 100;
const MAX_PAGES = 4;
const MAX_STAC_BYTES = 4 * 1024 * 1024;
const STAC_TIMEOUT_MS = 30_000;
const STAC_ATTEMPTS = 4;
const STAC_MISSING_CONCURRENCY = 4;

/** A STAC read that kept failing on its transport (timeouts, 5xx, 429): the cycle may still arrive. */
export class StacUnavailableError extends Error {}
class StacPermanentError extends Error {}

type StacConfig = NonNullable<SplitSource['upstream']['stac']>;

const asset = z.object({ href: z.string().url().startsWith('https://') });
const item = z.object({
  properties: z.object({
    'forecast:reference_datetime': z.string(),
    'forecast:horizon': z.string(),
    'forecast:variable': z.string(),
    'forecast:perturbed': z.boolean()
  }),
  assets: z.record(z.string(), asset)
});
const page = z.object({
  features: z.array(item),
  links: z.array(z.object({ rel: z.string(), body: z.record(z.string(), z.unknown()).optional() })).optional()
});
const assetList = z.object({ assets: z.array(asset.extend({ id: z.string() })) });

/** `P1DT09H00M00S` → 33. Only whole hours are accepted. */
function stacHorizonHours(horizon: string): number {
  const match = /^P(\d+)DT(\d{2})H00M00S$/.exec(horizon);
  if (!match) throw new Error(`Unsupported STAC forecast horizon ${horizon}`);
  return Number(match[1]) * 24 + Number(match[2]);
}

/** The run stamp in MeteoSwiss object names: `YYYYMMDDHHMM`. */
function stacRunStamp(cycleIso: string): string {
  return cycleIso.slice(0, 16).replace(/[-T:]/g, '');
}

/** The stable path of a field object: `{objectBaseUrl}{objectPrefix}-{run}-{hour}-{field}-ctrl.grib2`. */
export function stacObjectKey(stac: StacConfig, field: string, cycleIso: string, hour: number): string {
  return `${stac.objectBaseUrl}${stac.objectPrefix}-${stacRunStamp(cycleIso)}-${hour}-${field.toLowerCase()}-ctrl.grib2`;
}

/** The stable path of a collection asset. */
export function stacAssetKey(stac: StacConfig, assetId: string): string {
  return `${stac.staticBaseUrl}${assetId}`;
}

const withoutQuery = (href: string): string => { const url = new URL(href); return `${url.origin}${url.pathname}`; };

export interface StacOptions { readonly fetchImpl?: typeof fetch; readonly signal?: AbortSignal }

async function stacJson(url: string, init: RequestInit, options: StacOptions): Promise<unknown> {
  return await pRetry(async () => { try {
    const signal = AbortSignal.any([AbortSignal.timeout(STAC_TIMEOUT_MS), ...options.signal ? [options.signal] : []]);
    const response = await (options.fetchImpl ?? fetch)(url, { ...init, headers: { 'User-Agent': SPLIT_GRIB_USER_AGENT, ...init.headers }, signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const error = `HTTP ${response.status} for ${url}`;
      throw [408, 429, 500, 502, 503, 504].includes(response.status) ? new Error(error) : new AbortError(new StacPermanentError(error));
    }
    const body = await readBoundedBody(response, MAX_STAC_BYTES, reason => new AbortError(new StacPermanentError(`STAC response ${reason} from ${url}`)), signal);
    try { return JSON.parse(body.toString('utf8')) as unknown; } catch (error) { throw new AbortError(new StacPermanentError(`STAC response from ${url} is not JSON`, { cause: error })); }
  } catch (error) { throw error instanceof AbortError ? error : retriable(error); } },
  { retries: STAC_ATTEMPTS - 1, minTimeout: 1_000, randomize: true, signal: options.signal }).catch((error: unknown) => {
    options.signal?.throwIfAborted();
    throw error instanceof StacPermanentError ? error : new StacUnavailableError(`STAC ${url} unavailable: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  });
}

/**
 * Every published control step of one variable for one cycle, by forecast hour, with its signed URL. Each item must
 * name the requested cycle, variable and control run, and its asset path must be the object's stable key.
 */
async function searchStacVariable(stac: StacConfig, field: string, cycleIso: string, options: StacOptions = {}): Promise<Map<number, string>> {
  const steps = new Map<number, string>();
  let body: Record<string, unknown> = {
    collections: [stac.collection], 'forecast:reference_datetime': cycleIso, 'forecast:variable': field, 'forecast:perturbed': false, limit: PAGE_LIMIT
  };
  for (let pages = 0; ; pages++) {
    if (pages === MAX_PAGES) throw new Error(`STAC search for ${field} ${cycleIso} exceeded ${MAX_PAGES} pages`);
    const parsed = page.parse(await stacJson(`${stac.endpoint}/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, options));
    for (const feature of parsed.features) {
      const p = feature.properties;
      if (Date.parse(p['forecast:reference_datetime']) !== Date.parse(cycleIso) || p['forecast:variable'] !== field || p['forecast:perturbed']) {
        throw new Error(`STAC search for ${field} ${cycleIso} returned an item for another object`);
      }
      const hour = stacHorizonHours(p['forecast:horizon']), key = stacObjectKey(stac, field, cycleIso, hour);
      const href = Object.values(feature.assets).find(candidate => withoutQuery(candidate.href) === key)?.href;
      if (!href) throw new Error(`STAC item ${field} f${hour} of ${cycleIso} has no asset at ${key}`);
      steps.set(hour, href);
    }
    const next = parsed.links?.find(link => link.rel === 'next')?.body;
    if (!next || !parsed.features.length) return steps;
    body = { ...body, ...next };
  }
}

/** Signed URLs of the collection's static assets (constants files), by asset id. */
async function stacCollectionAssets(stac: StacConfig, options: StacOptions = {}): Promise<Map<string, string>> {
  const parsed = assetList.parse(await stacJson(`${stac.endpoint}/collections/${stac.collection}/assets`, { method: 'GET' }, options));
  const assets = new Map<string, string>();
  for (const { id, href } of parsed.assets) {
    if (withoutQuery(href) !== stacAssetKey(stac, id)) throw new Error(`STAC asset ${id} is served from ${withoutQuery(href)}`);
    assets.set(id, href);
  }
  return assets;
}

/** The time-dependent fields a source reads; constants are collection assets, not search items. */
function stacSearchFields(source: SplitSource): string[] {
  return Object.values(source.specs).filter(spec => spec.kind !== 'time-invariant').map(spec => spec.field).sort();
}

/** Fields whose trailing-window recovery also reads the preceding `sourceIntervalHours` step. */
function stacCompanionFields(source: SplitSource): Set<string> {
  const fields = new Set<string>();
  const instantaneousFluxes = source.specs[source.fields.sensibleHeatFlux]!.templateNumber === 0
    && source.specs[source.fields.latentHeatFlux]!.templateNumber === 0;
  if (!instantaneousFluxes) {
    fields.add(source.fields.sensibleHeatFlux);
    fields.add(source.fields.latentHeatFlux);
  }
  if (source.model.layers.includes('precip-rate') && source.fields.precipitation) {
    fields.add(source.fields.precipitation);
  }
  return fields;
}

function stacCompanionHours(source: SplitSource): number[] {
  const hours = new Set(source.model.forecast.hours);
  for (const hour of source.model.forecast.hours) {
    const previousHour = hour - sourceIntervalHours(source.model.forecast, hour);
    if (previousHour > sourceWindowStart(source.model.forecast, hour)) hours.add(previousHour);
  }
  return [...hours].sort((a, b) => a - b);
}

/** `field fNNN` for every needed step not yet published, so admission and discovery read the same answer. */
export async function stacCycleMissing(
  source: SplitSource,
  cycleIso: string,
  options: StacOptions & { readonly stopOnMissing?: boolean } = {}
): Promise<string[]> {
  options.signal?.throwIfAborted();
  const stac = source.upstream.stac!;
  const fields = stacSearchFields(source);
  const companionFields = stacCompanionFields(source);
  const companionHours = companionFields.size ? stacCompanionHours(source) : source.model.forecast.hours;
  const stop = options.stopOnMissing ? new AbortController() : undefined;
  const stopReason = stop ? new Error('STAC cycle incomplete') : undefined;
  const searchSignal = stop ? (options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal) : options.signal;
  const searchOptions: StacOptions = searchSignal === options.signal ? options : { ...options, signal: searchSignal };
  const results = await runConcurrent(fields, STAC_MISSING_CONCURRENCY, async field => {
    options.signal?.throwIfAborted();
    if (stop?.signal.aborted) return [];
    let steps: Map<number, string>;
    try {
      steps = await searchStacVariable(stac, field, cycleIso, searchOptions);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (stop?.signal.aborted && error === stopReason) return [];
      throw error;
    }
    const requiredHours = companionFields.has(field) ? companionHours : source.model.forecast.hours;
    const missing = requiredHours
      .filter(hour => !steps.has(hour))
      .map(hour => `${field} f${String(hour).padStart(3, '0')}`);
    if (missing.length && stop && !stop.signal.aborted) stop.abort(stopReason);
    return missing;
  });
  options.signal?.throwIfAborted();
  return results.flat();
}

/** One session's URL lookups: one search per variable and one asset listing, each shared by every reader. */
export function createStacResolver(source: SplitSource, cycleIso: string, options: StacOptions) {
  const stac = source.upstream.stac!;
  const variables = new Map<string, Promise<Map<number, string>>>();
  let assets: Promise<Map<string, string>> | undefined;
  const once = <T>(promise: Promise<T>, drop: () => void): Promise<T> => promise.catch(error => { drop(); throw error; });
  return {
    async object(field: string, hour: number): Promise<string> {
      const search = () => { const steps = once(searchStacVariable(stac, field, cycleIso, options), () => variables.delete(field)); variables.set(field, steps); return steps; };
      // A step posted after this session's search is looked up once more.
      const cached = variables.get(field);
      const href = (await (cached ?? search())).get(hour) ?? (cached ? (await search()).get(hour) : undefined);
      if (!href) throw new Error(`MeteoSwiss STAC has no ${field} f${hour} for ${cycleIso}`);
      return href;
    },
    async asset(assetId: string): Promise<string> {
      assets ??= once(stacCollectionAssets(stac, options), () => { assets = undefined; });
      const href = (await assets).get(assetId);
      if (!href) throw new Error(`MeteoSwiss STAC collection ${stac.collection} has no asset ${assetId}`);
      return href;
    }
  };
}

/** Upper bound on one read: CH1's largest multi-level object is 81 messages of 2.3 MB; its constants file is 172 MB. */
const MAX_STAC_OBJECT_BYTES = 256 * 1024 * 1024;
const OBJECT_TIMEOUT_MS = 360_000;
const OBJECT_ATTEMPTS = 5;

/** Whole GRIB2 messages of `bytes`, each checked for its `GRIB` and `7777` marks and edition 2. */
function splitGribMessages(bytes: Uint8Array): Uint8Array[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), messages: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength;) {
    const length = offset + 16 <= bytes.byteLength ? Number(view.getBigUint64(offset + 8)) : 0;
    if (length < 16 || offset + length > bytes.byteLength || view.getUint32(offset) !== 0x47524942 || bytes[offset + 7] !== 2
        || view.getUint32(offset + length - 4) !== 0x37373737) throw new Error(`Invalid GRIB2 message at byte ${offset}`);
    messages.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  return messages;
}

/** One ranged read with retries; a 206 must carry exactly the asked range. */
async function readRange(href: string, start: number, end: number | undefined, options: StacOptions): Promise<{ bytes: Buffer; total: number }> {
  return await pRetry(async () => { try {
    const signal = AbortSignal.any([AbortSignal.timeout(OBJECT_TIMEOUT_MS), ...options.signal ? [options.signal] : []]);
    const range = `bytes=${start}-${end ?? ''}`;
    const response = await (options.fetchImpl ?? fetch)(href, { headers: { 'User-Agent': SPLIT_GRIB_USER_AGENT, Range: range }, signal });
    const where = withoutQuery(href);
    if (response.status !== 206) {
      await response.body?.cancel().catch(() => {});
      const error = new Error(`HTTP ${response.status} for ${where} ${range}`);
      throw [408, 429, 500, 502, 503, 504].includes(response.status) ? error : new AbortError(error);
    }
    const parts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
    const total = parts ? Number(parts[3]) : NaN, last = end ?? total - 1;
    if (!parts || Number(parts[1]) !== start || Number(parts[2]) !== last || response.headers.has('content-encoding') || last - start + 1 > MAX_STAC_OBJECT_BYTES) {
      await response.body?.cancel().catch(() => {});
      throw new AbortError(`Unusable range response for ${where} ${range}`);
    }
    const bytes = await readBoundedBody(response, MAX_STAC_OBJECT_BYTES,
      reason => reason === 'oversized' ? new AbortError(`MeteoSwiss object ${where} oversized`) : new Error(`MeteoSwiss object ${where} ${reason}`), signal, last - start + 1);
    return { bytes, total };
  } catch (error) { throw error instanceof AbortError ? error : retriable(error); } },
  { retries: OBJECT_ATTEMPTS - 1, minTimeout: 1_000, randomize: true, signal: options.signal });
}

/** Ranges read at once per object: one stream from MeteoSwiss runs at about 14 MB/s, four at about 40 MB/s. */
const RANGE_PARTS = 4;

/** Sorted `indices` as contiguous [first, last] runs, each cut to at most `size` messages. */
function messageRuns(indices: readonly number[], size: number): [number, number][] {
  const runs: [number, number][] = [];
  for (const index of [...new Set(indices)].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run && run[1] === index - 1 && run[1] - run[0] + 1 < size) run[1] = index;
    else runs.push([index, index]);
  }
  return runs;
}

/**
 * Messages `indices` (0-based) of an object of `count` equal-length messages. Only the selected messages are read, as
 * contiguous ranges of at most a quarter of them, RANGE_PARTS at a time. A different object size fails: equal lengths
 * are what make the offsets known.
 */
export async function readUniformMessages(href: string, count: number, indices: readonly number[], options: StacOptions = {}): Promise<{ messages: Map<number, Uint8Array>; bytes: number }> {
  if (!indices.length || Math.min(...indices) < 0 || Math.max(...indices) >= count) throw new RangeError('Invalid GRIB message selection');
  if (count === 1) {
    const whole = await readRange(href, 0, undefined, options), messages = splitGribMessages(whole.bytes);
    if (messages.length !== 1) throw new Error(`MeteoSwiss object ${withoutQuery(href)} holds ${messages.length} messages, not 1`);
    return { messages: new Map([[0, messages[0]!]]), bytes: whole.bytes.byteLength };
  }
  const head = await readRange(href, 0, 15, options);
  const length = Number(head.bytes.readBigUInt64BE(8));
  if (head.bytes.readUInt32BE(0) !== 0x47524942 || length < 16 || head.total !== length * count) {
    throw new Error(`MeteoSwiss object ${withoutQuery(href)} is ${head.total} B, not ${count} messages of ${length} B`);
  }
  if (length * new Set(indices).size > MAX_STAC_OBJECT_BYTES) throw new Error('MeteoSwiss message selection out of bounds');
  const runs = messageRuns(indices, Math.ceil(new Set(indices).size / RANGE_PARTS));
  const messages = new Map<number, Uint8Array>();
  let bytes = head.bytes.byteLength;
  await runConcurrent(runs, RANGE_PARTS, async ([first, last]) => {
    const part = await readRange(href, first * length, (last + 1) * length - 1, options);
    const read = splitGribMessages(part.bytes);
    if (read.length !== last - first + 1 || read.some(message => message.byteLength !== length)) throw new Error(`MeteoSwiss object ${withoutQuery(href)} has unequal messages`);
    read.forEach((message, offset) => messages.set(first + offset, message));
    bytes += part.bytes.byteLength;
  });
  return { messages, bytes };
}

/** Every message of an object read whole: the constants files, whose messages differ in length. */
export async function readAllMessages(href: string, options: StacOptions = {}): Promise<{ messages: Uint8Array[]; bytes: number }> {
  const { bytes } = await readRange(href, 0, undefined, options);
  return { messages: splitGribMessages(bytes), bytes: bytes.byteLength };
}
