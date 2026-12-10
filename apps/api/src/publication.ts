import { getProduct } from '@av/contracts/models';
import { renderedFrames, MAX_POINTER_BYTES, MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, MAX_NATIVE_ZOOM, MAX_PROVENANCE_BYTES, MAX_PROVENANCE_JSON_TOKENS, canonicalGridJson, createWholeDomainDescriptors, type LegacyConvergence, type LegacyStar, getProvenanceReference, manifestV5Schema, storedModelPointerSchema, parseProvenance, parseFrameProvenance, planWholeDomainGrid, sameGrid, sameJsonValue, sha256Hex, type LayerId, type ManifestV5, type ModelId, type StoredModelPointer as ModelPointer, type ProductDefinition } from '@av/contracts';
import { matchStorageBytes, storeStorageBytes } from './storage-cache';
import { validateId, ensureLive } from './http';
import { Problem, fail } from './problem';
import { binaryRead, getR2Object, countCacheHit, ByteCache, MaterializedReads, ObjectSizeError, perBucket, readObjectBytes, readVerifiedObject, parseBoundedJson, estimateJsonBytes, reserveAllocation, waitFor, type WaitContext } from './resources';

const POINTER_TTL_MS = 15_000;
const NEGATIVE_POINTER_TTL_MS = 5_000;
const MEMBERSHIP_REFRESH_MS = 1_000;
type PointerEntry = { pointer: ModelPointer; fetchedAt: number } | { problem: Problem };
const pointerCache = new WeakMap<R2Bucket, ByteCache<ModelId, PointerEntry>>();
const pointerReads = new WeakMap<R2Bucket, MaterializedReads<ModelPointer>>();
const pointerStates = new WeakMap<ModelPointer | Problem, { until: number; identity: string }>();
const manifestCache = new WeakMap<R2Bucket, ByteCache<string, ManifestV5>>();
interface ManifestRead { manifest: ManifestV5; bytes: number; write?: { key: string; bytes: Uint8Array } }
const manifestReads = new WeakMap<R2Bucket, MaterializedReads<ManifestRead>>();
const artifactIndexes = new WeakMap<ManifestV5, Map<string, ManifestV5['artifacts'][number]>>();
const productValidations = new WeakMap<ManifestV5, { product: ProductDefinition; pending: Promise<void> }>();
const servedCopies = new WeakMap<ManifestV5, ManifestV5>();

/**
 * Models whose latest build stays served past its stored expiry while no newer build publishes (#331). GFS alone: its
 * grid is the coarsest, so Auto ranks every fresh regional model above a held GFS.
 */
const HELD_MODELS: ReadonlySet<string> = new Set(['gfs']);
/** The served expiry replaces the stored one from this long before the stored expiry. */
const HOLD_LEAD_MS = 30 * 60_000;
const HOUR_MS = 3_600_000, DAY_MS = 86_400_000;
/** The `builds/` lifecycle rule's age, in days ([operations](../../../docs/operations.md#retention-and-the-gfs-hold)). */
const BUILD_LIFECYCLE_DAYS = 3;
/** Time kept between the served expiry and the earliest possible lifecycle deletion. */
const LIFECYCLE_MARGIN_MS = 6 * HOUR_MS;

/**
 * The expiry a held build is served until: one hour past its last map hour, capped at 6 h before the earliest time
 * the R2 lifecycle may delete any of its objects, and never before its stored expiry.
 *
 * Earliest deletion = UTC midnight on or before `createdAt`, plus 3 days. No object of a build exists before its
 * `createdAt`. R2's rounding of the lifecycle expiration is unverified, so the cap assumes the expiration is rounded
 * down to a UTC day boundary; any whole-UTC-day rounding deletes no earlier than this.
 */
export function servedExpiry(m: Pick<ManifestV5, 'createdAt' | 'expiresAt' | 'frames' | 'mapFrameCount'>): string {
  const lastMap = Math.max(...renderedFrames(m).map(frame => Date.parse(frame.validTime)));
  const createdAt = Date.parse(m.createdAt), earliestDeletion = createdAt - createdAt % DAY_MS + BUILD_LIFECYCLE_DAYS * DAY_MS;
  const served = Math.min(lastMap + HOUR_MS, earliestDeletion - LIFECYCLE_MARGIN_MS), stored = Date.parse(m.expiresAt);
  return Number.isFinite(served) && served > stored ? new Date(served).toISOString() : m.expiresAt;
}

