import pMap from 'p-map';
import {
  assertProfileLayoutBindingV5, assertSampleLayoutBindingV5, decodeSparseCoverage, manifestV5Schema, MAX_COVERAGE_DESCRIPTOR_BYTES,
  MAX_MANIFEST_BYTES, MAX_MANIFEST_JSON_TOKENS, MAX_SPARSE_COVERAGE_BYTES, parseBoundedJson, sameGrid, sparseCoverageDescriptorSchema,
  sparseCoverageLookup, type ForecastSurfaceV5, type ManifestV5, type ModelId, type SparseCoverageMask
} from '@av/contracts';
import { planSample, samplingCovered, type SamplePlan } from '@av/forecast';
import { sha256Hex, type ArchiveReadStore } from './storage.js';

/** Ranges at most `gap` bytes apart are one read of at most `span` bytes. */
interface Joining { readonly gap: number; readonly span: number }
const JOINING: Joining = { gap: 65_536, span: 4 * 1024 * 1024 };
const RANGE_CONCURRENCY = 16;

/** What reading a published build needs of its store. */
export type BuildStore = Pick<ArchiveReadStore, 'get' | 'head'>;
interface ByteRange { readonly offset: number; readonly length: number }
interface Shard { readonly key: string; readonly bytes: number; readonly sha256: string }

export async function readBuildManifest(store: BuildStore, model: ModelId, buildId: string, signal?: AbortSignal): Promise<{ manifest: ManifestV5; sha256: string }> {
  const key = `builds/${model}/${buildId}/manifest.json`, object = await store.get(key, undefined, MAX_MANIFEST_BYTES, signal);
  if (!object) throw new Error(`Missing build manifest: ${key}`);
  const manifest = manifestV5Schema.parse(parseBoundedJson(object.bytes, MAX_MANIFEST_JSON_TOKENS));
  if (manifest.model !== model || manifest.buildId !== buildId) throw new Error(`Build manifest identity mismatch: expected ${model}/${buildId}, got ${manifest.model}/${manifest.buildId}`);
  return { manifest, sha256: sha256Hex(object.bytes) };
}

/** The surface's coverage, checked against the hashes and grid its manifest names. */
export async function readSurfaceMask(store: BuildStore, surface: ForecastSurfaceV5, signal?: AbortSignal): Promise<SparseCoverageMask> {
  const { maskKey, hash } = surface.coverage, object = await store.get(maskKey, undefined, MAX_COVERAGE_DESCRIPTOR_BYTES, signal);
  if (!object || sha256Hex(object.bytes) !== hash) throw new Error(`Coverage descriptor missing or corrupt: ${maskKey}`);
  const descriptor = sparseCoverageDescriptorSchema.parse(parseBoundedJson(object.bytes)), { grid, gridHash, bounds, maxZoom, files } = descriptor;
  if (gridHash !== surface.gridHash || !sameGrid(grid, surface.grid)) throw new Error(`Coverage descriptor grid mismatch: ${maskKey}`);
  const sparseKey = maskKey.replace(/\/manifest\.json$/, '/sparse.bin'), sparse = await store.get(sparseKey, undefined, MAX_SPARSE_COVERAGE_BYTES, signal);
  if (!sparse || sparse.bytes.byteLength !== files.sparse.bytes || sha256Hex(sparse.bytes) !== files.sparse.sha256) throw new Error(`Sparse coverage missing or corrupt: ${sparseKey}`);
  const coverage = decodeSparseCoverage(sparse.bytes, surface.gridHash), binding = { grid, gridHash, coverageHash: hash, blockIds: coverage.blockIds };
  assertSampleLayoutBindingV5(surface, binding);
  if (surface.profiles) assertProfileLayoutBindingV5(surface, binding);
  return { grid: surface.grid, bounds, coverage, tiles: new Uint8Array(0), maxZoom };
}

