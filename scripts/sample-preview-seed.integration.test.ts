import { createHash } from 'node:crypto';
import { readFile, readdir, rm, truncate, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getProduct } from '@av/contracts/models';
import { parseProvenance } from '@av/contracts';
import { STATUS_MASK, STATUS_VALID } from '@av/contracts/layers';
import { FINE_CELL, FINE_CELL_OUTPUT, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, WIND_FINE_CELL_BYTES, WIND_FRAME_VERSION, WIND_INDEX_ENTRIES, assertWindFrameLayout, decodeLift, liftOverviewStrides, parseWindFrame } from '@av/contracts/wind-data';
import { validateChunk, validateLiftChunk } from '../packages/client/src/client-wind-sampling.ts';
import { OFFLINE_PRODUCT } from '@av/contracts/fixture-product';
import { offlinePreviewFixture } from './fixtures/offline-preview.js';
import { seedLocalBuild, type LocalPreviewStore } from './sample-preview.js';
import { localWindData } from '../apps/batch/src/wind-data.js';

type Fixture = Awaited<ReturnType<typeof offlinePreviewFixture>>;
type Local = Awaited<ReturnType<Fixture['copy']>>;
let base: Fixture;
const copies: Local[] = [];
beforeAll(async () => { base = await offlinePreviewFixture(); });
afterAll(async () => { await base?.dispose(); });
afterEach(async () => { await Promise.all(copies.splice(0).map(copy => copy.dispose())); });
async function fixture() {
  const copy = await base.copy();
  copies.push(copy);
  return copy;
}

function memoryStore() {
  const objects = new Map<string, { bytes: Uint8Array; customMetadata: Record<string, string> }>();
  const writes: string[] = [], dispose = vi.fn(async () => {});
  const store: LocalPreviewStore = {
    async head(key) { const item = objects.get(key); return item ? { size: item.bytes.byteLength, customMetadata: item.customMetadata } : null; },
    async put(key, bytes, options) { writes.push(key); objects.set(key, { bytes: new Uint8Array(bytes), customMetadata: options.customMetadata }); },
    dispose
  };
  return { store, objects, writes, dispose, open: vi.fn(async () => store) };
}

