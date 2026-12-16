import { createHash } from 'node:crypto';
import { link, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareShardedSamplePackLayout } from '@av/forecast';
import type { RegularLatLonGrid } from '@av/contracts';
import { temporaryRoots } from '../../../tests/batch-fixtures.js';
import { laneBarrier } from '../../../tests/lane-barrier.js';
import { TerrainTestStorage } from '../../../tests/terrain-fixtures.js';
import { sampleShardKey } from './sample-pack-v5.js';
import { servingGroupResources, writeServingGroups, writeServingSurfaces, type HourSamplePart } from './serving-groups.js';
import { BUILD_BUDGETS, MAX_V5_SHARD_BYTES } from './capacity.js';

const disk = vi.hoisted(() => ({ available: undefined as number | undefined, beforeCheck: undefined as (() => Promise<void>) | undefined, shardBytes: undefined as number | undefined }));
vi.mock('./capacity.js', async importOriginal => {
  const capacity = await importOriginal<typeof import('./capacity.js')>();
  return { ...capacity, get MAX_V5_SHARD_BYTES() { return disk.shardBytes ?? capacity.MAX_V5_SHARD_BYTES; } };
});
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, link: vi.fn(fs.link), statfs: async (path: string) => {
    const actual = await fs.statfs(path);
    await disk.beforeCheck?.();
    return disk.available === undefined ? actual : { ...actual, bavail: disk.available, bsize: 1 };
  } };
});

const grid: RegularLatLonGrid = { kind: 'regular-latlon', width: 33, height: 17, lon0: 0, lat0: 16, dx: 1, dy: -1, wrapLongitude: true, earthRadiusM: 6371229 };
const blocks = Uint32Array.of(0, 1, 2, 3, 4, 5), layers = 2;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const tempRoot = temporaryRoots();
afterEach(() => { disk.available = undefined; disk.beforeCheck = undefined; disk.shardBytes = undefined; vi.mocked(link).mockClear(); });
class Store extends TerrainTestStorage {
  metadata = new Map<string, Record<string, string>>();
  buffers: ArrayBufferLike[] = [];
  override async head(key: string) { const item = await super.head(key); return item ? { ...item, metadata: this.metadata.get(key) } : null; }
  override async put(key: string, bytes: Uint8Array, condition: { ifMatch?: string; ifNoneMatch?: '*' }, _type?: string, _md5?: string, metadata?: Record<string, string>) {
    this.buffers.push(bytes.buffer);
    await super.put(key, bytes, condition);
    if (metadata) this.metadata.set(key, metadata);
  }
}
function packed(firstFrame: number, frameCount: number) {
  const layout = prepareShardedSamplePackLayout(grid, blocks, frameCount * layers, MAX_V5_SHARD_BYTES);
  const bytes = layout.shards.map(shard => Buffer.alloc(shard.byteLength));
  for (let b = 0; b < layout.blockCount; b++) {
    const block = layout.block(b), out = bytes[block.shard]!;
    for (let y = 0; y < block.height; y++) for (let x = 0; x < block.width; x++) for (let f = 0; f < frameCount; f++) for (let layer = 0; layer < layers; layer++) {
      const index = (block.row + y) * grid.width + (block.column + x) % grid.width;
      const status = (index + firstFrame + f + layer) % 4, offset = block.byteOffset + ((y * block.width + x) * frameCount * layers + f * layers + layer) * 5;
      out.writeFloatLE(status >= 2 ? NaN : status === 1 ? 0 : index * 1000 + (firstFrame + f) * 10 + layer, offset);
      out[offset + 4] = status | ((index % 2) * 4);
    }
  }
  return { layout, bytes };
}
async function fixture(partFrames = 10, surfaceId = 'fine', shared?: { root: string; store: Store }) {
  const root = shared?.root ?? await tempRoot('serving'), store = shared?.store ?? new Store(), parts: HourSamplePart[] = [];
  for (let firstFrame = 0; firstFrame < 40; firstFrame += partFrames) {
    const { layout, bytes } = packed(firstFrame, partFrames), group = firstFrame / partFrames;
    const shards = layout.shards.map((shard, index) => {
      const key = sampleShardKey('gfs', 'build', surfaceId, index, group, 'samples', 'hour'), data = bytes[index]!;
      store.objects.set(key, data);
      return { key, bytes: data.length, sha256: digest(data), firstBlock: shard.firstBlock, blockCount: shard.blockCount, storedCells: shard.byteLength / (partFrames * layers * 5) };
    });
    parts.push({ firstFrame, frameCount: partFrames, shards });
  }
  return { root, store, parts, model: 'gfs', buildId: 'build', surfaceId, grid, blockIds: blocks, layers };
}