/** The cell `/profile` reads at a place (`apps/api/src/profile.ts`): the heaviest covered neighbour, or null outside. */
export function profileDonor(mask: SparseCoverageMask, lat: number, lon: number): SamplePlan['contributors'][number] | null {
  const neighbourhood = samplingCovered(mask, lat, lon) ? planSample(mask.grid, lat, lon) : null;
  return neighbourhood?.contributors.filter(cell => sparseCoverageLookup(mask.coverage, cell.column, cell.row)?.output)
    .sort((a, b) => b.weight - a.weight)[0] ?? null;
}

/** A surface's sample shards by frame group. */
export function sampleGroups(surface: ForecastSurfaceV5) {
  const groups = new Map<number, { firstFrame: number; frameCount: number; shards: ForecastSurfaceV5['samples']['shards'][number][] }>();
  for (const shard of surface.samples.shards) {
    const group = groups.get(shard.group);
    if (group) group.shards.push(shard);
    else groups.set(shard.group, { firstFrame: shard.firstFrame, frameCount: shard.frameCount, shards: [shard] });
  }
  return [...groups].sort(([a], [b]) => a - b).map(([, group]) => ({ ...group, shards: group.shards.sort((a, b) => a.blockShard - b.blockShard) }));
}

/** Joins byte ranges at most `maxGapBytes` apart into spans of at most `maxSpanBytes`. */
export function coalesceByteRanges<T extends { readonly byteRange: ByteRange }>(
  items: readonly T[], maxGapBytes = JOINING.gap, maxSpanBytes = JOINING.span
): { readonly offset: number; readonly length: number; readonly items: readonly T[] }[] {
  const sorted = [...items].sort((a, b) => a.byteRange.offset - b.byteRange.offset || a.byteRange.length - b.byteRange.length);
  const spans: { offset: number; end: number; items: T[] }[] = [];
  for (const item of sorted) {
    const { offset } = item.byteRange, end = offset + item.byteRange.length, last = spans.at(-1);
    if (last && offset <= last.end + maxGapBytes && Math.max(last.end, end) - last.offset <= maxSpanBytes) {
      last.end = Math.max(last.end, end);
      last.items.push(item);
    } else spans.push({ offset, end, items: [item] });
  }
  return spans.map(({ offset, end, items }) => ({ offset, length: end - offset, items }));
}

/** Hands each item its bytes of the shard: from the whole object checked by its hash, or from joined ranges pinned to one ETag. */
export async function readShard<T extends { readonly byteRange: ByteRange }>(
  store: BuildStore, shard: Shard, items: readonly T[], mode: 'whole' | 'range', apply: (item: T, bytes: Uint8Array) => void, signal?: AbortSignal, joining = JOINING
): Promise<void> {
  for (const { byteRange: { offset, length } } of items) {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0 || offset + length > shard.bytes) {
      throw new RangeError(`Byte range [${offset}, +${length}) exceeds shard size ${shard.bytes}: ${shard.key}`);
    }
  }
  if (mode === 'whole') {
    const object = await store.get(shard.key, undefined, shard.bytes, signal);
    if (!object || object.bytes.byteLength !== shard.bytes || sha256Hex(object.bytes) !== shard.sha256) throw new Error(`Shard missing or hash mismatch: ${shard.key}`);
    for (const item of items) apply(item, object.bytes.subarray(item.byteRange.offset, item.byteRange.offset + item.byteRange.length));
    return;
  }
  const head = await store.head(shard.key, signal);
  if (!head || head.size !== shard.bytes || !head.etag || (head.metadata?.sha256 !== undefined && head.metadata.sha256 !== shard.sha256)) {
    throw new Error(`Shard header missing or mismatch: ${shard.key}`);
  }
  await pMap(coalesceByteRanges(items, joining.gap, joining.span), async span => {
    const object = await store.get(shard.key, { offset: span.offset, length: span.length }, span.length, signal);
    if (!object || object.bytes.byteLength !== span.length || object.etag !== head.etag) throw new Error(`Shard range missing, truncated or ETag changed: ${shard.key}`);
    for (const item of span.items) {
      const start = item.byteRange.offset - span.offset;
      apply(item, object.bytes.subarray(start, start + item.byteRange.length));
    }
  }, { concurrency: RANGE_CONCURRENCY, signal });
}
