import { runPath } from '@av/contracts/paths';
import { getProduct } from '@av/contracts/models';
import { MAX_POINTER_BYTES, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, MAX_NATIVE_ZOOM, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, canonicalGridJson, getProvenanceReference, manifestV5Schema, storedModelPointerSchema, parseProvenance, parseFrameProvenance, planWholeDomainGrid, sameGrid, sameObjectRef, sha256Hex, type ManifestV5, type ModelId, type StoredModelPointer as ModelPointer, type ProductDefinition } from '@av/contracts';
import { matchStorageBytes, storeStorageBytes } from './storage-cache';
import { validateId, ensureLive } from './http';
import { publishedVariant } from './published-variant';
import { Problem, fail } from './problem';
import { binaryRead, getR2Object, countCacheHit, ByteCache, ISOLATE_CACHE_BUDGETS, MaterializedReads, ObjectSizeError, perBucket, readObjectBytes, readVerifiedObject, parseBoundedJson, estimateJsonBytes, reserveAllocation, waitFor, type WaitContext } from './resources';

const POINTER_TTL_MS = 15_000;
const NEGATIVE_POINTER_TTL_MS = 5_000;
const MEMBERSHIP_REFRESH_MS = 1_000;
type PointerEntry = { pointer: ModelPointer; fetchedAt: number } | { problem: Problem };
const pointerCache = new WeakMap<R2Bucket, ByteCache<ModelId, PointerEntry>>();
const pointerReads = new WeakMap<R2Bucket, MaterializedReads<ModelPointer>>();
// A refresh waits up to MEMBERSHIP_REFRESH_MS, so it holds its own places.
const pointerRefreshes = new WeakMap<R2Bucket, MaterializedReads<ModelPointer>>();
const pointerStates = new WeakMap<ModelPointer | Problem, { until: number; identity: string }>();
const manifestCache = new WeakMap<R2Bucket, ByteCache<string, ManifestV5>>();
/** Parsed build manifests, live and kept (`history:` keys), under one budget. */
export const manifestEntries = (bucket: R2Bucket) => perBucket(manifestCache, bucket, () => new ByteCache(64, ISOLATE_CACHE_BUDGETS.manifest));
interface ManifestRead { manifest: ManifestV5; bytes: number; write?: { key: string; bytes: Uint8Array; verifiedSha256?: string } }
const pendingManifests = new WeakMap<R2Bucket, MaterializedReads<ManifestRead>>();
export const manifestReads = (bucket: R2Bucket) => perBucket(pendingManifests, bucket, () => new MaterializedReads(4));
export const manifestBytes = (jsonBytes: number) => Math.ceil(jsonBytes * 1.75);

const productValidations = new WeakMap<ManifestV5, { product: ProductDefinition; pending: Promise<void> }>();

/** Stored metadata bytes parsed as JSON; an oversized object or a JSON budget or syntax error is 503 `publication-invalid`. */
async function readMetadata(object: R2ObjectBody, limit: number, maxTokens: number | undefined, ctx: WaitContext | undefined, signal: AbortSignal, detail: string): Promise<{ bytes: Uint8Array; value: unknown }> {
  let bytes: Uint8Array;
  try { bytes = await readObjectBytes(object, limit, false, ctx, signal); }
  catch (error) { if (error instanceof ObjectSizeError && !signal.aborted) return fail(503, 'publication-invalid', detail); throw error; }
  try { return { bytes, value: parseBoundedJson(bytes, maxTokens) }; }
  catch { return fail(503, 'publication-invalid', detail); }
}

/**
 * Temporary (#2529): why a new isolate reads the pointer from R2 although the colo copy was written moments before. The first pointer of a
 * request reports `isolate`, `colo`, `joined` (another request's read) or `r2; colo=<why the copy was not used>`, and how this isolate's
 * last colo write of a pointer went: its outcome, how long the put took and how long ago it ended. Remove it with its header once answered.
 */
let lastStore: { outcome: string; ms: number; at: number } | undefined;
const traced = (ctx: WaitContext | undefined, source: string): void => {
  if (!ctx?.metrics || ctx.metrics.pointerSource) return;
  const store = lastStore ? `${lastStore.outcome}; store-ms=${Math.round(lastStore.ms)}; store-age-ms=${Date.now() - lastStore.at}` : 'none';
  ctx.metrics.pointerSource = `${source}; last-store=${store}`;
};