async function localInputs(input: Awaited<ReturnType<typeof fixture>>, parts = input.parts): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const part of parts) for (const shard of part.shards) {
    const path = join(input.root, shard.key);
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, input.store.objects.get(shard.key)!);
    keys.add(shard.key);
  }
  return keys;
}

const staged = async (root: string) => (await readdir(root)).filter(name => name.startsWith('.serving-'));
const expectedDigests = new Map<string, string>();
/** Digest of the bytes a serving shard must hold, computed once per shard layout. */
function expected(shard: { firstFrame: number; frameCount: number; blockShard: number }): string {
  const key = `${shard.firstFrame}/${shard.frameCount}/${shard.blockShard}/${disk.shardBytes ?? 0}`;
  let value = expectedDigests.get(key);
  if (!value) expectedDigests.set(key, value = digest(packed(shard.firstFrame, shard.frameCount).bytes[shard.blockShard]!));
  return value;
}
const stored = (input: Awaited<ReturnType<typeof fixture>>, key: string) => digest(input.store.objects.get(key)!);
/**
 * Wraps `store[method]` so each call waits `ms` and returns the peak number in flight; `active()` reads the current
 * count. With `fill`, the first calls wait at a `laneBarrier` until `fill` are in flight; a cap above `fill` still shows
 * as a higher peak. Range GETs (upload tail checks, remote hashing) pass through: only whole-object reads are staging.
 */
function lanes(store: Store, method: 'get' | 'put', ms = 2, fill = 0) {
  const original = (store[method] as (...args: unknown[]) => Promise<unknown>).bind(store), filled = laneBarrier(fill);
  let active = 0, peak = 0;
  vi.spyOn(store, method).mockImplementation((async (...args: unknown[]) => {
    if (method === 'get' && args[1] !== undefined) return original(...args);
    active++; peak = Math.max(peak, active);
    try { await filled(); await new Promise(resolve => setTimeout(resolve, ms)); return await original(...args); } finally { active--; }
  }) as never);
  return { peak: () => peak, active: () => active };
}

it('admits existing local inputs with free space for outputs alone and preserves the originals', async () => {
  const input = await fixture(), keys = await localInputs(input), resources = servingGroupResources(input, keys);
  expect(resources.diskBytes).toBe(resources.outputBytes);
  expect(resources.diskBytes).toBeLessThan(servingGroupResources(input).diskBytes);
  disk.available = resources.outputBytes;
  const result = await writeServingGroups(input);
  expect(vi.mocked(link).mock.calls.filter(([, destination]) => String(destination).includes('/.serving-'))).toHaveLength(keys.size);
  for (const key of keys) {
    expect(input.store.gets.filter(read => read === key)).toEqual([]);
    expect(digest(await readFile(join(input.root, key)))).toBe(stored(input, key));
  }
  for (const shard of result.shards) expect(digest(await readFile(join(input.root, shard.key)))).toBe(expected(shard));
});

it.each([false, true])('admits remote input staging only when the peak additional bytes fit: %s', async enough => {
  const input = await fixture(), resources = servingGroupResources(input);
  disk.available = resources.diskBytes - (enough ? 0 : 1);
  if (enough) await expect(writeServingGroups(input)).resolves.toHaveProperty('shards');
  else {
    await expect(writeServingGroups(input)).rejects.toThrow('Insufficient serving compaction disk');
    expect(input.store.gets).toEqual([]);
    expect(await staged(input.root)).toEqual([]);
  }
});

it('charges only missing inputs when local and remote source parts share a group', async () => {
  const input = await fixture(), keys = await localInputs(input, input.parts.slice(2));
  const resources = servingGroupResources(input, keys);
  expect(resources.diskBytes).toBeLessThan(servingGroupResources(input).diskBytes);
  disk.available = resources.diskBytes;
  await writeServingGroups(input);
  for (const part of input.parts) for (const shard of part.shards) expect(input.store.gets.filter(key => key === shard.key)).toHaveLength(keys.has(shard.key) ? 0 : 1);
});

