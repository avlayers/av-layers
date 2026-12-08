import { CELL_BYTES, MAX_COVERAGE_DESCRIPTOR_BYTES, MAX_SPARSE_COVERAGE_BYTES, PAGED_SPARSE_BLOCK_BYTES, PAGED_SPARSE_PAGE_BLOCKS, PAGED_SPARSE_ROOT_LIMIT, SAMPLE_BLOCK_SIZE, assertProfileLayoutBindingV5, assertSampleLayoutBindingV5, assertSparseCoverageHalo, canonicalGridJson, createSparseCoverage, decodePagedSparsePage, lookupPagedSparseBlock, pagedBlockExtent, pagedSparsePageIndex, parsePagedSparseRoot, sha256Hex, sparseCoverageDescriptorSchema, coveragePrefix, decodeSparseCoverage, sameGrid, type ForecastSurfaceV5, type PagedSparseRoot, type SparseCoverageDescriptor, type SparseCoverageMask } from '@av/contracts';
import { SAMPLE_SHARD_TARGET_BYTES, planSample, prepareShardedSamplePackLayout, type ShardedSamplePackLayout } from '@av/forecast';
import { countCacheHit, ByteCache, MaterializedReads, ObjectSizeError, ResourceLimitError, perBucket, readVerifiedObject, readBoundedStream, parseBoundedJson, reserveAllocation, estimateJsonBytes, type WaitContext } from './resources';

export class CoverageError extends Error {}
interface FrameGroupShard {
  group: number; firstFrame: number; frameCount: number; blockShard: number;
  firstBlock: number; blockCount: number; storedCells: number; bytes: number; key: string; sha256: string;
}
interface FrameGroup {
  group: number; firstFrame: number; frameCount: number; channelCount: number; shards: readonly FrameGroupShard[];
}
export interface ResolvedSparseCoverage {
  descriptor: SparseCoverageDescriptor;
  mask: SparseCoverageMask;
  layouts: ReadonlyMap<number, ShardedSamplePackLayout>;
  profileLayouts: ReadonlyMap<string, ShardedSamplePackLayout>;
  groups: readonly FrameGroup[];
}
interface SparseTiles { descriptor: SparseCoverageDescriptor; tiles: Uint8Array }
const caches = new WeakMap<R2Bucket, ByteCache<string, ResolvedSparseCoverage | SparseTiles>>();
const flights = new WeakMap<R2Bucket, MaterializedReads<ResolvedSparseCoverage | SparseTiles>>();
const scalarBindings = new WeakMap<ResolvedSparseCoverage, WeakSet<ForecastSurfaceV5>>();
const profileBindings = new WeakMap<ResolvedSparseCoverage, WeakSet<ForecastSurfaceV5>>();
const surfaceGroups = new WeakMap<ForecastSurfaceV5, readonly FrameGroup[]>();
const tileFlights = new WeakMap<R2Bucket, MaterializedReads<SparseTiles>>();
const COVERAGE_CACHE_BYTES = 24 * 1024 * 1024;
// Each configured native/fine surface retains a mask and tile entry; the byte cap stays fixed.
const COVERAGE_CACHE_ENTRIES = 32;
const MAX_API_SPARSE_BYTES = MAX_SPARSE_COVERAGE_BYTES;
interface SparseLease { refs: number; loading: boolean; bytes: number; release?: () => void; value?: ResolvedSparseCoverage }
const sparseLeases = new WeakMap<R2Bucket, Map<string, SparseLease>>();
const PAGED_POINT_PAGES = 4;
const pagedFlights = new WeakMap<R2Bucket, MaterializedReads<ResolvedSparseCoverage | null>>();
interface PagedReference { sha256: string; bytes: number }

/** True when this isolate already holds the full sparse directory for `hash`. */
function sparseCoverageResident(bucket: R2Bucket, hash: string): boolean {
  return Boolean(caches.get(bucket)?.get(hash) || sparseLeases.get(bucket)?.get(hash)?.value);
}

/** @internal */
export function coverageMemory(bucket: R2Bucket): { cachedBytes: number; leasedBytes: number; leaseRefs: number } {
  const leases = [...(sparseLeases.get(bucket)?.values() ?? [])];
  return { cachedBytes: caches.get(bucket)?.bytes ?? 0, leasedBytes: leases.reduce((sum, lease) => sum + lease.bytes, 0), leaseRefs: leases.reduce((sum, lease) => sum + lease.refs, 0) };
}