export async function pointer(bucket: R2Bucket, model: ModelId, refresh = false, ctx?: WaitContext, waiterSignal?: AbortSignal): Promise<ModelPointer> {
  waiterSignal?.throwIfAborted();
  const entries = perBucket(pointerCache, bucket, () => new ByteCache(32, ISOLATE_CACHE_BUDGETS.pointer));
  const cached = entries.get(model);
  // A membership miss queues a real refresh; it must not reuse a cached entry or an older in-flight read.
  if (cached && !refresh) {
    countCacheHit(ctx);
    traced(ctx, 'isolate');
    if ('problem' in cached) throw cached.problem;
    return cached.pointer;
  }
  const reads = perBucket(refresh ? pointerRefreshes : pointerReads, bucket, () => new MaterializedReads());
  const read = reads.run(model, async signal => {
    const delay = cached && 'fetchedAt' in cached ? Math.max(0, cached.fetchedAt + MEMBERSHIP_REFRESH_MS - Date.now()) : 0;
    if (refresh && delay) await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
      signal.addEventListener('abort', abort, { once: true });
    });
    signal.throwIfAborted();
    const key = `pointer:${model}`;
    let colo = refresh ? 'refresh' : 'off';
    const shared = refresh ? undefined : await matchStorageBytes(key, MAX_POINTER_BYTES, ctx, signal, { missed: why => { colo = why; } });
    if (shared) colo = shared.until > Date.now() + POINTER_TTL_MS ? 'future' : 'invalid';
    if (shared && shared.until <= Date.now() + POINTER_TTL_MS) {
      try {
        const parsed = storedModelPointerSchema.parse(parseBoundedJson(shared.bytes));
        if (parsed.model === model && shared.until > Date.now()) {
          const identity = await sha256Hex(new TextEncoder().encode(JSON.stringify(parsed)));
          signal.throwIfAborted();
          if (shared.until > Date.now()) {
            pointerStates.set(parsed, { until: shared.until, identity });
            entries.set(model, { pointer: parsed, fetchedAt: shared.until - POINTER_TTL_MS }, estimateJsonBytes(parsed) + 256, shared.until);
            countCacheHit(ctx);
            traced(ctx, 'colo');
            return parsed;
          }
        }
      } catch { signal.throwIfAborted(); }
    }
    traced(ctx, `r2; colo=${colo}`);
    const object = await getR2Object(bucket, `catalog/${model}/latest.json`, ctx);
    if (!object) {
      const problem = new Problem(503, 'publication-unavailable', `No publication available for ${model}`);
      const until = Date.now() + NEGATIVE_POINTER_TTL_MS;
      pointerStates.set(problem, { until, identity: `missing:${model}` });
      entries.set(model, { problem }, 256, until);
      throw problem;
    }
    const { bytes, value } = await readMetadata(object, MAX_POINTER_BYTES, undefined, ctx, signal, 'Invalid or oversized model pointer');
    const result = storedModelPointerSchema.safeParse(value);
    if (!result.success || result.data.model !== model) fail(503, 'publication-invalid', 'Invalid model pointer');
    const fetchedAt = Date.now(), until = fetchedAt + POINTER_TTL_MS;
    const identity = await sha256Hex(new TextEncoder().encode(JSON.stringify(result.data)));
    signal.throwIfAborted();
    pointerStates.set(result.data, { until, identity });
    entries.set(model, { pointer: result.data, fetchedAt }, estimateJsonBytes(value) + 256, until);
    const putAt = performance.now();
    const stored = storeStorageBytes(key, { bytes, until }, ctx).then(outcome => { lastStore = { outcome, ms: performance.now() - putAt, at: Date.now() }; });
    if (ctx) ctx.waitUntil(stored); else await stored;
    return result.data;
  }, ctx, waiterSignal);
  const value = await read;
  traced(ctx, 'joined');
  return value;
}

export function pointerCacheState(value: ModelPointer | Problem): { until: number; identity: string } | undefined {
  return pointerStates.get(value);
}

export async function admit(bucket: R2Bucket, model: ModelId, build: string, ctx?: WaitContext, currentPointer?: ModelPointer, waiterSignal?: AbortSignal) {
  waiterSignal?.throwIfAborted();
  validateId(build);
  let current = currentPointer ?? await pointer(bucket, model, false, ctx, waiterSignal);
  let entry = current.retained.find(item => item.buildId === build);
  if (!entry) {
    current = await pointer(bucket, model, true, ctx, waiterSignal);
    entry = current.retained.find(item => item.buildId === build);
  }
  if (!entry) return fail(404, 'not-retained', 'Build is expired or not retained');
  ensureLive(entry.expiresAt);
  if (entry.manifestKey !== `builds/${model}/${build}/manifest.json`) fail(503, 'publication-invalid', 'Invalid manifest key');
  return entry;
}