/** Whether `entry` is served until `servedExpiry`: the latest build of a held model, from `HOLD_LEAD_MS` before its stored expiry. */
function holdable(model: ModelId, entry: ModelPointer['retained'][number], current: ModelPointer): boolean {
  return HELD_MODELS.has(model) && entry.buildId === current.latestBuildId && Date.now() >= Date.parse(entry.expiresAt) - HOLD_LEAD_MS;
}

/** Whether `model`'s latest build in `current` is served until its `servedExpiry`. */
export function holdsLatest(model: ModelId, current: ModelPointer): boolean {
  const entry = current.retained.find(item => item.buildId === current.latestBuildId);
  return !!entry && holdable(model, entry, current);
}

/** `current` with its latest entry's expiry replaced by `expiresAt`, the latest manifest's served expiry. */
export function servedPointer(current: ModelPointer, expiresAt: string): ModelPointer {
  return { ...current, retained: current.retained.map(item => item.buildId === current.latestBuildId ? { ...item, expiresAt } : item) };
}

/** `m` with its served expiry, sharing `m`'s artifact index; `m` itself when the two expiries agree. */
function served(m: ManifestV5): ManifestV5 {
  const expiresAt = servedExpiry(m);
  if (expiresAt === m.expiresAt) return m;
  let copy = servedCopies.get(m);
  if (!copy) {
    copy = { ...m, expiresAt };
    artifactIndexes.set(copy, artifactIndexes.get(m)!);
    servedCopies.set(m, copy);
  }
  return copy;
}

/** Stored metadata bytes parsed as JSON; an oversized object or a JSON budget or syntax error is 503 `publication-invalid`. */
async function readMetadata(object: R2ObjectBody, limit: number, maxTokens: number | undefined, ctx: WaitContext | undefined, signal: AbortSignal, detail: string): Promise<{ bytes: Uint8Array; value: unknown }> {
  let bytes: Uint8Array;
  try { bytes = await readObjectBytes(object, limit, false, ctx, signal); }
  catch (error) { if (error instanceof ObjectSizeError && !signal.aborted) return fail(503, 'publication-invalid', detail); throw error; }
  try { return { bytes, value: parseBoundedJson(bytes, maxTokens) }; }
  catch { return fail(503, 'publication-invalid', detail); }
}

export async function pointer(bucket: R2Bucket, model: ModelId, refresh = false, ctx?: WaitContext, waiterSignal?: AbortSignal): Promise<ModelPointer> {
  waiterSignal?.throwIfAborted();
  const entries = perBucket(pointerCache, bucket, () => new ByteCache(32, 1024 * 1024));
  const cached = entries.get(model);
  // A membership miss queues a real refresh; it must not reuse a cached entry or an older in-flight read.
  if (cached && !refresh) {
    countCacheHit(ctx);
    if ('problem' in cached) throw cached.problem;
    return cached.pointer;
  }
  const reads = perBucket(pointerReads, bucket, () => new MaterializedReads());
  return reads.run(refresh ? `${model}:refresh` : model, async signal => {
    const delay = cached && 'fetchedAt' in cached ? Math.max(0, cached.fetchedAt + MEMBERSHIP_REFRESH_MS - Date.now()) : 0;
    if (refresh && delay) await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
      signal.addEventListener('abort', abort, { once: true });
    });
    signal.throwIfAborted();
    const key = `pointer:${model}`;
    const shared = refresh ? undefined : await matchStorageBytes(key, MAX_POINTER_BYTES, ctx, signal);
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
            return parsed;
          }
        }
      } catch { signal.throwIfAborted(); }
    }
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
    const stored = storeStorageBytes(key, { bytes, until }, ctx);
    if (ctx) ctx.waitUntil(stored); else await stored;
    return result.data;
  }, ctx, waiterSignal);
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
  // A holdable entry's served expiry needs its manifest: `manifest()` checks liveness.
  const held = holdable(model, entry, current);
  if (!held) ensureLive(entry.expiresAt);
  if (entry.manifestKey !== `builds/${model}/${build}/manifest.json`) fail(503, 'publication-invalid', 'Invalid manifest key');
  return { ...entry, holdable: held };
}