function coverageCache(): Cache | undefined {
  return (globalThis as { caches?: CacheStorage & { default?: Cache } }).caches?.default;
}

function coverageBlobUrl(digest: string): string {
  return `https://coverage.av/blob/${digest}`;
}

async function matchVerifiedBlob(digest: string, limit: number, signal: AbortSignal, reserved: boolean): Promise<Uint8Array | undefined> {
  const cache = coverageCache();
  if (!cache || !/^[a-f0-9]{64}$/.test(digest)) return undefined;
  let hit: Response | undefined;
  try { hit = await cache.match(new Request(coverageBlobUrl(digest))); }
  catch { return undefined; }
  if (!hit?.body) return undefined;
  try {
    signal.throwIfAborted();
    const length = hit.headers.get('content-length');
    if (length !== null && (!Number.isSafeInteger(Number(length)) || Number(length) <= 0 || Number(length) > limit)) {
      await hit.body.cancel();
      return undefined;
    }
    const bytes = await readBoundedStream(hit.body, limit, undefined, { signal, reserved });
    return bytes.byteLength ? bytes : undefined;
  } catch {
    void hit.body.cancel().catch(() => {});
    signal.throwIfAborted();
    return undefined;
  }
}

async function rememberVerifiedBlob(digest: string, bytes: Uint8Array): Promise<void> {
  const cache = coverageCache();
  if (!cache) return;
  let release: () => void;
  try { release = reserveAllocation(bytes.byteLength * 2); }
  catch { return; }
  try {
    await cache.put(new Request(coverageBlobUrl(digest)), new Response(bytes, {
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength) }
    }));
  } catch { /* Cache population is optional. */ }
  finally { release(); }
}

/** Verified bytes stay in the Cache API under their SHA-256. The in-memory cache remains the hot path. */
async function readVerifiedBlob(bucket: R2Bucket, key: string, digest: string, limit: number, ctx: WaitContext | undefined, signal: AbortSignal, label: string, reserved = false): Promise<Uint8Array> {
  signal.throwIfAborted();
  const cached = await matchVerifiedBlob(digest, limit, signal, reserved);
  signal.throwIfAborted();
  if (cached && await sha256Hex(cached) === digest) {
    signal.throwIfAborted();
    countCacheHit(ctx);
    return cached;
  }
  const bytes = await readVerifiedObject(bucket, key, { sha256: digest }, limit, ctx, signal, {
    missing: () => { throw new CoverageError(`${label} missing`); },
    invalid: () => { throw new CoverageError(`${label} hash mismatch`); },
    reserved
  });
  const stored = rememberVerifiedBlob(digest, bytes);
  if (ctx) ctx.waitUntil(stored);
  else await stored;
  signal.throwIfAborted();
  return bytes;
}

export async function resolveSparseTiles(bucket: R2Bucket, surface: ForecastSurfaceV5, bounds?: readonly number[], ctx?: WaitContext, waiterSignal?: AbortSignal): Promise<SparseTiles> {
  waiterSignal?.throwIfAborted();
  const { hash, maskKey } = surface.coverage, prefix = coveragePrefix(hash), cacheKey = `${hash}/tiles`;
  if (maskKey !== `${prefix}/manifest.json`) throw new CoverageError('Invalid coverage descriptor key');
  const cache = perBucket(caches, bucket, () => new ByteCache(COVERAGE_CACHE_ENTRIES, COVERAGE_CACHE_BYTES));
  let result = cache.get(cacheKey) as SparseTiles | undefined;
  if (result) countCacheHit(ctx);
  if (!result) {
    const reads = perBucket(tileFlights, bucket, () => new MaterializedReads(2));
    result = await reads.run(cacheKey, async signal => {
      const bytes = await readVerifiedBlob(bucket, maskKey, hash, MAX_COVERAGE_DESCRIPTOR_BYTES, ctx, signal, 'Coverage descriptor');
      let descriptor: SparseCoverageDescriptor;
      try { descriptor = sparseCoverageDescriptorSchema.parse(parseBoundedJson(bytes)); }
      catch { throw new CoverageError('Invalid sparse coverage descriptor'); }
      if (await sha256Hex(new TextEncoder().encode(canonicalGridJson(descriptor.grid))) !== descriptor.gridHash) throw new CoverageError('Sparse coverage grid hash mismatch');
      const tiles = await readVerifiedBlob(bucket, `${prefix}/tiles.bin`, descriptor.files.tiles.sha256, descriptor.files.tiles.bytes, ctx, signal, 'Coverage tiles');
      if (tiles.length !== descriptor.files.tiles.bytes) throw new CoverageError('Coverage tiles hash mismatch');
      const value = { descriptor, tiles };
      cache.set(cacheKey, value, tiles.byteLength + bytes.length * 4, Date.now() + 3_600_000);
      return value;
    }, ctx, waiterSignal) as SparseTiles;
  }
  assertSurfaceCoverage(result.descriptor, surface, bounds);
  return result;
}

