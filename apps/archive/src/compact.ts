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
import {
  forEachGenerationPointsPart,
  parseArchiveGenerationManifest,
  type ArchiveGenerationManifest,
  type PointSampleRow
} from './extract.js';
import { putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const MAX_COMPACTED_PART_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_PART_ROWS = 250_000;
const MAX_DECOMPRESSED_PART_BYTES = 128 * 1024 * 1024;
const RUN_BLOCK_TARGET_BYTES = 1024 * 1024;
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

interface SortableRowEntry {
  readonly spatialCellId: string;
  readonly coordId: string;
  readonly buildId: string;
  readonly frameIndex: number;
  readonly json: string;
}

function compareSortKeys(a: SortableRowEntry, b: SortableRowEntry): number {
  return a.spatialCellId < b.spatialCellId ? -1 : a.spatialCellId > b.spatialCellId ? 1
    : a.coordId < b.coordId ? -1 : a.coordId > b.coordId ? 1
    : a.buildId < b.buildId ? -1 : a.buildId > b.buildId ? 1
    : a.frameIndex - b.frameIndex;
}

interface RunCursor {
  readonly runIndex: number;
  readonly blocks: readonly Uint8Array[];
  nextBlockIdx: number;
  lines: string[];
  lineIdx: number;
  current: SortableRowEntry;
}

function parsePackedRunLine(line: string): SortableRowEntry {
  const t1 = line.indexOf('\t');
  const t2 = line.indexOf('\t', t1 + 1);
  const t3 = line.indexOf('\t', t2 + 1);
  const t4 = line.indexOf('\t', t3 + 1);
  if (t1 < 0 || t2 < 0 || t3 < 0 || t4 < 0) {
    throw new Error('Corrupt internal compaction run record');
  }
  return {
    spatialCellId: line.slice(0, t1),
    coordId: line.slice(t1 + 1, t2),
    buildId: line.slice(t2 + 1, t3),
    frameIndex: Number(line.slice(t3 + 1, t4)),
    json: line.slice(t4 + 1)
  };
}

function advanceRunCursor(cursor: RunCursor): boolean {
  cursor.lineIdx++;
  while (cursor.lineIdx >= cursor.lines.length) {
    if (cursor.nextBlockIdx >= cursor.blocks.length) {
      cursor.lines = [];
      return false;
    }
    const blockBytes = cursor.blocks[cursor.nextBlockIdx++]!;
    const raw = zstdDecompressSync(blockBytes, { maxOutputLength: MAX_DECOMPRESSED_PART_BYTES }).toString('utf8');
    cursor.lines = raw.length > 0 ? raw.split('\n') : [];
    cursor.lineIdx = 0;
  }
  cursor.current = parsePackedRunLine(cursor.lines[cursor.lineIdx]!);
  return true;
}

function compareCursors(a: RunCursor, b: RunCursor): number {
  return compareSortKeys(a.current, b.current) || (a.runIndex - b.runIndex);
}

function heapPush(heap: RunCursor[], cursor: RunCursor): void {
  heap.push(cursor);
  let idx = heap.length - 1;
  while (idx > 0) {
    const parent = (idx - 1) >> 1;
    if (compareCursors(heap[parent]!, heap[idx]!) <= 0) break;
    const tmp = heap[parent]!;
    heap[parent] = heap[idx]!;
    heap[idx] = tmp;
    idx = parent;
  }
}

function heapPop(heap: RunCursor[]): RunCursor | undefined {
  if (heap.length === 0) return undefined;
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let idx = 0;
    for (;;) {
      const left = idx * 2 + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < heap.length && compareCursors(heap[left]!, heap[smallest]!) < 0) smallest = left;
      if (right < heap.length && compareCursors(heap[right]!, heap[smallest]!) < 0) smallest = right;
      if (smallest === idx) break;
      const tmp = heap[idx]!;
      heap[idx] = heap[smallest]!;
      heap[smallest] = tmp;
      idx = smallest;
    }
  }
  return top;
}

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