describe('offline fixture and local seeding', () => {
  it('builds current timestamps, deterministic fields and a clearly labeled unregistered recipe', async () => {
    const local = await fixture(), { manifest, native } = local;
    expect(manifest.descriptors.attribution).toBe(OFFLINE_PRODUCT.attribution);
    expect(manifest.layers).toEqual(OFFLINE_PRODUCT.layers);
    expect([native.grid.width * native.grid.height, manifest.frames.length, native.profiles?.groups.length]).toEqual([40, 2, 1]);
    const diagnostics = JSON.parse(await readFile(join(dirname(local.manifestPath), 'diagnostics.json'), 'utf8'));
    expect(diagnostics.acquisition).toEqual({ fixture: true, networkRequests: 0 });
    expect(diagnostics.frames.f001['precip-rate'].valid).toBe(40);
    expect(Date.parse(manifest.expiresAt)).toBeGreaterThan(Date.now());
    expect(Math.abs(Date.parse(manifest.cycle) - Date.now())).toBeLessThan(86_400_000);
    expect(getProduct(manifest.model)!.id).not.toBe(OFFLINE_PRODUCT.id);
  });

  it('writes valid fine cells and reduces them into a lift pyramid', async () => {
    const { root, manifest, native, fine } = await fixture(), id = manifest.frames[0]!.id;
    const base = join(root, `builds/${manifest.model}/${manifest.buildId}/map-data`);
    expect(manifest.mapData).toBeDefined();
    const descriptor = parseWindFrame(await readFile(join(base, `${id}.json`)));
    expect(descriptor.version).toBe(WIND_FRAME_VERSION);
    assertWindFrameLayout(descriptor, { native: native.grid, fine: fine.grid });
    expect(descriptor.lift.map(level => level.stride)).toEqual(liftOverviewStrides(fine.grid));
    expect(descriptor.fine[0]!.count).toBeLessThanOrEqual(WIND_INDEX_ENTRIES);
    const size = descriptor.fineTileSize, chunk = size ** 2 * WIND_FINE_CELL_BYTES;
    const fineBytes = await readFile(join(base, id, 'fine-0.bin'));
    expect(fineBytes.length).toBe(descriptor.fine[0]!.count * chunk);
    for (let at = 0; at < fineBytes.length; at += chunk) validateChunk('fine', fineBytes.subarray(at, at + chunk), size, 0, false, true);
    const fineView = new DataView(fineBytes.buffer, fineBytes.byteOffset, fineBytes.byteLength);
    const liftChunk = LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES;
    let checked = 0;
    for (const level of descriptor.lift) {
      for (const [page, shard] of level.shards.entries()) {
        const bytes = await readFile(join(base, id, `lift-${level.stride}-${page}.bin`));
        expect(bytes.length).toBe(shard.count * liftChunk);
        for (let tile = 0; tile < shard.count; tile++) {
          const view = validateLiftChunk(bytes.subarray(tile * liftChunk, (tile + 1) * liftChunk), true);
          if (level.stride === 2 && !page && !tile) checked = checkLiftMeans(fineView, size, view);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('seeds each dependency before the immutable manifest and latest pointer in one session', async () => {
    const local = await fixture(), memory = memoryStore();
    const result = await seedLocalBuild(local, memory.open);
    expect(memory.open).toHaveBeenCalledOnce();
    expect(memory.dispose).toHaveBeenCalledOnce();
    const { manifest, native, fine, root } = local;
    const index = parseProvenance(JSON.parse(await readFile(join(root, manifest.source.provenanceKey), 'utf8')), manifest);
    if (index.version !== 2) throw new Error('Fixture did not write indexed provenance');
    const paged = await Promise.all([native, fine].map(async surface => (await readdir(join(root, 'coverage', surface.coverage.hash, 'paged-v1'))).map(name => `coverage/${surface.coverage.hash}/paged-v1/${name}`)));
    const dependencies = [
      ...[native, fine].flatMap(surface => ['manifest.json', 'sparse.bin', 'tiles.bin'].map(name => `coverage/${surface.coverage.hash}/${name}`)),
      ...paged.flat(),
      ...['manifest.json', 'elevation-0.f32', 'valid-0.u8'].map(name => `${dirname(fine.terrain!.key)}/${name}`),
      manifest.source.provenanceKey, ...index.frames.map(frame => frame.key),
      ...manifest.artifacts.map(artifact => artifact.tilesKey),
      ...[native, fine].flatMap(surface => surface.samples.shards.map(shard => shard.key)),
      ...native.profiles!.groups.flatMap(group => group.shards.map(shard => shard.key))
    ];
    const numeric = await localWindData(root, manifest);
    expect(numeric).not.toBeNull();
    dependencies.push(...numeric!.objects.map(object => object.key));
    expect(result.uploadedObjects).toBe(dependencies.length + 2);
    expect(memory.writes.slice(0, -2).sort()).toEqual(dependencies.sort());
    expect(memory.writes.slice(-2)).toEqual([relative(root, local.manifestPath), local.pointerKey]);
    const pointer = JSON.parse(Buffer.from(memory.objects.get(local.pointerKey)!.bytes).toString());
    expect(pointer.latestBuildId).toBe(manifest.buildId);
    expect(pointer.retained[0].mapData).toEqual(numeric!.reference);
    expect(memory.objects.get(`builds/${manifest.model}/${manifest.buildId}/map-data.json`)!.customMetadata.sha256).toBe(numeric!.reference.sha256);
    for (const object of memory.objects.values()) expect(object.customMetadata.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects corrupted numeric shards before exposing a pointer', async () => {
    const local = await fixture(), memory = memoryStore(), numeric = await localWindData(local.root, local.manifest);
    const shard = numeric!.objects.find(object => object.key.endsWith('/wind-0.bin'))!;
    const path = join(local.root, shard.key), bytes = await readFile(path);
    bytes[bytes.length - 1] ^= 1;
    await writeFile(path, bytes);
    await expect(seedLocalBuild(local, memory.open)).rejects.toThrow('Wind chunk digest mismatch');
    expect(memory.open).not.toHaveBeenCalled();
  });

  it.each(['root', 'frame', 'index'] as const)('rejects an oversized numeric %s before seeding', async kind => {
    const local = await fixture(), memory = memoryStore(), numeric = await localWindData(local.root, local.manifest);
    const prefix = `builds/${local.manifest.model}/${local.manifest.buildId}/map-data`;
    const key = kind === 'root' ? `${prefix}.json` : kind === 'frame' ? `${prefix}/${local.manifest.frames[0].id}.json`
      : numeric!.objects.find(object => object.key.endsWith('/wind-0.idx'))!.key;
    await truncate(join(local.root, key), kind === 'index' ? 32 * 1024 + 1 : 1024 * 1024 + 1);
    await expect(seedLocalBuild(local, memory.open)).rejects.toThrow('Local file exceeds byte budget or changed length');
    expect(memory.open).not.toHaveBeenCalled();
  });

  it('rejects an unknown recipe before opening the store', async () => {
    const local = await fixture(), memory = memoryStore();
    await expect(seedLocalBuild({ ...local, trustedProduct: undefined }, memory.open)).rejects.toThrow('Unsupported local build recipe or model');
    expect(memory.open).not.toHaveBeenCalled();
  });

  it.each([
    ['native coverage', local => `coverage/${local.native.coverage.hash}/sparse.bin`],
    ['fine coverage', local => local.fine.coverage.maskKey],
    ['terrain descriptor', local => local.fine.terrain!.key],
    ['terrain array', local => `${dirname(local.fine.terrain!.key)}/elevation-0.f32`],
    ['provenance index', local => local.manifest.source.provenanceKey],
    ['frame provenance', local => `${dirname(relative(local.root, local.manifestPath))}/provenance/f001.json`],
    ['scalar shard', local => local.native.samples.shards[0].key],
    ['profile shard', local => local.native.profiles!.groups[0].shards[0].key]
  ] satisfies [string, (local: Local) => string][])('rejects missing or corrupt %s before opening local R2', async (_name, key) => {
    const local = await fixture(), memory = memoryStore(), path = join(local.root, key(local));
    await writeFile(path, 'corrupt');
    await expect(seedLocalBuild(local, memory.open)).rejects.toThrow();
    await rm(path);
    await expect(seedLocalBuild(local, memory.open)).rejects.toThrow();
    expect(memory.open).not.toHaveBeenCalled();
  });

  it.each(['provenance cycle', 'manifest expiry'])('rejects incorrect %s before opening local R2', async problem => {
    const local = await fixture(), memory = memoryStore(), { manifest } = local;
    if (problem === 'provenance cycle') {
      const provenancePath = join(local.root, manifest.source.provenanceKey), value = JSON.parse(await readFile(provenancePath, 'utf8'));
      value.cycle = new Date(Date.parse(manifest.cycle) - 3_600_000).toISOString();
      const bytes = Buffer.from(JSON.stringify(value));
      await writeFile(provenancePath, bytes);
      manifest.source.provenanceSha256 = createHash('sha256').update(bytes).digest('hex');
    } else manifest.expiresAt = new Date(Date.now() - 1000).toISOString();
    await writeFile(local.manifestPath, JSON.stringify(manifest));
    await expect(seedLocalBuild(local, memory.open)).rejects.toThrow();
    expect(memory.open).not.toHaveBeenCalled();
  });

  it('reuses verified objects, repairs missing dependencies even with a marker, and rewrites the pointer', async () => {
    const local = await fixture(), memory = memoryStore();
    const { uploadedObjects } = await seedLocalBuild(local, memory.open);
    memory.writes.length = 0;
    expect(await seedLocalBuild(local, memory.open)).toMatchObject({ uploadedObjects: 1, reusedObjects: uploadedObjects - 1 });
    expect(memory.writes).toEqual([local.pointerKey]);
    for (const key of [`coverage/${local.native.coverage.hash}/sparse.bin`, `coverage/${local.fine.coverage.hash}/sparse.bin`]) {
      memory.objects.delete(key);
      memory.writes.length = 0;
      expect(await seedLocalBuild(local, memory.open)).toMatchObject({ uploadedObjects: 2, reusedObjects: uploadedObjects - 2 });
      expect(memory.writes).toEqual([key, local.pointerKey]);
    }
    memory.objects.clear();
    expect(await seedLocalBuild(local, memory.open)).toMatchObject({ uploadedObjects, reusedObjects: 0 });
    expect(await seedLocalBuild({ ...local, reseed: true }, memory.open)).toMatchObject({ uploadedObjects, reusedObjects: 0 });
  });

  it('closes an interrupted store without exposing a new manifest, pointer or completion marker; a rerun completes', async () => {
    const local = await fixture(), memory = memoryStore(), originalPut = memory.store.put;
    memory.store.put = async (key, bytes, options) => {
      if (key === local.native.samples.shards[0].key) throw new Error('interrupted upload');
      return originalPut(key, bytes, options);
    };
    await expect(seedLocalBuild(local, memory.open)).rejects.toThrow('interrupted upload');
    expect(memory.dispose).toHaveBeenCalledOnce();
    expect(memory.objects.has(relative(local.root, local.manifestPath))).toBe(false);
    expect(memory.objects.has(local.pointerKey)).toBe(false);
    await expect(readdir(join(local.persistTo, '.sample-preview'))).rejects.toThrow();
    memory.store.put = originalPut;
    await seedLocalBuild(local, memory.open);
    expect(memory.objects.has(local.pointerKey)).toBe(true);
    expect(memory.dispose).toHaveBeenCalledTimes(2);
  });
});

/** Each valid 2×2 patch in the first fine tile contributes its rounded mean MSL lift. */
function checkLiftMeans(fine: DataView, size: number, lift: DataView) {
  let checked = 0;
  for (let y = 0; y < size; y += 2) for (let x = 0; x < size; x += 2) {
    const cells = [0, 1, size, size + 1].map(offset => (y * size + x + offset) * WIND_FINE_CELL_BYTES);
    if (!cells.every(pos => (fine.getUint8(pos + FINE_CELL.packed) & FINE_CELL_OUTPUT) && (fine.getUint8(pos + FINE_CELL.mslFlags) & STATUS_MASK) === STATUS_VALID)) continue;
    const mean = Math.round(cells.reduce((total, pos) => total + decodeLift(fine.getUint16(pos + FINE_CELL.liftMsl, true)), 0) / 4);
    const pos = (y / 2 * LIFT_OVERVIEW_TILE_SIZE + x / 2) * LIFT_OVERVIEW_CELL_BYTES;
    expect(lift.getUint8(pos + 4) & STATUS_MASK).toBe(STATUS_VALID);
    expect(decodeLift(lift.getUint16(pos, true))).toBe(mean);
    checked++;
  }
  return checked;
}