function assertSurfaceCoverage(descriptor: SparseCoverageDescriptor, surface: ForecastSurfaceV5, bounds?: readonly number[]): void {
  if (descriptor.id !== surface.coverage.id || descriptor.maxZoom < surface.coverage.maxZoom || descriptor.gridHash !== surface.gridHash
      || descriptor.gridHash !== surface.coverage.gridHash || !sameGrid(descriptor.grid, surface.grid)
      || (bounds && JSON.stringify(descriptor.bounds) !== JSON.stringify(bounds))) throw new CoverageError('Coverage geometry disagrees with publication');
}

function bindLayout(coverage: ResolvedSparseCoverage, surface: ForecastSurfaceV5, kind: 'sample' | 'profile'): void {
  const bindings = kind === 'sample' ? scalarBindings : profileBindings;
  let admitted = bindings.get(coverage);
  if (admitted?.has(surface)) return;
  const { mask, descriptor } = coverage;
  const check = kind === 'sample' ? assertSampleLayoutBindingV5 : assertProfileLayoutBindingV5;
  try { check(surface, { grid: mask.grid, gridHash: descriptor.gridHash, coverageHash: surface.coverage.hash, blockIds: mask.coverage.blockIds }); }
  catch { throw new CoverageError(`Coverage ${kind} layout disagrees with publication`); }
  if (!admitted) { admitted = new WeakSet(); bindings.set(coverage, admitted); }
  admitted.add(surface);
}

function frameGroups(surface: ForecastSurfaceV5): readonly FrameGroup[] {
  const cached = surfaceGroups.get(surface);
  if (cached) return cached;
  const shards = surface.samples.shards;
  const grouped = new Map<number, { firstFrame: number; frameCount: number; channelCount: number; shards: FrameGroupShard[] }>();
  for (const shard of shards) {
    const channelCount = shard.frameCount * surface.layers.length;
    const group = grouped.get(shard.group);
    if (!group) grouped.set(shard.group, { firstFrame: shard.firstFrame, frameCount: shard.frameCount, channelCount, shards: [shard] });
    else {
      if (group.firstFrame !== shard.firstFrame || group.frameCount !== shard.frameCount) throw new CoverageError('Inconsistent frame group shard');
      group.shards.push(shard);
    }
  }
  const result = [...grouped.entries()].sort(([left], [right]) => left - right)
    .map(([group, value]) => ({ group, ...value, shards: value.shards.slice().sort((left, right) => left.blockShard - right.blockShard) }));
  surfaceGroups.set(surface, result);
  return result;
}

