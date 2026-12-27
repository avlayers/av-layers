import { manifestV5Schema, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, parseBoundedJson, type ManifestV5, type ModelId } from '@av/contracts';
import { buildIdTime, HISTORY_LIST_DAYS, historyKeys, historyPrefix, safeId } from '@av/contracts/history';
import { fail } from './problem';
import { manifestEntries } from './publication';
import { countCacheHit, getR2Object, readBoundedStream, storageFailure, type WaitContext } from './resources';

const DAY_MS = 86_400_000, HOUR_MS = 3_600_000;
/** List pages a model's kept runs may take: an hourly model keeps about 1,440 keys in 30 days, 1,000 a page. */
const LIST_PAGES = 5;

interface KeptRuns {
  readonly model: ModelId;
  /** The first UTC day listed. */
  readonly from: string;
  /** Oldest first; `created` is the build's creation time. */
  readonly runs: readonly { readonly buildId: string; readonly created: string }[];
  /** False when the list stopped at its page bound before the newest runs. */
  readonly complete: boolean;
}

/** A build ID's creation time, or undefined for a key publication never writes. */
const createdAt = (id: string): string | undefined => { try { return new Date(buildIdTime(id)).toISOString(); } catch { return undefined; } };
const notKept = (): never => fail(404, 'not-kept', 'This run is not kept');
const invalid = (detail: string): never => fail(503, 'publication-invalid', detail);

/** The end of the current UTC hour: what a history answer is cached until, so a withdrawal is served for an hour at most. */
export const historyUntil = (now = Date.now()): number => Math.floor(now / HOUR_MS) * HOUR_MS + HOUR_MS;

/** A model's kept runs created in the `HISTORY_LIST_DAYS` UTC days ending today; a run withdrawn or without its manifest is left out. */
export async function keptRuns(bucket: R2Bucket, model: ModelId, ctx: WaitContext, signal: AbortSignal): Promise<KeptRuns> {
  const from = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - (HISTORY_LIST_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  const prefix = historyPrefix(model), manifested = new Set<string>(), withdrawn = new Set<string>();
  let cursor: string | undefined, complete = false;
  for (let page = 0; page < LIST_PAGES && !complete; page++) {
    signal.throwIfAborted();
    if (ctx.metrics) ctx.metrics.r2Reads++;
    const listed = await bucket.list({ prefix, limit: 1000, ...cursor ? { cursor } : { startAfter: prefix + from.replaceAll('-', '') } })
      .catch((error: unknown) => { throw storageFailure(error); });
    for (const { key } of listed.objects) {
      const name = key.slice(prefix.length), id = name.slice(0, name.indexOf('.')), suffix = name.slice(id.length);
      if (!createdAt(id)) continue;
      if (suffix === '.json.gz') manifested.add(id); else if (suffix === '.withdrawn') withdrawn.add(id);
    }
    if (listed.truncated) cursor = listed.cursor; else complete = true;
  }
  const runs = [...manifested].filter(id => !withdrawn.has(id)).sort().map(buildId => ({ buildId, created: createdAt(buildId)! }));
  return { model, from, runs, complete };
}

/** A kept run's build manifest, as stored beside its launch file: `not-kept` when absent or withdrawn. Held in the isolate until `until`. */
export async function keptManifest(bucket: R2Bucket, model: ModelId, buildId: string, until: number, ctx: WaitContext, signal: AbortSignal): Promise<ManifestV5> {
  if (!safeId(buildId)) fail(400, 'invalid-parameter', 'Invalid build ID');
  const cache = manifestEntries(bucket), cacheKey = `history:${model}/${buildId}`, hit = cache.get(cacheKey);
  if (hit) { countCacheHit(ctx); return hit; }
  const keys = historyKeys(model, buildId);
  if (ctx.metrics) ctx.metrics.r2Reads++;
  if (await bucket.head(keys.withdrawn).catch((error: unknown) => { throw storageFailure(error); })) return notKept();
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
  cache.set(cacheKey, m, bytes.length, until);
  return m;
}