it('fails if a local input disappears after admission instead of downloading unreserved bytes', async () => {
  const input = await fixture(), keys = await localInputs(input), key = [...keys][0]!;
  disk.available = servingGroupResources(input, keys).diskBytes;
  disk.beforeCheck = () => rm(join(input.root, key));
  await expect(writeServingGroups(input)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(input.store.gets).toEqual([]);
  expect(await staged(input.root)).toEqual([]);
});

it('checks each source receipt when frame counts share a layout', async () => {
  const input = await fixture(), part = input.parts[1]!, shard = part.shards[0]!;
  input.parts[1] = { ...part, shards: [{ ...shard, storedCells: shard.storedCells + 1 }, ...part.shards.slice(1)] };
  await expect(writeServingGroups(input)).rejects.toThrow('Forecast shard surface layout mismatch');
  expect(input.store.gets).toEqual([]);
});

it('lets the merger reject corrupted linked inputs before publishing serving objects', async () => {
  const input = await fixture(); await localInputs(input);
  const key = input.parts[0]!.shards[0]!.key, path = join(input.root, key), bytes = await readFile(path);
  bytes[bytes.length - 1] ^= 1; await writeFile(path, bytes);
  await expect(writeServingGroups(input)).rejects.toThrow('Sample shard hash mismatch');
  expect(vi.mocked(link).mock.calls.some(([, destination]) => String(destination).includes('/.serving-'))).toBe(true);
  expect(input.store.buffers).toEqual([]);
  expect(await staged(input.root)).toEqual([]);
});
it('streams40 frames across a source-part boundary with exact values/flags and one GET per input', async () => {
  const input = await fixture(), get = input.store.get.bind(input.store);
  let active = 0, peak = 0, opened!: () => void;
  // Holds the first reads until three are in flight, so the peak never depends on timer order; a short cap fails a lower lane count.
  const together = new Promise<void>(resolve => { opened = resolve; });
  vi.spyOn(input.store, 'get').mockImplementation(async (...args) => {
    active++; peak = Math.max(peak, active);
    if (active === 3) opened();
    try { await Promise.race([together, new Promise(resolve => setTimeout(resolve, 1000))]); return await get(...args); } finally { active--; }
  });
  const result = await writeServingGroups(input);
  // The first group stages its three source parts together.
  expect(peak).toBe(3);
  expect(result.shards.map(shard => [shard.firstFrame, shard.frameCount])).toEqual([[0, 24], [24, 16]]);
  for (const shard of result.shards) {
    expect(digest(await readFile(join(input.root, shard.key)))).toBe(expected(shard));
    expect(stored(input, shard.key)).toBe(expected(shard));
    expect(shard.sha256).toBe(expected(shard));
  }
  for (const part of input.parts) for (const shard of part.shards) expect(input.store.gets.filter(key => key === shard.key)).toHaveLength(1);
  expect(new Set(input.store.buffers).size).toBe(1);
  expect(await staged(input.root)).toEqual([]);
  const resources = servingGroupResources(input);
  expect(resources.sourceBytes).toBe(resources.outputBytes);
  expect([resources.stageLanes, resources.uploadLanes]).toEqual([3, 1]);
  expect(resources.workingBytes - 4 * MAX_V5_SHARD_BYTES * 4).toBeLessThan(20 * 1024 ** 2);
});
it('cleans staged files after a later failure and retries immutable completed outputs', async () => {
  const input = await fixture(), key = input.parts[3]!.shards[0]!.key, original = input.store.objects.get(key)!;
  input.store.objects.set(key, new Uint8Array(original.length));
  await expect(writeServingGroups(input)).rejects.toThrow('hash mismatch');
  expect(input.store.objects.has(sampleShardKey('gfs', 'build', 'fine', 0, 0))).toBe(true);
  expect(await staged(input.root)).toEqual([]);
  input.store.objects.set(key, original);
  const before = input.store.buffers.length;
  await expect(writeServingGroups(input)).resolves.toMatchObject({ shards: expect.arrayContaining([expect.objectContaining({ firstFrame: 24, frameCount: 16 })]) });
  expect(input.store.buffers.length - before).toBe(1);
});
it('uploads with one reusable buffer per lane, preserves order and exact bytes, and reserves every lane', async () => {
  disk.shardBytes = 75 * 1024;
  const input = await fixture(), put = input.store.put.bind(input.store), filled = laneBarrier(3);
  let active = 0, peak = 0;
  vi.spyOn(input.store, 'put').mockImplementation(async (...args) => {
    active++; peak = Math.max(peak, active);
    try {
      const before = digest(args[1]);
      await filled();
      await new Promise(resolve => setTimeout(resolve, 2));
      expect(digest(args[1])).toBe(before);
      await put(...args);
    } finally { active--; }
  });
  const remote = servingGroupResources(input), local = servingGroupResources(input, new Set(), false);
  // The largest group has three output shards, so three lanes are admitted.
  expect(remote.uploadLanes).toBe(3);
  expect(remote.workingBytes - local.workingBytes).toBe(4 * MAX_V5_SHARD_BYTES * (remote.stageLanes + remote.uploadLanes - 1));
  const result = await writeServingGroups(input);
  expect(peak).toBe(3); expect(active).toBe(0);
  expect(new Set(input.store.buffers).size).toBe(3);
  expect(result.objects.map(object => object.key)).toEqual(result.shards.map(shard => shard.key));
  for (const shard of result.shards) {
    expect(stored(input, shard.key)).toBe(expected(shard));
    expect(shard.sha256).toBe(expected(shard));
  }
  expect(result.phasesMs).toEqual({ stageMs: expect.any(Number), mergeMs: expect.any(Number), uploadMs: expect.any(Number) });
  expect(result.phasesMs.uploadMs).toBeGreaterThan(0);
});
it.each(['failure', 'abort'] as const)('drains every admitted upload before cleanup on %s and retries immutable outputs', async mode => {
  disk.shardBytes = 75 * 1024;
  const input = await fixture(), controller = new AbortController(), put = input.store.put.bind(input.store);
  const keys: string[] = [], lanes = servingGroupResources(input).uploadLanes;
  let release!: () => void, started!: () => void, active = 0, settled = false;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const admitted = new Promise<void>(resolve => { started = resolve; });
  const spy = vi.spyOn(input.store, 'put').mockImplementation(async (...args) => {
    keys.push(args[0]); active++;
    try {
      if (keys.length > 1) {
        if (keys.length === lanes) started();
        await blocked;
      } else {
        await admitted;
        if (mode === 'failure') throw new Error('upload failed');
        controller.abort(new Error('upload aborted'));
      }
      await put(...args);
    } finally { active--; }
  });
  const work = writeServingGroups({ ...input, signal: controller.signal }).finally(() => { settled = true; });
  const rejected = expect(work).rejects.toThrow(mode === 'failure' ? 'upload failed' : 'upload aborted');
  await admitted;
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(lanes).toBe(3);
  expect(settled).toBe(false); expect(active).toBe(lanes - 1); expect(keys).toHaveLength(lanes);
  expect((await staged(input.root)).length > 0).toBe(true);
  release(); await rejected;
  expect(active).toBe(0);
  expect((await staged(input.root)).length > 0).toBe(false);
  spy.mockRestore();
  const result = await writeServingGroups(input);
  expect(result.objects.map(object => object.key)).toEqual(result.shards.map(shard => shard.key));
  for (const shard of result.shards) expect(stored(input, shard.key)).toBe(expected(shard));
});
it('settles cancellation and removes staged files without publishing an incomplete group', async () => {
  const input = await fixture(), controller = new AbortController(), get = input.store.get.bind(input.store);
  vi.spyOn(input.store, 'get').mockImplementation(async (...args) => { const result = await get(...args); controller.abort(new Error('stop compaction')); return result; });
  await expect(writeServingGroups({ ...input, signal: controller.signal })).rejects.toThrow('stop compaction');
  expect(input.store.buffers).toEqual([]);
  expect(await staged(input.root)).toEqual([]);
});

it('falls back to fewer lanes when the live working set is short', async () => {
  const input = await fixture(), lane = 4 * MAX_V5_SHARD_BYTES;
  vi.spyOn(process, 'memoryUsage').mockReturnValue({ ...process.memoryUsage(), rss: BUILD_BUDGETS.workingSetBytes - 3.5 * lane });
  const gets = lanes(input.store, 'get', 2, 2);
  try {
    // Three stage lanes plus one upload lane need four reservations; two plus one fit.
    await writeServingGroups(input);
    expect(gets.peak()).toBe(2);
  } finally { vi.mocked(process.memoryUsage).mockRestore(); }
});
it('rejects memory admission before deleting outputs or starting any transfer', async () => {
  const input = await fixture(), output = join(input.root, sampleShardKey('gfs', 'build', 'fine', 0, 0));
  await mkdir(dirname(output), { recursive: true }); await writeFile(output, 'previous attempt');
  vi.spyOn(process, 'memoryUsage').mockReturnValue({ ...process.memoryUsage(), rss: BUILD_BUDGETS.workingSetBytes - 4 * MAX_V5_SHARD_BYTES });
  try {
    await expect(writeServingGroups(input)).rejects.toThrow('Serving compaction exceeds memory budget');
  } finally { vi.mocked(process.memoryUsage).mockRestore(); }
  expect(input.store.gets).toEqual([]);
  expect(input.store.buffers).toEqual([]);
  expect(await readFile(output, 'utf8')).toBe('previous attempt');
  expect(await staged(input.root)).toEqual([]);
});
it('counts outputs of a previous attempt as reclaimable disk', async () => {
  const input = await fixture(), needed = servingGroupResources(input).diskBytes;
  const output = join(input.root, sampleShardKey('gfs', 'build', 'fine', 0, 0));
  await mkdir(dirname(output), { recursive: true }); await writeFile(output, Buffer.alloc(1000));
  disk.available = needed - 1000;
  await expect(writeServingGroups(input)).resolves.toHaveProperty('shards');
});
it('does not credit a hard-linked previous output as reclaimable disk', async () => {
  const input = await fixture(), needed = servingGroupResources(input).diskBytes;
  const output = join(input.root, sampleShardKey('gfs', 'build', 'fine', 0, 0));
  await mkdir(dirname(output), { recursive: true }); await writeFile(output, Buffer.alloc(1000));
  await link(output, join(input.root, 'other-link'));
  disk.available = needed - 1000;
  await expect(writeServingGroups(input)).rejects.toThrow('Insufficient serving compaction disk');
  expect(input.store.gets).toEqual([]);
  expect((await readFile(output)).length).toBe(1000);
});
it('caps staging at four lanes when a group has more source shards', async () => {
  // Five-frame source parts put five of them in the first 24-frame group.
  const input = await fixture(5), resources = servingGroupResources(input);
  expect(resources.stageLanes).toBe(4);
  const gets = lanes(input.store, 'get', 2, 4), puts = lanes(input.store, 'put', 2, resources.uploadLanes);
  const result = await writeServingGroups(input);
  expect(gets.peak()).toBe(4);
  expect(puts.peak()).toBe(resources.uploadLanes);
  for (const part of input.parts) for (const shard of part.shards) expect(input.store.gets.filter(key => key === shard.key)).toHaveLength(1);
  for (const shard of result.shards) expect(stored(input, shard.key)).toBe(expected(shard));
});
it('merges the next group while the previous group is still uploading', async () => {
  const input = await fixture(), put = input.store.put.bind(input.store);
  let release!: () => void, uploading = 0;
  const held = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(input.store, 'put').mockImplementation(async (...args: Parameters<typeof put>) => {
    uploading++;
    try { await held; return await put(...args); } finally { uploading--; }
  });
  const work = writeServingGroups(input);
  const next = join(input.root, sampleShardKey('gfs', 'build', 'fine', 0, 1));
  await vi.waitFor(async () => { expect(uploading).toBeGreaterThan(0); await readFile(next); });
  release();
  const result = await work;
  expect(result.shards.map(shard => [shard.firstFrame, shard.frameCount])).toEqual([[0, 24], [24, 16]]);
  for (const shard of result.shards) expect(stored(input, shard.key)).toBe(expected(shard));
});

it('reserves no download lane when every input is local', async () => {
  const input = await fixture(), keys = await localInputs(input), resources = servingGroupResources(input, keys);
  expect([resources.stageLanes, resources.uploadLanes]).toEqual([1, 1]);
  expect(resources.workingBytes - servingGroupResources(input, keys, false).workingBytes).toBe(0);
  await expect(writeServingGroups(input)).resolves.toHaveProperty('shards');
  expect(input.store.gets.filter(key => keys.has(key))).toEqual([]);
});

describe('writeServingSurfaces', () => {
  async function surfaces() {
    const native = await fixture(10, 'native');
    return [native, await fixture(10, 'fine', native)] as const;
  }
  /** Records which surface each whole-object GET and PUT belongs to, in call order. */
  function trace(store: Store) {
    const calls: string[] = [];
    for (const method of ['get', 'put'] as const) {
      const original = (store[method] as (...args: unknown[]) => Promise<unknown>).bind(store);
      vi.spyOn(store, method).mockImplementation((async (...args: unknown[]) => {
        if (method === 'get' && args[1] !== undefined) return original(...args);
        calls.push(String(args[0]).includes('/native/') ? 'native' : 'fine');
        await new Promise(resolve => setTimeout(resolve, 5));
        return original(...args);
      }) as never);
    }
    return calls;
  }
  const overlapped = (calls: readonly string[]) => calls.lastIndexOf('native') > calls.indexOf('fine');
  async function expectWritten(inputs: readonly Awaited<ReturnType<typeof fixture>>[], results: Awaited<ReturnType<typeof writeServingSurfaces>>) {
    expect(results.map(result => result.shards[0]!.key.includes('/native/'))).toEqual([true, false]);
    for (const [index, result] of results.entries()) {
      expect(result.objects.map(object => object.key)).toEqual(result.shards.map(shard => shard.key));
      for (const shard of result.shards) {
        expect(shard.sha256).toBe(expected(shard));
        expect(stored(inputs[index]!, shard.key)).toBe(expected(shard));
        expect(digest(await readFile(join(inputs[index]!.root, shard.key)))).toBe(expected(shard));
      }
    }
    expect(await staged(inputs[0]!.root)).toEqual([]);
  }

  it('runs native and fine together with the digests one surface alone writes', async () => {
    const inputs = await surfaces(), calls = trace(inputs[0].store);
    const results = await writeServingSurfaces(inputs);
    expect(overlapped(calls)).toBe(true);
    await expectWritten(inputs, results);
  });
  it('runs in sequence when only one surface fits the free disk', async () => {
    const inputs = await surfaces(), calls = trace(inputs[0].store);
    disk.available = servingGroupResources(inputs[0]).diskBytes + servingGroupResources(inputs[1]).diskBytes - 1;
    await expectWritten(inputs, await writeServingSurfaces(inputs));
    expect(overlapped(calls)).toBe(false);
  });
  it.each([[5.5, false], [6.5, true]])('admits both surfaces in %s spare lanes only at a shared cap of at least half the solo cap: %s', async (spare, together) => {
    const inputs = await surfaces(), lane = 4 * MAX_V5_SHARD_BYTES, calls = trace(inputs[0].store);
    // Alone a surface takes cap 4 (three stage lanes, one upload). Cap 2 for both needs six lanes; cap 1 fits but halves the cap.
    vi.spyOn(process, 'memoryUsage').mockReturnValue({ ...process.memoryUsage(), rss: BUILD_BUDGETS.workingSetBytes - spare * lane });
    try { await expectWritten(inputs, await writeServingSurfaces(inputs)); }
    finally { vi.mocked(process.memoryUsage).mockRestore(); }
    expect(overlapped(calls)).toBe(together);
  });
  it('runs in sequence when a shared cap would cut the lanes a remote surface gets alone', async () => {
    const inputs = await surfaces(), lane = 4 * MAX_V5_SHARD_BYTES;
    await localInputs(inputs[0]);
    const calls = trace(inputs[0].store);
    // Alone, local native takes cap 4 (one upload lane) and remote fine cap 2 (three lanes); cap 1 for both would fit.
    vi.spyOn(process, 'memoryUsage').mockReturnValue({ ...process.memoryUsage(), rss: BUILD_BUDGETS.workingSetBytes - 3.5 * lane });
    try { await expectWritten(inputs, await writeServingSurfaces(inputs)); }
    finally { vi.mocked(process.memoryUsage).mockRestore(); }
    expect(overlapped(calls)).toBe(false);
  });
  it('throws the first failure after both surfaces drain and clean their staging', async () => {
    const inputs = await surfaces(), key = inputs[1].parts[3]!.shards[0]!.key;
    inputs[0].store.objects.set(key, new Uint8Array(inputs[0].store.objects.get(key)!.length));
    await expect(writeServingSurfaces(inputs)).rejects.toThrow('hash mismatch');
    expect(await staged(inputs[0].root)).toEqual([]);
  });
});