export async function resolveSparseCoverage(bucket: R2Bucket, surface: ForecastSurfaceV5, ctx?: WaitContext, bounds?: readonly number[], waiterSignal?: AbortSignal, kind: 'sample' | 'profile' = 'sample'): Promise<{ coverage: ResolvedSparseCoverage; release: () => void }> {
  waiterSignal?.throwIfAborted();
  const { hash, maskKey } = surface.coverage, prefix = coveragePrefix(hash), cacheKey = hash;
  if (maskKey !== `${prefix}/manifest.json`) throw new CoverageError('Invalid coverage descriptor key');
  const leases = perBucket(sparseLeases, bucket, () => new Map());
  let lease = leases.get(cacheKey);
  if (!lease) { lease = { refs: 0, loading: false, bytes: 0 }; leases.set(cacheKey, lease); }
  lease.refs++;
  const state = lease;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (--state.refs === 0 && !state.loading) { state.release?.(); leases.delete(cacheKey); }
  };
  try {
  const cache = perBucket(caches, bucket, () => new ByteCache(COVERAGE_CACHE_ENTRIES, COVERAGE_CACHE_BYTES));
  let resolved = state.value ?? cache.get(cacheKey) as ResolvedSparseCoverage | undefined;
  if (resolved) {
    countCacheHit(ctx);
    if (!state.release) { state.bytes = sparseRetainedBytes(resolved); state.release = reserveAllocation(state.bytes); }
    state.value = resolved;
  }
  if (!resolved) {
    const reads = perBucket(flights, bucket, () => new MaterializedReads(2));
    resolved = await reads.run(cacheKey, async signal => {
      state.loading = true;
      try {
      const { descriptor, tiles } = await resolveSparseTiles(bucket, surface, bounds, ctx, signal);
      signal.throwIfAborted();
      if (descriptor.files.sparse.bytes > MAX_API_SPARSE_BYTES) throw new CoverageError('Sparse coverage exceeds serving byte budget');
      const groups = frameGroups(surface);
      const channelCounts = [...new Set(groups.map(group => group.channelCount))];
      const blocks = (descriptor.files.sparse.bytes - 60) / 72;
      const blockBytes = 289 * Math.max(...channelCounts) * 5;
      const maxShards = Math.ceil(blocks * blockBytes / (SAMPLE_SHARD_TARGET_BYTES - blockBytes)) + 1;
      const retained = blocks * (72 + 8 * channelCounts.length) + 4 + tiles.byteLength + estimateJsonBytes(descriptor) + maxShards * 64 * channelCounts.length + 2048;
      if (!Number.isSafeInteger(retained) || retained > COVERAGE_CACHE_BYTES) throw new CoverageError('Sparse coverage exceeds serving byte budget');
      const releaseLoad = reserveAllocation(descriptor.files.sparse.bytes * 2 + retained);
      state.bytes = descriptor.files.sparse.bytes * 2 + retained;
      try {
        const file = descriptor.files.sparse;
        const sparse = await readVerifiedBlob(bucket, `${prefix}/sparse.bin`, file.sha256, file.bytes, ctx, signal, 'Coverage sparse', true);
        if (sparse.length !== file.bytes) throw new CoverageError('Coverage sparse hash mismatch');
        const coverage = decodeSparseCoverage(sparse, descriptor.gridHash);
        if (coverage.width !== descriptor.grid.width || coverage.height !== descriptor.grid.height || coverage.wrapLongitude !== descriptor.grid.wrapLongitude || !coverage.blockIds.length) throw new CoverageError('Sparse coverage grid mismatch');
        assertSparseCoverageHalo(coverage);
        const mask: SparseCoverageMask = { grid: descriptor.grid, bounds: descriptor.bounds, maxZoom: descriptor.maxZoom, coverage, tiles };
        const layouts = new Map(channelCounts.map(count => [count, prepareShardedSamplePackLayout(mask.grid, coverage.blockIds, count)]));
        const result: ResolvedSparseCoverage = { descriptor, mask, layouts, profileLayouts: new Map(), groups: [] };
        const actual = sparseRetainedBytes(result);
        if (actual > retained) throw new CoverageError('Sparse coverage exceeds serving byte budget');
        signal.throwIfAborted();
        cache.set(cacheKey, result, actual, Date.now() + 3_600_000);
        releaseLoad();
        state.bytes = 0;
        if (state.refs) { state.release = reserveAllocation(actual); state.bytes = actual; state.value = result; }
        return result;
      } finally { releaseLoad(); }
      } finally {
        state.loading = false;
        if (!state.release) state.bytes = 0;
        if (!state.refs) { state.release?.(); leases.delete(cacheKey); }
      }
    }, ctx, waiterSignal) as ResolvedSparseCoverage;
  }
  const { mask } = resolved;
  assertSurfaceCoverage(resolved.descriptor, surface, bounds);
  const groups = frameGroups(surface);
  const addLayout = <K>(map: Map<K, ShardedSamplePackLayout>, key: K, maximum: number, count: number, recordBytes?: number) => {
    if (map.has(key)) return;
    if (sparseRetainedBytes(resolved!) + maximum > COVERAGE_CACHE_BYTES) throw new CoverageError('Sparse coverage exceeds serving byte budget');
    let releaseExtra = reserveAllocation(maximum);
    try {
      const added = prepareShardedSamplePackLayout(mask.grid, mask.coverage.blockIds, count, undefined, recordBytes);
      const actual = added.indexBytes + added.shards.length * 64;
      if (actual > maximum) throw new CoverageError('Sparse coverage exceeds serving byte budget');
      releaseExtra();
      releaseExtra = reserveAllocation(actual);
      map.set(key, added);
      const previous = state.release;
      state.release = () => { previous?.(); releaseExtra(); };
      state.bytes += actual;
      cache.set(cacheKey, resolved!, sparseRetainedBytes(resolved!), Date.now() + 3_600_000);
    } catch (error) { releaseExtra(); throw error; }
  };
  if (!scalarBindings.get(resolved)?.has(surface)) {
    const layouts = resolved.layouts as Map<number, ShardedSamplePackLayout>;
    const channelCounts = [...new Set(groups.map(group => group.channelCount))];
    for (const count of channelCounts) {
      const blocks = mask.coverage.blockIds.length, blockBytes = 289 * count * 5;
      const maximum = blocks * 8 + (Math.ceil(blocks * blockBytes / (SAMPLE_SHARD_TARGET_BYTES - blockBytes)) + 1) * 64;
      addLayout(layouts, count, maximum, count);
    }
    bindLayout(resolved, surface, 'sample');
  }
  if (kind === 'profile' && !profileBindings.get(resolved)?.has(surface)) {
    if (surface.profiles) {
      const profiles = surface.profiles;
      const profileLayouts = resolved.profileLayouts as Map<string, ShardedSamplePackLayout>;
      for (const group of profiles.groups) {
        const maximum = mask.coverage.blockIds.length * 8 + group.shards.length * 64;
        addLayout(profileLayouts, `${group.frameCount}:${profiles.recordBytes}`, maximum, group.frameCount, profiles.recordBytes);
      }
    }
    bindLayout(resolved, surface, kind);
  }
  return { coverage: { ...resolved, groups }, release };
  } catch (error) { release(); throw error; }
}

