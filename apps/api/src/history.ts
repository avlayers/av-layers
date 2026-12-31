import { DAY_MS, HOUR_MS } from '@av/contracts/time';
import { manifestV5Schema, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, parseBoundedJson, type ManifestV5, type ModelId } from '@av/contracts';
import { HISTORY_FIRST_MONTH, HISTORY_LIST_DAYS, historyKeys, historyPrefix, historyRuns, safeId } from '@av/contracts/history';
import { fail } from './problem';
import { manifestBytes, manifestEntries, manifestReads } from './publication';
import { countCacheHit, getR2Object, readBoundedStream, storageFailure, type WaitContext } from './resources';

/** List pages a window may take: an hourly model keeps about 1,500 keys a month, 1,000 a page, so a month takes two and the bound is never met in practice. */
const LIST_PAGES = 5;

interface KeptRuns {
  readonly model: ModelId;
  /** The first UTC day listed. */
  readonly from: string;
  /** With a month: when the oldest kept run was created, how far back any list can reach. Absent when none is kept. */
  readonly first?: string;
  /** Oldest first; `created` is the build's creation time. */
  readonly runs: readonly { readonly buildId: string; readonly created: string }[];
  /** False when the list stopped at its page bound before the window's end. */
  readonly complete: boolean;
}

const notKept = (): never => fail(404, 'not-kept', 'This run is not kept');
const invalid = (detail: string): never => fail(503, 'publication-invalid', detail);

/** The end of the current UTC hour: what a history answer is cached until, so a withdrawal is served for an hour at most. */
export const historyUntil = (now = Date.now()): number => Math.floor(now / HOUR_MS) * HOUR_MS + HOUR_MS;

/**
 * A model's kept runs created in the UTC `month` (YYYY-MM), or without one in the `HISTORY_LIST_DAYS` UTC days ending today;
 * a run withdrawn or missing its launch file or manifest is left out. Runs are kept without end, and `first` says how far
 * back they go. A month is the only window: a free span of days would give every stranger an unbounded set of cache keys,
 * each a miss that lists the bucket. Months run from the history's first to the next one.
 */
export async function keptRuns(bucket: R2Bucket, model: ModelId, month: string | undefined, ctx: WaitContext, signal: AbortSignal): Promise<KeptRuns> {
  // Through next month: a place's tomorrow can be in it while UTC is not.
  const now = new Date(), next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
  if (month !== undefined && (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < HISTORY_FIRST_MONTH || month > next)) fail(400, 'invalid-parameter', 'Invalid parameter: month');
  const from = month ? `${month}-01` : new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - (HISTORY_LIST_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  const prefix = historyPrefix(model), idOf = (key: string) => key.slice(prefix.length, key.indexOf('.', prefix.length));
  /** The complete runs listed from the UTC day `since`, oldest first, until `stop` says a run's first key ends the list, the last key, or the page bound (`complete` false). */
  const listed = async (since: string | undefined, stop: (id: string, runs: ReturnType<typeof historyRuns>) => boolean) => {
    const runs = historyRuns(model);
    let cursor: string | undefined, complete = false, open = '';
    for (let page = 0; page < LIST_PAGES && !complete; page++) {
      signal.throwIfAborted();
      if (ctx.metrics) ctx.metrics.r2Reads++;
      const answer = await bucket.list({ prefix, limit: 1000, ...cursor ? { cursor } : since ? { startAfter: prefix + since.replaceAll('-', '') } : {} })
        .catch((error: unknown) => { throw storageFailure(error); });
      for (const { key } of answer.objects) {
        const id = idOf(key);
        // A run's keys sort together: the next run's first key settles the ones before it.
        if (id !== open && stop(open = id, runs)) { complete = true; break; }
        runs.add(key);
      }
      if (answer.truncated) cursor = answer.cursor; else complete = true;
    }
    return { runs: runs.runs(complete), complete };
  };
  // Without a month, the list a client from before months reads: its last days alone.
  if (!month) return { model, from, ...await listed(from, () => false) };
  // The first complete run says how far back the history goes, whatever the month; runs withdrawn or unfinished before it are passed over.
  const start = await listed(undefined, (_id, runs) => runs.runs(false).length > 0), oldest = start.runs[0];
  const first = oldest ? { first: oldest.created } : {};
  // None kept at all, or a month that ends before the first: no second list.
  if (start.complete && (!oldest || month < oldest.created.slice(0, 7))) return { model, from, ...first, runs: [], complete: true };
  return { model, from, ...first, ...await listed(from, id => `${id.slice(0, 4)}-${id.slice(4, 6)}` > month) };
}

/** A kept run's build manifest, as stored beside its launch file: `not-kept` when absent or withdrawn. Held in the isolate until `until`. */
export async function keptManifest(bucket: R2Bucket, model: ModelId, buildId: string, until: number, ctx: WaitContext, signal: AbortSignal): Promise<ManifestV5> {
  signal.throwIfAborted();
  if (!safeId(buildId)) fail(400, 'invalid-parameter', 'Invalid build ID');
  const cache = manifestEntries(bucket), cacheKey = `history:${model}/${buildId}`, hit = cache.get(cacheKey);
  if (hit) { countCacheHit(ctx); return hit; }
  // A withdrawal check from the previous hour cannot serve a new caller.
  const loaded = await manifestReads(bucket).run(`${cacheKey}:${until}`, async owner => {
    const { manifest, jsonBytes } = await readKeptManifest(bucket, model, buildId, ctx, owner);
    owner.throwIfAborted();
    const bytes = manifestBytes(jsonBytes);
    if (Date.now() < until) cache.set(cacheKey, manifest, bytes, until);
    return { manifest, bytes };
  }, ctx, signal);
  return loaded.manifest;
}

async function readKeptManifest(bucket: R2Bucket, model: ModelId, buildId: string, ctx: WaitContext, signal: AbortSignal): Promise<{ manifest: ManifestV5; jsonBytes: number }> {
  const keys = historyKeys(model, buildId);
  if (ctx.metrics) ctx.metrics.r2Reads++;
  if (await bucket.head(keys.withdrawn).catch((error: unknown) => { throw storageFailure(error); })) return notKept();
  signal.throwIfAborted();
  const object = await getR2Object(bucket, keys.manifest, ctx);
  if (!object) return notKept();
  if (object.size > MAX_MANIFEST_BYTES) { void object.body.cancel().catch(() => {}); return invalid('Stored manifest exceeds its byte budget'); }
  let bytes: Uint8Array;
  try { bytes = await readBoundedStream(object.body.pipeThrough(new DecompressionStream('gzip')), MAX_MANIFEST_BYTES, ctx, { signal }); }
  catch (error) { signal.throwIfAborted(); throw error instanceof TypeError ? invalid('Invalid stored manifest') : error; }
  let m: ManifestV5;
  try { m = manifestV5Schema.parse(parseBoundedJson(bytes, MAX_MANIFEST_JSON_TOKENS)); }
  catch { return invalid('Invalid stored manifest'); }
  if (m.model !== model || m.buildId !== buildId) return invalid('Stored manifest identity mismatch');
  return { manifest: m, jsonBytes: bytes.length };
}