export async function manifest(
  bucket: R2Bucket,
  model: ModelId,
  build: string,
  entry: Awaited<ReturnType<typeof admit>>,
  ctx?: WaitContext,
  product: ProductDefinition | undefined = getProduct(model),
  waiterSignal?: AbortSignal, probeDigest?: string
): Promise<ManifestV5> {
  waiterSignal?.throwIfAborted();
  const entries = manifestEntries(bucket);
  const cacheKey = `${model}/${build}`;
  let m = entries.get(cacheKey);
  if (m) countCacheHit(ctx);
  let loaded: ManifestRead | undefined;
  if (!m) {
    loaded = await manifestReads(bucket).run(cacheKey, async signal => {
      const key = `manifest:${entry.manifestKey}:${entry.cycle}:${entry.expiresAt}`;
      const shared = await matchStorageBytes(key, MAX_MANIFEST_BYTES, ctx, signal);
      let raw: Uint8Array | undefined, published: ManifestV5 | undefined, verifiedSha256: string | undefined;
      if (shared && shared.until === Date.parse(entry.expiresAt)) {
        try {
          const parsed = manifestV5Schema.parse(parseBoundedJson(shared.bytes, MAX_MANIFEST_JSON_TOKENS));
          if (parsed.model === model && parsed.buildId === build && parsed.expiresAt === entry.expiresAt && parsed.cycle === entry.cycle) {
            raw = shared.bytes; published = parsed;
          }
        } catch { signal.throwIfAborted(); }
      }
      if (!published) {
        const object = await getR2Object(bucket, entry.manifestKey, ctx);
        if (!object) fail(503, 'publication-incomplete', 'Manifest is missing');
        const read = await readMetadata(object, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, ctx, signal, 'Invalid or oversized manifest');
        raw = read.bytes;
        if (probeDigest) {
          if (await sha256Hex(raw) !== probeDigest) fail(503, 'publication-invalid', 'Candidate manifest digest mismatch');
          verifiedSha256 = probeDigest;
        }
        const value = read.value;
        const parsed = manifestV5Schema.safeParse(value);
        if (!parsed.success) fail(503, 'publication-invalid', 'Invalid manifest');
        published = parsed.data;
      } else countCacheHit(ctx);
      provenanceReference(published);
      signal.throwIfAborted();
      const bytes = manifestBytes(raw!.length);
      return { manifest: published, bytes, write: raw !== shared?.bytes ? { key, bytes: raw!, verifiedSha256 } : undefined };
    }, ctx, waiterSignal);
    m = loaded.manifest;
  }
  if (m.model !== model || m.buildId !== build || m.expiresAt !== entry.expiresAt || m.cycle !== entry.cycle) {
    entries.delete(cacheKey);
    fail(503, 'publication-invalid', 'Manifest does not match retained entry');
  }
  ensureLive(m.expiresAt);
  await waitFor(validateProduct(m, product), waiterSignal);
  ensureLive(m.expiresAt);
  if (loaded?.write) {
    const { key, bytes, verifiedSha256 } = loaded.write;
    loaded.write = undefined;
    const stored = storeStorageBytes(key, { bytes, until: Date.parse(m.expiresAt), verifiedSha256 }, ctx);
    if (ctx) ctx.waitUntil(stored); else await stored;
  }
  if (loaded) entries.set(cacheKey, m, loaded.bytes, Date.parse(m.expiresAt));
  return m;
}

async function validateProduct(m: ManifestV5, product: ProductDefinition | undefined): Promise<void> {
  if (!product) fail(503, 'publication-invalid', 'Publication does not match admitted product');
  const cached = productValidations.get(m);
  if (cached?.product === product) return cached.pending;
  const entry = { product, pending: checkProduct(m, product) };
  productValidations.set(m, entry);
  try { await entry.pending; }
  catch (error) {
    if (productValidations.get(m) === entry) productValidations.delete(m);
    throw error;
  }
}

async function checkProduct(m: ManifestV5, product: ProductDefinition): Promise<void> {
  if (m.recipe.id !== product.id || m.recipe.source.modelFamily !== product.source.modelFamily
      || m.recipe.source.configurationId !== product.source.configurationId || m.recipe.source.domainId !== product.source.domainId
      || m.layers.some(layer => !product.layers.includes(layer))) {
    fail(503, 'publication-invalid', 'Publication does not match admitted product');
  }
  if (product.terrainSubdivisionFactor === undefined || !publishedVariant(m, product)) fail(503, 'publication-invalid', 'Publication does not match admitted product');
  let plan: ReturnType<typeof planWholeDomainGrid>;
  try { plan = planWholeDomainGrid(product.grid, product.terrainSubdivisionFactor); }
  catch { return fail(503, 'publication-invalid', 'Invalid product grid'); }
  for (const surface of m.surfaces) {
    const expected = surface.kind === 'native' ? plan.native : plan.fine;
    const gridHash = await sha256Hex(new TextEncoder().encode(canonicalGridJson(expected)));
    if (!sameGrid(surface.grid, expected) || surface.gridHash !== gridHash || surface.coverage.gridHash !== gridHash
        || surface.coverage.id !== product.coverageId || surface.coverage.maxZoom > MAX_NATIVE_ZOOM) fail(503, 'publication-invalid', 'Publication surface does not match admitted product');
  }
}