function sparseRetainedBytes(value: ResolvedSparseCoverage): number {
  const { coverage, tiles } = value.mask;
  let bytes = coverage.blockIds.byteLength + coverage.offsets.byteLength + coverage.output.byteLength + coverage.halo.byteLength
    + tiles.byteLength + estimateJsonBytes(value.descriptor) + 2048;
  for (const layout of value.layouts.values()) bytes += layout.indexBytes + layout.shards.length * 64;
  for (const layout of value.profileLayouts.values()) bytes += layout.indexBytes + layout.shards.length * 64;
  return bytes;
}

function popcountByte(value: number): number {
  value -= (value >>> 1) & 0x55;
  value = (value & 0x33) + ((value >>> 2) & 0x33);
  return (value + (value >>> 4)) & 0x0f;
}

async function loadSparseDescriptor(bucket: R2Bucket, surface: ForecastSurfaceV5, bounds: readonly number[] | undefined, ctx: WaitContext | undefined, signal: AbortSignal): Promise<SparseCoverageDescriptor> {
  const { hash, maskKey } = surface.coverage, prefix = coveragePrefix(hash);
  if (maskKey !== `${prefix}/manifest.json`) throw new CoverageError('Invalid coverage descriptor key');
  const bytes = await readVerifiedBlob(bucket, maskKey, hash, MAX_COVERAGE_DESCRIPTOR_BYTES, ctx, signal, 'Coverage descriptor');
  let descriptor: SparseCoverageDescriptor;
  try { descriptor = sparseCoverageDescriptorSchema.parse(parseBoundedJson(bytes)); }
  catch { throw new CoverageError('Invalid sparse coverage descriptor'); }
  if (await sha256Hex(new TextEncoder().encode(canonicalGridJson(descriptor.grid))) !== descriptor.gridHash) throw new CoverageError('Sparse coverage grid hash mismatch');
  assertSurfaceCoverage(descriptor, surface, bounds);
  return descriptor;
}