/** Resolve and verify both the latest immutable catalog pointer and its compaction generation manifest. */
export async function readLatestCompactionManifest(
  archiveStore: ArchiveReadStore,
  environment: Environment,
  model: ModelId,
  partitionKey: string,
  signal?: AbortSignal
): Promise<{ readonly catalog: CatalogGenerationPointer; readonly manifest: CompactionGenerationManifest } | null> {
  const latestCatalog = await resolveLatestCompactionCatalog(archiveStore, environment, model, partitionKey, signal);
  if (!latestCatalog) return null;
  const prevManObj = await archiveStore.get(latestCatalog.manifestKey, undefined, MAX_MANIFEST_BYTES, signal);
  if (!prevManObj || sha256Hex(prevManObj.bytes) !== latestCatalog.manifestSha256) {
    throw new Error(`Previous compaction manifest missing or corrupt: ${latestCatalog.manifestKey}`);
  }
  const prevMan = compactionGenerationManifestSchema.parse(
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
  return { catalog: latestCatalog, manifest: prevMan };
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
  const priorCompaction = await readLatestCompactionManifest(archiveStore, environment, model, partitionKey, signal);
  const latestCatalog = priorCompaction?.catalog ?? null;
  const prevMan = priorCompaction?.manifest ?? null;
  const priorSourceKeys = new Set<string>();
  const priorBuildIds = new Set<string>();
  if (prevMan) {
    for (const src of prevMan.sources) {
      priorSourceKeys.add(src.manifestKey);
      priorBuildIds.add(src.buildId);
    }
  }

  const allSourceKeys = [...new Set([...priorSourceKeys, ...sourceManifestKeys])].sort();
  const seenBuildIds = new Set<string>();
  const sources: CompactionGenerationManifest['sources'][number][] = [];
  const parsedSources: { key: string; genMan: ArchiveGenerationManifest }[] = [];
  const lateArrivalBuildIds: string[] = [];

  // Pass 1: Validate lightweight generation manifests first so idempotent re-runs skip decompressing point parts.
  for (const key of allSourceKeys) {
    const manObj = await archiveStore.get(key, undefined, MAX_MANIFEST_BYTES, signal);
    if (!manObj) throw new Error(`Source point manifest not found: ${key}`);
    const genMan = parseArchiveGenerationManifest(manObj.bytes);
    if (genMan.environment !== environment || genMan.model !== model) {
      throw new Error(`Source manifest identity mismatch at ${key}: expected ${environment}/${model}`);
    }
    const expectedPrefix = `runs/${environment}/${model}/${genMan.buildId}/${genMan.generationHash}/`;
    if (key !== `${expectedPrefix}manifest.json`) {
      throw new Error(`Source manifest key outside runs prefix: ${key}`);
    }
    if (seenBuildIds.has(genMan.buildId)) {
      throw new Error(`Duplicate buildId across compacted source generations: ${genMan.buildId}`);
    }
    seenBuildIds.add(genMan.buildId);

    const allPartSha = genMan.files.additionalPoints && genMan.files.additionalPoints.length > 0
      ? sha256Hex(Buffer.from([genMan.files.points, ...genMan.files.additionalPoints].map(p => p.sha256).join(':')))
      : genMan.files.points.sha256;
    sources.push({
      buildId: genMan.buildId,
      generationHash: genMan.generationHash,
      manifestKey: key,
      pointsSha256: allPartSha
    });
    parsedSources.push({ key, genMan });
    if (latestCatalog && !priorBuildIds.has(genMan.buildId)) {
      lateArrivalBuildIds.push(genMan.buildId);
    }
  }

  sources.sort((a, b) => a.manifestKey.localeCompare(b.manifestKey));
  lateArrivalBuildIds.sort();

  // If no new sources arrived AND bounds are identical, return existing catalog idempotently without reading point parts.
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

  // Pass 2: Stream one bounded source part at a time, sort locally, and spill into 1 MiB Zstd-compressed in-memory blocks.
  const sortedRuns: (readonly Uint8Array[])[] = [];
  let totalRows = 0;

  for (const { genMan } of parsedSources) {
    await forEachGenerationPointsPart(archiveStore, genMan, partRows => {
      if (partRows.length === 0) return;
      const entries: SortableRowEntry[] = new Array(partRows.length);
      for (let i = 0; i < partRows.length; i++) {
        const row = partRows[i]!;
        const spatialCellId = spatialCellByCoordId.get(row.coordId);
        if (!spatialCellId || !/^[0-9a-f]{16}$/.test(spatialCellId)) {
          throw new Error(`Missing or invalid 64-bit Morton spatialCellId for coordId ${row.coordId}`);
        }
        const compactedRow: CompactedPointRow = { ...row, buildId: genMan.buildId, spatialCellId };
        const json = JSON.stringify(compactedRow);
        const rowBytes = Buffer.byteLength(json, 'utf8');
        if (rowBytes + 2 > maxPartBytes) {
          throw new RangeError(`Single compacted row (${rowBytes + 2} bytes) exceeds maxPartBytes (${maxPartBytes})`);
        }
        entries[i] = {
          spatialCellId,
          coordId: row.coordId,
          buildId: genMan.buildId,
          frameIndex: row.frameIndex,
          json
        };
      }
      entries.sort(compareSortKeys);
      totalRows += entries.length;

      const blocks: Uint8Array[] = [];
      let blockLines: string[] = [];
      let blockBytes = 0;
      for (const e of entries) {
        const line = `${e.spatialCellId}\t${e.coordId}\t${e.buildId}\t${e.frameIndex}\t${e.json}`;
        const lineBytes = Buffer.byteLength(line, 'utf8');
        if (blockLines.length > 0 && blockBytes + 1 + lineBytes > RUN_BLOCK_TARGET_BYTES) {
          blocks.push(new Uint8Array(zstdCompressSync(Buffer.from(blockLines.join('\n'), 'utf8'))));
          blockLines = [];
          blockBytes = 0;
        }
        blockLines.push(line);
        blockBytes += (blockLines.length > 1 ? 1 : 0) + lineBytes;
      }
      if (blockLines.length > 0) {
        blocks.push(new Uint8Array(zstdCompressSync(Buffer.from(blockLines.join('\n'), 'utf8'))));
      }
      sortedRuns.push(blocks);
    }, signal);
  }

  // Pass 3: Streaming k-way min-heap merge across compressed runs, holding only one 1 MiB block per cursor.
  const genPrefix = `compacted/v1/${environment}/${model}/${partitionKey}/gen-${compactionId}`;
  const parts: CompactionGenerationManifest['parts'][number][] = [];
  const committedKeys: string[] = [];

  let partIndex = 0;
  let partJsonStrings: string[] = [];
  let partRowCount = 0;
  let partMinSpatialCellId = '';
  let partMaxSpatialCellId = '';
  let partUncompressedBytes = 2; // '[' + ']'

  const flushPart = async (): Promise<void> => {
    if (partRowCount === 0) return;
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
      rowCount: partRowCount,
      minSpatialCellId: partMinSpatialCellId,
      maxSpatialCellId: partMaxSpatialCellId
    });
    partIndex++;
    partJsonStrings = [];
    partRowCount = 0;
    partMinSpatialCellId = '';
    partMaxSpatialCellId = '';
    partUncompressedBytes = 2;
  };

  const heap: RunCursor[] = [];
  for (let r = 0; r < sortedRuns.length; r++) {
    const cursor: RunCursor = {
      runIndex: r,
      blocks: sortedRuns[r]!,
      nextBlockIdx: 0,
      lines: [],
      lineIdx: -1,
      current: { spatialCellId: '', coordId: '', buildId: '', frameIndex: 0, json: '' }
    };
    if (advanceRunCursor(cursor)) {
      heapPush(heap, cursor);
    }
  }

  for (;;) {
    const top = heapPop(heap);
    if (!top) break;
    const entry = top.current;
    if (advanceRunCursor(top)) {
      heapPush(heap, top);
    }
    const rowBytes = Buffer.byteLength(entry.json, 'utf8');
    const sepBytes = partRowCount > 0 ? 1 : 0;
    if (partRowCount >= maxPartRows || partUncompressedBytes + sepBytes + rowBytes > maxPartBytes) {
      await flushPart();
    }
    if (partRowCount === 0) {
      partMinSpatialCellId = entry.spatialCellId;
    }
    partMaxSpatialCellId = entry.spatialCellId;
    partJsonStrings.push(entry.json);
    partRowCount++;
    partUncompressedBytes += (partRowCount > 1 ? 1 : 0) + rowBytes;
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
    totalRows,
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
  const stripUpdatedAt = ({ updatedAt: _u, ...rest }: CatalogGenerationPointer) => rest;
  const expectedCatalogCore = JSON.stringify(stripUpdatedAt(catalog));
  const catalogRes = await putImmutableVerified(
    archiveStore,
    catalogKey,
    catalogBytes,
    'application/json',
    signal,
    { updated_at: nowIso },
    existingBytes => {
      try {
        const parsed = catalogGenerationPointerSchema.parse(parseBoundedJson(existingBytes, COMPACT_MANIFEST_JSON_TOKENS));
        return JSON.stringify(stripUpdatedAt(parsed)) === expectedCatalogCore;
      } catch {
        return false;
      }
    }
  );
  const committedCatalog = catalogRes.existingBytes
    ? catalogGenerationPointerSchema.parse(parseBoundedJson(catalogRes.existingBytes, COMPACT_MANIFEST_JSON_TOKENS))
    : catalog;

  return { catalog: committedCatalog, manifest };
}