type RetainedEntry = ModelPointer['retained'][number];
type MapDataRef = NonNullable<RetainedEntry['mapData']>;

/** Admitted map-data reference for required map routes; rejects manifest conflicts with 503 before cache lookup. */
export function requireMapData(
  m: ManifestV5,
  entry: RetainedEntry,
  onMissing: () => never = () => fail(409, 'product-unavailable', 'Numeric wind is unavailable for this build')
): MapDataRef {
  const mapData = entry.mapData;
  if (!mapData) return onMissing();
  if (m.mapData && !sameObjectRef(m.mapData, mapData)) {
    fail(503, 'publication-invalid', 'Wind descriptor identity mismatch');
  }
  return mapData;
}

/** Admitted optional fine-terrain reference for `/profile`: requires both present and equal; rejects conflicts with 503. */
export function optionalMapData(m: ManifestV5, entry: RetainedEntry): MapDataRef | undefined {
  if (!m.mapData || !entry.mapData) return undefined;
  if (!sameObjectRef(m.mapData, entry.mapData)) {
    fail(503, 'publication-invalid', 'Wind descriptor identity mismatch');
  }
  return entry.mapData;
}

export function provenanceReference(m: ManifestV5) {
  try {
    return getProvenanceReference(m);
  } catch {
    return fail(503, 'publication-invalid', 'Invalid provenance reference');
  }
}

export function servedSource(m: ManifestV5, origin: string): ManifestV5['source'] {
  provenanceReference(m);
  return { ...m.source, provenanceUrl: `${origin}${runPath(m)}/provenance` };
}

export function publicManifest(m: ManifestV5, origin: string): ManifestV5 {
  return { ...m, source: servedSource(m, origin) };
}

export function readProvenance(bucket: R2Bucket, m: ManifestV5, reference: ReturnType<typeof provenanceReference>, ctx: WaitContext, signal?: AbortSignal): Promise<Uint8Array> {
  return readVerifiedProvenance(bucket, reference, value => { parseProvenance(value, m); }, ctx, signal);
}

export async function readProvenanceFrame(bucket: R2Bucket, m: ManifestV5, frameId: string, ctx: WaitContext, signal?: AbortSignal) {
  const frame = m.frames.find(frame => frame.id === frameId);
  if (!frame) return fail(404, 'unknown-resource', 'Unknown provenance frame');
  const index = await readProvenance(bucket, m, provenanceReference(m), ctx, signal);
  signal?.throwIfAborted();
  const release = reserveAllocation(3 * index.byteLength);
  let reference;
  try {
    const value = parseProvenance(parseBoundedJson(index, MAX_PROVENANCE_JSON_TOKENS), m);
    reference = value.frames.find(reference => reference.frame === frameId)!;
  } finally { release(); }
  const bytes = await readVerifiedProvenance(bucket, reference, raw => {
    const value = parseFrameProvenance(raw, m, frame);
    if (value.hour !== reference.hour) throw new Error('Provenance hour mismatch');
  }, ctx, signal);
  return { bytes, sha256: reference.sha256 };
}

function readVerifiedProvenance(bucket: R2Bucket, reference: { key: string; sha256: string; bytes?: number }, verify: (value: unknown) => void, ctx: WaitContext, waiterSignal?: AbortSignal): Promise<Uint8Array> {
  return binaryRead(bucket, `${reference.key}:${reference.sha256}`, signal => readVerifiedObject(bucket, reference.key, reference, MAX_PROVENANCE_BYTES, ctx, signal, {
    missing: () => fail(503, 'publication-incomplete', 'Provenance is missing'),
    invalid: () => fail(503, 'publication-invalid', 'Provenance hash mismatch'),
    // The bytes, their string and the parsed object.
    hold: 3,
    check: bytes => {
      try { verify(parseBoundedJson(bytes, MAX_PROVENANCE_JSON_TOKENS)); }
      catch { fail(503, 'publication-invalid', 'Invalid provenance JSON or identity'); }
    }
  }), ctx, waiterSignal);
}
