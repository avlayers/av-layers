import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import * as z from 'zod';
import {
  buildIdSchema,
  encodeBoundedJson,
  MAX_MANIFEST_BYTES,
  MAX_MANIFEST_JSON_TOKENS,
  modelIdSchema,
  parseBoundedJson,
  type ModelId
} from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import { archiveGenerationManifestSchema, decodePointsZst, type PointSampleRow } from './extract.js';
import { putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const MAX_COMPACTED_PART_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_PART_ROWS = 250_000;
const MAX_DECOMPRESSED_PART_BYTES = 128 * 1024 * 1024;
const COMPACT_MANIFEST_JSON_TOKENS = Math.max(MAX_MANIFEST_JSON_TOKENS, 131_072);
const COMPACT_MANIFEST_MAX_CONTAINER_ENTRIES = 8_192;
const HEAD_CONCURRENCY = 8;

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const environmentSchema = z.enum(['production', 'staging']);
const partitionKeySchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);

const compactedPartEntrySchema = z.strictObject({
  partIndex: z.number().int().nonnegative(),
  key: z.string().min(1),
  bytes: z.number().int().positive().max(MAX_COMPACTED_PART_BYTES),
  uncompressedBytes: z.number().int().positive().max(MAX_DECOMPRESSED_PART_BYTES),
  sha256: sha256Schema,
  rowCount: z.number().int().positive(),
  minSpatialCellId: z.string().regex(/^[0-9a-f]{16}$/),
  maxSpatialCellId: z.string().regex(/^[0-9a-f]{16}$/)
});

const compactedSourceRefSchema = z.strictObject({
  buildId: buildIdSchema,
  generationHash: sha256Schema,
  manifestKey: z.string().min(1),
  pointsSha256: sha256Schema
});

const compactionGenerationManifestSchema = z.strictObject({
  version: z.literal(1),
  environment: environmentSchema,
  model: modelIdSchema,
  partitionKey: partitionKeySchema,
  compactionId: sha256Schema,
  previousCompactionId: sha256Schema.nullable(),
  maxPartBytes: z.number().int().min(128).max(MAX_COMPACTED_PART_BYTES),
  maxPartRows: z.number().int().positive(),
  sources: z.array(compactedSourceRefSchema).min(1),
  lateArrivalBuildIds: z.array(buildIdSchema),
  totalRows: z.number().int().nonnegative(),
  parts: z.array(compactedPartEntrySchema)
});

const catalogGenerationPointerSchema = z.strictObject({
  version: z.literal(1),
  environment: environmentSchema,
  model: modelIdSchema,
  partitionKey: partitionKeySchema,
  seq: z.number().int().positive(),
  compactionId: sha256Schema,
  previousCompactionId: sha256Schema.nullable(),
  manifestKey: z.string().min(1),
  manifestSha256: sha256Schema,
  updatedAt: z.string().datetime()
});

type CompactionGenerationManifest = z.infer<typeof compactionGenerationManifestSchema>;
type CatalogGenerationPointer = z.infer<typeof catalogGenerationPointerSchema>;

interface CompactedPointRow extends PointSampleRow {
  readonly buildId: string;
  readonly spatialCellId: string;
}

export function decodeCompactedPartZst(bytes: Uint8Array, maxOutputLength = MAX_DECOMPRESSED_PART_BYTES): CompactedPointRow[] {
  const raw = zstdDecompressSync(bytes, { maxOutputLength });
  return JSON.parse(raw.toString('utf8')) as CompactedPointRow[];
}

function catalogSeqKey(environment: Environment, model: ModelId, partitionKey: string, seq: number): string {
  return `compacted/v1/${environment}/${model}/${partitionKey}/catalog/seq-${String(seq).padStart(8, '0')}.json`;
}

function generationManifestKey(environment: Environment, model: ModelId, partitionKey: string, compactionId: string): string {
  return `compacted/v1/${environment}/${model}/${partitionKey}/gen-${compactionId}/manifest.json`;
}