export async function manifest(
  bucket: R2Bucket,
  model: ModelId,
  build: string,
  entry: ModelPointer['retained'][number] & { holdable?: boolean },
  ctx?: WaitContext,
  product: ProductDefinition | undefined = getProduct(model),
  waiterSignal?: AbortSignal
): Promise<ManifestV5> {
  // Identity checks and the shared-storage key use the stored expiry; liveness and callers use the served one.
  waiterSignal?.throwIfAborted();
  const entries = perBucket(manifestCache, bucket, () => new ByteCache(64, 8 * 1024 * 1024));
  const cacheKey = `${model}/${build}`;
  let m = entries.get(cacheKey);
  if (m) countCacheHit(ctx);
  let loaded: ManifestRead | undefined;
  if (!m) {
    const reads = perBucket(manifestReads, bucket, () => new MaterializedReads(4));
    loaded = await reads.run(cacheKey, async signal => {
      const key = `manifest:${entry.manifestKey}:${entry.cycle}:${entry.expiresAt}`;
      const shared = await matchStorageBytes(key, MAX_MANIFEST_BYTES, ctx, signal);
      let raw: Uint8Array | undefined, published: ManifestV5 | undefined;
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
        const value = read.value;
        const parsed = manifestV5Schema.safeParse(value);
        if (!parsed.success) fail(503, 'publication-invalid', 'Invalid manifest');
        published = parsed.data;
      } else countCacheHit(ctx);
      provenanceReference(published);
      signal.throwIfAborted();
      const index = new Map<string, ManifestV5['artifacts'][number]>();
      let bytes = estimateJsonBytes(published) + 128;
      for (const item of published.artifacts) {
        const key = `${item.layer}/${item.frame}`;
        index.set(key, item);
        bytes += 64 + key.length * 2;
      }
      artifactIndexes.set(published, index);
      return { manifest: published, bytes, write: raw !== shared?.bytes ? { key, bytes: raw! } : undefined };
    }, ctx, waiterSignal);
    m = loaded.manifest;
  }
  if (m.model !== model || m.buildId !== build || m.expiresAt !== entry.expiresAt || m.cycle !== entry.cycle) {
    entries.delete(cacheKey);
    fail(503, 'publication-invalid', 'Manifest does not match retained entry');
  }
  const result = entry.holdable ? served(m) : m;
  ensureLive(result.expiresAt);
  await waitFor(validateProduct(m, product), waiterSignal);
  ensureLive(result.expiresAt);
  if (loaded?.write) {
    const { key, bytes } = loaded.write;
    loaded.write = undefined;
    const stored = storeStorageBytes(key, { bytes, until: Date.parse(m.expiresAt) }, ctx);
    if (ctx) ctx.waitUntil(stored); else await stored;
  }
  if (loaded) entries.set(cacheKey, m, loaded.bytes, Date.parse(HELD_MODELS.has(model) ? servedExpiry(m) : m.expiresAt));
  return result;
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

/**
 * Copies the prose a build was published with (layer labels, attribution, coverage description) and its earlier method
 * versions onto today's expected descriptors, so editing that prose in config or bumping a method version keeps
 * retained builds readable.
 * Every other descriptor field must still match exactly.
 */
function withPublishedPresentation(expected: ManifestV5['descriptors'], m: ManifestV5): ManifestV5['descriptors'] {
  const renamed = earlierMethodIds(expected, m.descriptors);
  const rename = (id: string) => renamed.get(id) ?? id;
  const layers = Object.fromEntries(Object.entries(expected.layers).map(([id, layer]) =>
    [id, { ...layer, methodId: rename(layer.methodId), label: m.descriptors.layers[id as LayerId]?.label }]));
  const methods = Object.fromEntries(Object.entries(expected.methods).map(([id, method]) => [rename(id), { ...method, id: rename(method.id) }]));
  return { ...expected, layers, methods, attribution: m.descriptors.attribution, coverageDescription: m.descriptors.coverageDescription };
}