function assertPagedBinding(root: PagedSparseRoot, surface: ForecastSurfaceV5, descriptor: SparseCoverageDescriptor): void {
  const blocks = (descriptor.files.sparse.bytes - 60) / PAGED_SPARSE_BLOCK_BYTES;
  if (root.coverageHash !== surface.coverage.hash || root.gridHash !== descriptor.gridHash || root.gridHash !== surface.gridHash
    || root.sparseSha256 !== descriptor.files.sparse.sha256 || root.blockCount !== blocks || root.blockCount !== surface.samples.blockCount
    || root.totalStoredCells !== surface.samples.storedCells
    || (surface.profiles && (surface.profiles.blockCount !== root.blockCount || surface.profiles.storedCells !== root.totalStoredCells))) {
    throw new CoverageError('Paged sparse identity mismatch');
  }
}

/** Full sparse directory when it is already warm, the paged sidecar is unpinned or absent, or the query spans more than four pages. */
export async function openPointCoverage(bucket: R2Bucket, surface: ForecastSurfaceV5, points: readonly { lat: number; lon: number }[], ctx: WaitContext | undefined, bounds: readonly number[] | undefined, waiterSignal: AbortSignal | undefined, kind: 'sample' | 'profile' = 'sample', pagedReference?: PagedReference): Promise<{ coverage: ResolvedSparseCoverage; release: () => void }> {
  waiterSignal?.throwIfAborted();
  if (pagedReference && !sparseCoverageResident(bucket, surface.coverage.hash)) {
    try {
      const reads = perBucket(pagedFlights, bucket, () => new MaterializedReads<ResolvedSparseCoverage | null>(2));
      const key = `${pagedReference.sha256}:${surface.samples.shards[0]!.key}:${kind}:${points.map(point => `${point.lat},${point.lon}`).join(';')}`;
      const paged = await reads.run(key, signal => loadPagedPointCoverage(bucket, surface, points, ctx, bounds, signal, kind, pagedReference), ctx, waiterSignal);
      if (paged) {
        assertSurfaceCoverage(paged.descriptor, surface, bounds);
        return { coverage: paged, release: reserveAllocation(sparseRetainedBytes(paged)) };
      }
    } catch (error) {
      if (waiterSignal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      if (error instanceof ResourceLimitError && !(error instanceof ObjectSizeError)) throw error;
    }
  }
  return resolveSparseCoverage(bucket, surface, ctx, bounds, waiterSignal, kind);
}

async function loadPagedPointCoverage(bucket: R2Bucket, surface: ForecastSurfaceV5, points: readonly { lat: number; lon: number }[], ctx: WaitContext | undefined, bounds: readonly number[] | undefined, signal: AbortSignal, kind: 'sample' | 'profile', reference: PagedReference): Promise<ResolvedSparseCoverage | null> {
  const rootKey = `${coveragePrefix(surface.coverage.hash)}/paged-v1/root.json`;
  const release = reserveAllocation(reference.bytes * 6 + PAGED_POINT_PAGES * PAGED_SPARSE_PAGE_BLOCKS * 256);
  try {
    const descriptor = await loadSparseDescriptor(bucket, surface, bounds, ctx, signal);
    const rootBytes = await readVerifiedBlob(bucket, rootKey, reference.sha256, reference.bytes, ctx, signal, 'Paged sparse root');
    if (rootBytes.length !== reference.bytes || rootBytes.length > PAGED_SPARSE_ROOT_LIMIT) throw new CoverageError('Paged sparse root size mismatch');
    const root = parsePagedSparseRoot(rootBytes);
    assertPagedBinding(root, surface, descriptor);
    const columns = Math.ceil(descriptor.grid.width / SAMPLE_BLOCK_SIZE);
    const pages = new Set<number>();
    for (const point of points) {
      const plan = planSample(descriptor.grid, point.lat, point.lon);
      if (!plan) continue;
      for (const cell of plan.contributors) {
        const index = pagedSparsePageIndex(root, Math.floor(cell.row / SAMPLE_BLOCK_SIZE) * columns + Math.floor(cell.column / SAMPLE_BLOCK_SIZE));
        if (index >= 0) pages.add(index);
      }
    }
    if (pages.size > PAGED_POINT_PAGES) return null;
    const records: Array<{ id: number; prefix: number; output: Uint8Array; halo: Uint8Array }> = [];
    for (const index of [...pages].sort((left, right) => left - right)) {
      const page = root.pages[index]!;
      const bytes = await readVerifiedBlob(bucket, `${coveragePrefix(surface.coverage.hash)}/paged-v1/p${index}.bin`, page.sha256, page.bytes, ctx, signal, 'Paged sparse page');
      if (bytes.length !== page.bytes) throw new CoverageError('Paged sparse page hash mismatch');
      decodePagedSparsePage(bytes, page.blockCount);
      const first = lookupPagedSparseBlock(bytes, page.firstSlot), last = lookupPagedSparseBlock(bytes, page.lastSlot);
      if (!first || first.ordinal !== 0 || !last || last.ordinal !== page.blockCount - 1) throw new CoverageError('Paged sparse page mismatch');
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < page.blockCount; i++) {
        const origin = i * PAGED_SPARSE_BLOCK_BYTES;
        records.push({
          id: view.getUint32(origin, true), prefix: view.getUint32(origin + 4, true),
          output: bytes.slice(origin + 8, origin + 40), halo: bytes.slice(origin + 40, origin + 72)
        });
      }
    }
    const blockIds = Uint32Array.from(records, record => record.id);
    const output = new Uint8Array(records.length * 32), halo = new Uint8Array(records.length * 32), offsets = new Uint32Array(records.length + 1);
    let active = 0;
    for (const [block, record] of records.entries()) {
      offsets[block] = active;
      output.set(record.output, block * 32);
      halo.set(record.halo, block * 32);
      for (let i = 0; i < 32; i++) active += popcountByte(output[block * 32 + i]! | halo[block * 32 + i]!);
    }
    offsets[records.length] = active;
    const coverage = createSparseCoverage({
      width: descriptor.grid.width, height: descriptor.grid.height, wrapLongitude: descriptor.grid.wrapLongitude,
      gridHash: descriptor.gridHash, blockIds, offsets, output, halo
    });
    const bySlot = new Map(records.map(record => [record.id, record.prefix]));
    const { blockCount, totalStoredCells } = root;
    const strideOf = (channelCount: number, recordBytes: number) => {
      const stride = channelCount * recordBytes, byteLength = totalStoredCells * stride;
      if (!Number.isSafeInteger(byteLength)) throw new CoverageError('Paged sparse layout exceeds byte budget');
      const layout: ShardedSamplePackLayout = {
        grid: descriptor.grid, channelCount, recordBytes, blockCount, storedCells: totalStoredCells, byteLength, indexBytes: bySlot.size * 64,
        shards: [{ firstBlock: 0, blockCount, byteLength }],
        block() { throw new RangeError('Paged coverage has no full block index'); },
        blockFor(index) {
          const slot = Math.floor(Math.floor(index / descriptor.grid.width) / SAMPLE_BLOCK_SIZE) * columns + Math.floor((index % descriptor.grid.width) / SAMPLE_BLOCK_SIZE);
          const prefix = bySlot.get(slot);
          if (prefix === undefined) return null;
          const extent = pagedBlockExtent(descriptor.grid, slot);
          return { slot, ...extent, shard: 0, byteOffset: prefix * stride, byteLength: extent.width * extent.height * stride };
        }
      };
      return layout;
    };
    const groups = frameGroups(surface);
    const layouts = new Map([...new Set(groups.map(group => group.channelCount))].map(count => [count, strideOf(count, CELL_BYTES)]));
    const profileLayouts = new Map<string, ShardedSamplePackLayout>();
    if (kind === 'profile' && surface.profiles) {
      for (const group of surface.profiles.groups) {
        const key = `${group.frameCount}:${surface.profiles.recordBytes}`;
        if (!profileLayouts.has(key)) profileLayouts.set(key, strideOf(group.frameCount, surface.profiles.recordBytes));
      }
    }
    return {
      descriptor, groups, layouts, profileLayouts,
      mask: { grid: descriptor.grid, bounds: descriptor.bounds, maxZoom: descriptor.maxZoom, coverage, tiles: new Uint8Array(0) }
    };
  } finally { release(); }
}