/** Resolve the latest valid immutable catalog pointer for a compacted partition (zero overwrites). */
export async function resolveLatestCompactionCatalog(
  archiveStore: ArchiveReadStore,
  environment: Environment,
  model: ModelId,
  partitionKey: string,
  signal?: AbortSignal
): Promise<CatalogGenerationPointer | null> {
  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  partitionKeySchema.parse(partitionKey);

  const prefix = `compacted/v1/${environment}/${model}/${partitionKey}/catalog/seq-`;
  const listed = await archiveStore.list(prefix, signal);
  if (listed.length === 0) return null;

  const pointers: CatalogGenerationPointer[] = [];
  for (const item of listed) {
    if (!item.key.endsWith('.json')) continue;
    const obj = await archiveStore.get(item.key, undefined, MAX_MANIFEST_BYTES, signal);
    if (!obj) continue;
    const parsed = catalogGenerationPointerSchema.parse(parseBoundedJson(obj.bytes));
    if (parsed.environment !== environment || parsed.model !== model || parsed.partitionKey !== partitionKey) {
      throw new Error(`Compaction catalog identity mismatch at ${item.key}`);
    }
    if (item.key !== catalogSeqKey(environment, model, partitionKey, parsed.seq)) {
      throw new Error(`Compaction catalog sequence key mismatch at ${item.key}`);
    }
    const expectedManifestKey = generationManifestKey(environment, model, partitionKey, parsed.compactionId);
    if (parsed.manifestKey !== expectedManifestKey) {
      throw new Error(`Compaction catalog manifestKey outside prefix at ${item.key}: ${parsed.manifestKey}`);
    }
    pointers.push(parsed);
  }
  if (pointers.length === 0) return null;
  pointers.sort((a, b) => a.seq - b.seq);
  for (let i = 0; i < pointers.length; i++) {
    const cur = pointers[i]!;
    if (cur.seq !== i + 1) {
      throw new Error(`Compaction catalog sequence gap at seq ${cur.seq} (expected ${i + 1})`);
    }
    const prev = i > 0 ? pointers[i - 1]! : null;
    if ((prev?.compactionId ?? null) !== cur.previousCompactionId) {
      throw new Error(`Compaction catalog chain broken at seq ${cur.seq}`);
    }
  }
  return pointers[pointers.length - 1]!;
}

interface CompactPointGenerationsOptions {
  readonly archiveStore: ArchiveWriteStore;
  readonly environment: Environment;
  readonly model: ModelId;
  readonly partitionKey: string;
  readonly sourceManifestKeys: readonly string[];
  readonly spatialCellByCoordId: ReadonlyMap<string, string>;
  readonly maxPartBytes?: number;
  readonly maxPartRows?: number;
  readonly now?: () => Date;
  readonly signal?: AbortSignal;
}

/**
 * Compact one or more point-archive build generations into immutable, Morton-sorted Zstd parts
 * bounded by hard byte (<= 128 MiB) and row caps, then commit an immutable sequential catalog pointer
 * via If-None-Match: "*" (atomic CAS, zero in-place overwrites, late-arrival safe).
 */