const methodVersion = /^(.*)-v(\d+)$/;
/**
 * Today's method ids that the build published under an earlier version of the same method. A version bump marks a
 * science change, which the reader does not need to know about: the method's content must still match exactly.
 */
function earlierMethodIds(expected: ManifestV5['descriptors'], published: ManifestV5['descriptors']): Map<string, string> {
  const renamed = new Map<string, string>();
  for (const [id, layer] of Object.entries(expected.layers)) {
    const current = methodVersion.exec(layer.methodId), earlier = methodVersion.exec(published.layers[id as LayerId]?.methodId ?? '');
    if (current && earlier && current[1] === earlier[1] && Number(earlier[2]) < Number(current[2])) renamed.set(layer.methodId, earlier[0]);
  }
  return renamed;
}

/**
 * Earlier coverage ids each current coverage id still reads, so retained builds stay readable across a coverage change.
 * Delete an entry once every build published under its earlier ids has expired.
 */
const EARLIER_COVERAGE_IDS: Readonly<Record<string, readonly string[]>> = {
  // GFS before African countries were admitted. Remove after 2026-12-21, once every v1 build has passed its served
  // expiry: at most 66 h after the last v1 publish, which precedes the merge (planned by 2026-12-18; if later, use merge day + 3 days).
  'soaring-land-v2': ['soaring-land-v1']
};
const readsCoverage = (product: ProductDefinition, id: string) => id === product.coverageId || !!EARLIER_COVERAGE_IDS[product.coverageId]?.includes(id);

async function checkProduct(m: ManifestV5, product: ProductDefinition): Promise<void> {
  if (m.recipe.id !== product.id || m.recipe.source.modelFamily !== product.source.modelFamily
      || m.recipe.source.configurationId !== product.source.configurationId || m.recipe.source.domainId !== product.source.domainId
      || m.layers.some(layer => !product.layers.includes(layer))) {
    fail(503, 'publication-invalid', 'Publication does not match admitted product');
  }
  const admitted = { ...product, layers: m.layers };
  const matches = (legacyConvergence: LegacyConvergence | undefined, legacyStar: LegacyStar | undefined) =>
    sameJsonValue(m.descriptors, withPublishedPresentation(createWholeDomainDescriptors(admitted, { legacyConvergence, legacyStar }), m));
  // Legacy convergence and stars: delete each legacy branch once builds published before that change have expired.
  if (product.terrainSubdivisionFactor === undefined || !([undefined, 'v2', 'v1', 'pre-upfit'] as const).some(convergence =>
    ([undefined, 'v5', 'v3'] as const).some(star => matches(convergence, star)))) fail(503, 'publication-invalid', 'Publication does not match admitted product');
  let plan: ReturnType<typeof planWholeDomainGrid>;
  try { plan = planWholeDomainGrid(product.grid, product.terrainSubdivisionFactor); }
  catch { return fail(503, 'publication-invalid', 'Invalid product grid'); }
  for (const surface of m.surfaces) {
    const expected = surface.kind === 'native' ? plan.native : plan.fine;
    const gridHash = await sha256Hex(new TextEncoder().encode(canonicalGridJson(expected)));
    if (!sameGrid(surface.grid, expected) || surface.gridHash !== gridHash || surface.coverage.gridHash !== gridHash
        || !readsCoverage(product, surface.coverage.id) || surface.coverage.maxZoom > MAX_NATIVE_ZOOM) fail(503, 'publication-invalid', 'Publication surface does not match admitted product');
  }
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
  return { ...m.source, provenanceUrl: `${origin}/v1/models/${m.model}/runs/${m.buildId}/provenance` };
}

export function publicManifest(m: ManifestV5, origin: string): ManifestV5 {
  return { ...m, source: servedSource(m, origin) };
}

export function artifact(m: ManifestV5, layer: LayerId, frame: string) {
  validateId(frame);
  const item = artifactIndexes.get(m)?.get(`${layer}/${frame}`);
  if (!item) fail(404, 'unknown-resource', 'Unknown frame or layer');
  return item;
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