export async function compactPointGenerations(options: CompactPointGenerationsOptions): Promise<{
  readonly catalog: CatalogGenerationPointer;
  readonly manifest: CompactionGenerationManifest;
}> {
  const {
    archiveStore, environment, model, partitionKey, sourceManifestKeys, spatialCellByCoordId,
    maxPartBytes = MAX_COMPACTED_PART_BYTES, maxPartRows = DEFAULT_MAX_PART_ROWS,
    now = () => new Date(), signal
  } = options;
  signal?.throwIfAborted();

  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  partitionKeySchema.parse(partitionKey);
  if (!Number.isSafeInteger(maxPartBytes) || maxPartBytes < 128 || maxPartBytes > MAX_COMPACTED_PART_BYTES) {
    throw new RangeError(`maxPartBytes must be between 128 and ${MAX_COMPACTED_PART_BYTES}`);
  }
  if (!Number.isSafeInteger(maxPartRows) || maxPartRows < 1) {
    throw new RangeError('maxPartRows must be a positive integer');
  }
  if (sourceManifestKeys.length === 0) {
    throw new Error('compactPointGenerations requires at least one sourceManifestKey');
  }

  // Resolve prior catalog state so late-arriving builds merge seamlessly with prior sources.
  const latestCatalog = await resolveLatestCompactionCatalog(archiveStore, environment, model, partitionKey, signal);
  const priorSourceKeys = new Set<string>();
  const priorBuildIds = new Set<string>();
  let prevMan: CompactionGenerationManifest | null = null;
  if (latestCatalog) {
    const prevManObj = await archiveStore.get(latestCatalog.manifestKey, undefined, MAX_MANIFEST_BYTES, signal);
    if (!prevManObj || sha256Hex(prevManObj.bytes) !== latestCatalog.manifestSha256) {
      throw new Error(`Previous compaction manifest missing or corrupt: ${latestCatalog.manifestKey}`);
    }
    prevMan = compactionGenerationManifestSchema.parse(
      parseBoundedJson(prevManObj.bytes, COMPACT_MANIFEST_JSON_TOKENS, COMPACT_MANIFEST_MAX_CONTAINER_ENTRIES)
    );
    if (
      prevMan.environment !== environment
      || prevMan.model !== model
      || prevMan.partitionKey !== partitionKey
      || prevMan.compactionId !== latestCatalog.compactionId
      || prevMan.previousCompactionId !== latestCatalog.previousCompactionId
    ) {
      throw new Error(`Previous compaction manifest identity mismatch at ${latestCatalog.manifestKey}`);
    }
    for (const src of prevMan.sources) {
      priorSourceKeys.add(src.manifestKey);
      priorBuildIds.add(src.buildId);
    }
  }

  const allSourceKeys = [...new Set([...priorSourceKeys, ...sourceManifestKeys])].sort();
  const seenBuildIds = new Set<string>();
  const sources: CompactionGenerationManifest['sources'][number][] = [];
  const rows: CompactedPointRow[] = [];
  const lateArrivalBuildIds: string[] = [];

  for (const key of allSourceKeys) {
    const manObj = await archiveStore.get(key, undefined, MAX_MANIFEST_BYTES, signal);
    if (!manObj) throw new Error(`Source point manifest not found: ${key}`);
    const genMan = archiveGenerationManifestSchema.parse(parseBoundedJson(manObj.bytes));
    if (genMan.environment !== environment || genMan.model !== model) {
      throw new Error(`Source manifest identity mismatch at ${key}: expected ${environment}/${model}`);
    }
    const expectedPointsKey = `points/v1/${environment}/${model}/${genMan.buildId}/gen-${genMan.generationHash}/points.json.zst`;
    if (genMan.files.points.key !== expectedPointsKey) {
      throw new Error(`Source points key outside generation prefix: ${genMan.files.points.key}`);
    }
    if (genMan.files.points.bytes > MAX_DECOMPRESSED_PART_BYTES) {
      throw new Error(`Source points object exceeds size budget: ${genMan.files.points.bytes}`);
    }
    if (seenBuildIds.has(genMan.buildId)) {
      throw new Error(`Duplicate buildId across compacted source generations: ${genMan.buildId}`);
    }
    seenBuildIds.add(genMan.buildId);

    const ptsObj = await archiveStore.get(genMan.files.points.key, undefined, genMan.files.points.bytes, signal);
    if (!ptsObj || ptsObj.bytes.byteLength !== genMan.files.points.bytes || sha256Hex(ptsObj.bytes) !== genMan.files.points.sha256) {
      throw new Error(`Source points missing or corrupt: ${genMan.files.points.key}`);
    }
    sources.push({
      buildId: genMan.buildId,
      generationHash: genMan.generationHash,
      manifestKey: key,
      pointsSha256: genMan.files.points.sha256
    });
    if (latestCatalog && !priorBuildIds.has(genMan.buildId)) {
      lateArrivalBuildIds.push(genMan.buildId);
    }
    const decoded = decodePointsZst(ptsObj.bytes);
    for (const row of decoded) {
      const spatialCellId = spatialCellByCoordId.get(row.coordId);
      if (!spatialCellId || !/^[0-9a-f]{16}$/.test(spatialCellId)) {
        throw new Error(`Missing or invalid 64-bit Morton spatialCellId for coordId ${row.coordId}`);
      }
      rows.push({ ...row, buildId: genMan.buildId, spatialCellId });
    }
  }

  sources.sort((a, b) => a.manifestKey.localeCompare(b.manifestKey));
  lateArrivalBuildIds.sort();

  // If no new sources arrived AND bounds are identical, return existing catalog idempotently.
  if (
    latestCatalog
    && prevMan
    && prevMan.maxPartBytes === maxPartBytes
    && prevMan.maxPartRows === maxPartRows
    && JSON.stringify(prevMan.sources) === JSON.stringify(sources)
  ) {
    return { catalog: latestCatalog, manifest: prevMan };
  }

  // Deterministic compaction ID derived from exact sorted sources + bounds + previous compaction ID.
  const compactionId = sha256Hex(Buffer.from(JSON.stringify({
    version: 1,
    environment,
    model,
    partitionKey,
    previousCompactionId: latestCatalog?.compactionId ?? null,
    maxPartBytes,
    maxPartRows,
    sources
  })));

  // Sort deterministically by 64-bit Morton spatialCellId, then coordId, buildId, frameIndex.
  rows.sort((a, b) =>
    a.spatialCellId < b.spatialCellId ? -1 : a.spatialCellId > b.spatialCellId ? 1
    : a.coordId < b.coordId ? -1 : a.coordId > b.coordId ? 1
    : a.buildId < b.buildId ? -1 : a.buildId > b.buildId ? 1
    : a.frameIndex - b.frameIndex
  );

  // Partition in O(N) using incremental JSON byte accounting, compressing each finalized part once.
  const genPrefix = `compacted/v1/${environment}/${model}/${partitionKey}/gen-${compactionId}`;
  const parts: CompactionGenerationManifest['parts'][number][] = [];
  const committedKeys: string[] = [];

  let partIndex = 0;
  let partJsonStrings: string[] = [];
  let partRows: CompactedPointRow[] = [];
  let partUncompressedBytes = 2; // '[' + ']'

  const flushPart = async (): Promise<void> => {
    if (partRows.length === 0) return;
    const rawJson = Buffer.from(`[${partJsonStrings.join(',')}]`, 'utf8');
    const compressed = new Uint8Array(zstdCompressSync(rawJson));
    if (rawJson.byteLength > maxPartBytes || compressed.byteLength > maxPartBytes) {
      throw new RangeError(`Compacted part exceeds maxPartBytes (${maxPartBytes})`);
    }
    const partKey = `${genPrefix}/part-${String(partIndex).padStart(5, '0')}.json.zst`;
    const res = await putImmutableVerified(archiveStore, partKey, compressed, 'application/zstd', signal);
    committedKeys.push(partKey);
    parts.push({
      partIndex,
      key: partKey,
      bytes: res.bytes,
      uncompressedBytes: rawJson.byteLength,
      sha256: res.sha256,
      rowCount: partRows.length,
      minSpatialCellId: partRows[0]!.spatialCellId,
      maxSpatialCellId: partRows[partRows.length - 1]!.spatialCellId
    });
    partIndex++;
    partJsonStrings = [];
    partRows = [];
    partUncompressedBytes = 2;
  };

  for (const row of rows) {
    const rowJson = JSON.stringify(row);
    const rowBytes = Buffer.byteLength(rowJson, 'utf8');
    if (rowBytes + 2 > maxPartBytes) {
      throw new RangeError(`Single compacted row (${rowBytes + 2} bytes) exceeds maxPartBytes (${maxPartBytes})`);
    }
    const sepBytes = partRows.length > 0 ? 1 : 0;
    if (partRows.length >= maxPartRows || partUncompressedBytes + sepBytes + rowBytes > maxPartBytes) {
      await flushPart();
    }
    partJsonStrings.push(rowJson);
    partRows.push(row);
    partUncompressedBytes += (partRows.length > 1 ? 1 : 0) + rowBytes;
  }
  await flushPart();

  for (let i = 0; i < committedKeys.length; i += HEAD_CONCURRENCY) {
    const batch = committedKeys.slice(i, i + HEAD_CONCURRENCY);
    const heads = await Promise.all(batch.map(key => archiveStore.head(key, signal)));
    for (let j = 0; j < heads.length; j++) {
      if (!heads[j]) throw new Error(`Compacted part missing prior to manifest commit: ${batch[j]}`);
    }
  }

  const nowIso = now().toISOString();
  // Keep content-addressed manifest body 100% deterministic (timestamp stored in object metadata only).
  const manifest: CompactionGenerationManifest = compactionGenerationManifestSchema.parse({
    version: 1,
    environment,
    model,
    partitionKey,
    compactionId,
    previousCompactionId: latestCatalog?.compactionId ?? null,
    maxPartBytes,
    maxPartRows,
    sources,
    lateArrivalBuildIds,
    totalRows: rows.length,
    parts
  });
  const manifestKey = generationManifestKey(environment, model, partitionKey, compactionId);
  const manifestBytes = encodeBoundedJson(
    manifest,
    MAX_MANIFEST_BYTES,
    COMPACT_MANIFEST_JSON_TOKENS,
    COMPACT_MANIFEST_MAX_CONTAINER_ENTRIES
  );
  const manifestRes = await putImmutableVerified(
    archiveStore,
    manifestKey,
    manifestBytes,
    'application/json',
    signal,
    { compacted_at: nowIso }
  );

  // Atomic conditional catalog commit using If-None-Match: "*" on the next monotonic sequence number.
  const nextSeq = (latestCatalog?.seq ?? 0) + 1;
  const catalog: CatalogGenerationPointer = catalogGenerationPointerSchema.parse({
    version: 1,
    environment,
    model,
    partitionKey,
    seq: nextSeq,
    compactionId,
    previousCompactionId: latestCatalog?.compactionId ?? null,
    manifestKey,
    manifestSha256: manifestRes.sha256,
    updatedAt: nowIso
  });
  const catalogKey = catalogSeqKey(environment, model, partitionKey, nextSeq);
  const catalogBytes = encodeBoundedJson(catalog, MAX_MANIFEST_BYTES);
  await putImmutableVerified(archiveStore, catalogKey, catalogBytes, 'application/json', signal);

  return { catalog, manifest };
}
