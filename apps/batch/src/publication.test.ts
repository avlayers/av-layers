import { INDEXED_PRODUCT } from '~tests/model-fixtures.js';
import { mkdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MAX_PROVENANCE_BYTES, RETENTION_DAYS, TERRAIN_CLEARANCE_METHOD, canonicalGridJson, createWholeDomainDescriptors, createRecipeIdentity, terrainColumnMethodForProduct, type ManifestV5, type ModelPointer } from '@av/contracts';
import { WIND_FINE_TILE_SIZE, liftOverviewLayout, liftOverviewStrides, windLayout } from '@av/contracts/wind-data';
import { getProduct } from '@av/contracts/models';
import { PREPARED_TERRAIN_CELL_BYTES, PREPARED_TERRAIN_METHOD } from './terrain/sparse.js';
import { workflowAuthority } from './authority.js';
import { testAuthority } from '~tests/batch-fixtures.js';
import { useTempDirs } from '~tests/temp-dirs.js';
import { waitFor } from '~tests/wait-for.js';
import { writeImmutable, uploadBounded } from './immutable-upload.js';
import { BUILD_BUDGETS } from './capacity.js';
import { writeNativeCoverage } from './whole-domain/coverage.js';
import type { ObjectStorage } from './storage.js';

const publicationPolicy = vi.hoisted(() => ({ minHorizonHours: 6 }));
vi.mock('@av/contracts/models', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/contracts/models')>();
  return { ...actual, getProduct: (id: string) => {
    const product = actual.getProduct(id);
    return product ? { ...product, freshness: { ...product.freshness, minHorizonHours: publicationPolicy.minHorizonHours } } : undefined;
  } };
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

vi.mock('./validate.js', async importOriginal => {
  const actual = await importOriginal<typeof import('./validate.js')>();
  return { ...actual, validateBuild: vi.fn(async (root: string, manifest: ManifestV5) => ({ root: resolve(root), manifest, hash: sha256(Buffer.from(JSON.stringify(manifest))) })) };
});

import { assertUsefulHorizon, buildIdTime, cleanup, MAX_UPLOAD_ARTIFACT_BYTES, publish, rollback, type CleanupSummary } from './publication.js';
import { forecastObjects, provenanceObjects } from './publication-objects.js';
import { localPath, sha256 } from './local-file.js';
import { fixtureManifestV5 } from '~tests/forecast-fixture.js';
import { md5Etag, MemoryStorage } from '~tests/memory-storage.js';


const authority = testAuthority();
const now = Date.parse('2026-10-30T06:01:00.000Z'), at = { authority, now: () => now };
const POINTER = 'catalog/gfs/latest.json';
const id = '20261030T060000Z-12345678-1234-4234-8234-123456789abc', MANIFEST = `builds/gfs/${id}/manifest.json`;
const committed = (store: MemoryStorage) => [MANIFEST, POINTER].map(key => store.objects.has(key));
const readPointer = async (store: MemoryStorage) => JSON.parse(Buffer.from((await store.get(POINTER))!.bytes).toString());
const storedPointer = (store: MemoryStorage) => JSON.parse(Buffer.from(store.objects.get(POINTER)!.bytes).toString());
const temp = useTempDirs();

async function fixture(): Promise<{ root: string; manifest: ManifestV5 }> {
  const root = await temp.dir('av-publish-test-');
  const bytes = Buffer.from('test artifact contents long enough to exercise a 32-byte tail range'.padEnd(120, '.'));
  const hash = sha256(bytes), prefix = `builds/gfs/${id}`, cycle = '2026-10-30T00:00:00.000Z';
  const validAt = (hour: number) => new Date(Date.parse(cycle) + hour * 3600000).toISOString();
  const frames = Array.from({ length: 8 }, (_, i) => {
    const hour = (i + 1) * 3, end = validAt(hour);
    return { id: `f${String(hour).padStart(3, '0')}`, validTime: end, intervalStart: validAt(hour - 3), intervalEnd: end };
  });
  const layers = ['precip-rate'] as const, grid = { kind: 'regular-latlon' as const, width: 3, height: 1, earthRadiusM: 6371229,
    lat0: 0, lon0: 0, dx: 1, dy: -1, wrapLongitude: false };
  const product = { ...INDEXED_PRODUCT, grid, layers: [...layers] };
  const coverage = await writeNativeCoverage(root, { grid, bounds: product.bounds, output: Uint8Array.of(7), halo: Uint8Array.of(0), tiles: Uint8Array.of(1), maxZoom: 0 }, product);
  const { gridHash } = coverage.descriptor, samplesKey = `${prefix}/surfaces/native/samples/g0-b0.bin`;
  // The smallest tiled native build. Publication checks archives against the manifest's own descriptors,
  // so drawing precip-rate with the lift palette stands in for any layer published as image tiles.
  const current = createWholeDomainDescriptors({ ...product, layers: INDEXED_PRODUCT.layers });
  const { delivery: _delivery, ...rain } = current.layers['precip-rate']!;
  const descriptors = { ...current, layers: { ...current.layers, 'precip-rate': { ...rain, palette: 'lift' as const } } };
  const artifacts = frames.map(frame => ({ layer: layers[0], frame: frame.id, tilesKey: `${prefix}/${layers[0]}/${frame.id}.pmtiles`, tilesSha256: hash }));
  const provenanceFrames = await Promise.all(frames.map(async frame => {
    const hour = Number(frame.id.slice(1)), key = `${prefix}/provenance/${frame.id}.json`;
    const window = { start: frame.intervalStart, end: frame.intervalEnd };
    const chunk = Buffer.from(JSON.stringify({ version: 1, model: 'gfs', buildId: id, cycle, frame, hour,
      intervals: { profileTime: frame.validTime, fluxWindow: window, precipitationWindow: window }, receipt: {} }));
    const path = localPath(root, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, chunk);
    return { frame: frame.id, hour, key, bytes: chunk.byteLength, sha256: sha256(chunk) };
  }));
  for (const key of [...artifacts.map(a => a.tilesKey), samplesKey]) {
    const path = localPath(root, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  const provenanceKey = `${prefix}/provenance.json`, receipt = Buffer.from(JSON.stringify({ version: 2, model: 'gfs', buildId: id, cycle, provider: 'NOAA', frames: provenanceFrames }));
  await writeFile(localPath(root, provenanceKey), receipt);
  const manifest: ManifestV5 = { version: 5, descriptors, recipe: createRecipeIdentity(product, hash), model: 'gfs', buildId: id,
    cycle, createdAt: '2026-10-30T06:00:00.000Z', expiresAt: '2026-11-06T06:00:00.000Z', method: { id: descriptors.layers[layers[0]]!.methodId, hash },
    frames, layers: [...layers], artifacts, source: { provider: 'NOAA', provenanceKey, provenanceSha256: sha256(receipt) }, tool: { useStoredMslNoLift: true }, palettes: ['lift'], metrics: {},
    surfaces: [{ id: 'native', kind: 'native', grid, gridHash, layers: [...layers], coverage: { id: product.coverageId, hash: coverage.hash, maskKey: `coverage/${coverage.hash}/manifest.json`, maxZoom: 0, gridHash },
      samples: { format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', blockCount: 1, storedCells: 3,
        channelCount: frames.length, coverageHash: coverage.hash,
        shards: [{ group: 0, firstFrame: 0, frameCount: frames.length, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 3, bytes: bytes.byteLength, key: samplesKey, sha256: hash }] } }] };
  return { root, manifest };
}

/** A fixture build already published to a fresh store at `now`. */
async function published() {
  const { root, manifest } = await fixture(), store = new MemoryStorage();
  await publish(store, root, manifest, at);
  return { root, manifest, store };
}

describe('immutable publication', () => {
  it.each(['error', 'cancel', 'deadline'])('keeps the first pointer absent after candidate %s', async reason => {
    const { root, manifest } = await fixture(), store = new MemoryStorage(), controller = new AbortController();
    let clock = now;
    const publishCandidate = publish(store, root, manifest, {
      authority, now: () => clock, signal: controller.signal,
      preflight: async (value, entry, digest) => {
        expect(value.buildId).toBe(id);
        expect(entry.manifestKey).toBe(MANIFEST);
        expect(sha256(store.objects.get(MANIFEST)!.bytes)).toBe(digest);
        expect(store.objects.has(POINTER)).toBe(false);
        if (reason === 'error') throw new Error('preflight');
        if (reason === 'cancel') controller.abort(new Error('cancel'));
        clock = Date.parse(value.createdAt) + BUILD_BUDGETS.elapsedMs;
      }
    });
    await expect(publishCandidate).rejects.toThrow(/preflight|cancel|deadline/);
    expect(store.objects.has(POINTER)).toBe(false);
  });

  it('never retries automatic recovery on a newer pointer ETag', async () => {
    const { store, manifest } = await published();
    const previous = storedPointer(store);
    const activation = {
      seq: 2, kind: 'publish' as const, buildId: 'failed', cycle: manifest.cycle,
      intentAt: new Date(now).toISOString(), previousBuildId: id
    };
    const pointer = { ...previous, epoch: 1, nextSeq: 3, activations: [activation], latestBuildId: 'failed',
      retained: [{ ...previous.retained[0], buildId: 'failed', manifestKey: 'builds/gfs/failed/manifest.json' }, ...previous.retained] };
    await store.put(POINTER, Buffer.from(JSON.stringify(pointer)), {});
    const guard = { activation, epoch: 1, etag: store.etag(POINTER)! };
    await expect(rollback(store, 'gfs', id, authority, now, { guard: { ...guard, epoch: 2 } })).rejects.toThrow('activation changed');
    const preflight = vi.fn(async () => { store.objects.get(POINTER)!.etag = 'concurrent'; });
    await expect(rollback(store, 'gfs', id, authority, now, { guard, preflight })).rejects.toThrow('precondition failed');
    expect(preflight).toHaveBeenCalledOnce();
    expect(storedPointer(store).latestBuildId).toBe('failed');
  });

  it('rejects a legacy manifest before accessing storage', async () => {
    const store = new MemoryStorage();
    await expect(publish(store, '.', { ...fixtureManifestV5(), version: 4 }, at)).rejects.toThrow(/version/);
    expect(store.gets).toEqual([]);
    expect(store.objects.size).toBe(0);
  });

  it('lists indexed provenance objects with their lengths and JSON media type', () => {
    const manifest = fixtureManifestV5(), { model, buildId, cycle } = manifest;
    const identity = { model, buildId, cycle };
    const frames = [3, 6].map(hour => {
      const frame = `f00${hour}`;
      return { hour, frame, key: `builds/${model}/${buildId}/provenance/${frame}.json`, bytes: 100 + hour, sha256: 'a'.repeat(64) };
    });
    expect(provenanceObjects({ ...identity, version: 2, frames })).toEqual(frames.map(frame => ({ ...frame, contentType: 'application/json' })));
  });

  it('pins the fully computed digest as required immutable metadata', async () => {
    const store = new MemoryStorage(), bytes = Uint8Array.of(1, 2, 3);
    await writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true });
    expect(store.objects.get('shard')?.metadata).toEqual({ sha256: sha256(bytes) });
    await expect(writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true })).resolves.toMatchObject({ bytes: bytes.byteLength });
    store.objects.get('shard')!.bytes[0] ^= 1;
    await expect(writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true })).rejects.toThrow('hash mismatch');
  });

  it.each([undefined, { sha256: 'f'.repeat(64) }])('rejects missing or mismatched required digest metadata', async metadata => {
    const store = new MemoryStorage(), bytes = Uint8Array.of(1, 2, 3);
    await store.put('shard', bytes, { ifNoneMatch: '*' }, undefined, undefined, metadata);
    await expect(writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream', requireDigestMetadata: true })).rejects.toThrow('digest metadata mismatch');
    await expect(writeImmutable(store, 'shard', bytes, { contentType: 'application/octet-stream' })).resolves.toMatchObject({ bytes: bytes.byteLength });
  });

  it('publishes sparse coverage and sample shards before committing the pointer and verifies them during rollback', async () => {
    const { root, manifest } = await fixture(), surface = manifest.surfaces[0], store = new MemoryStorage();
    store.beforePut = key => {
      if (key === POINTER) {
        expect(store.objects.has(surface.samples.shards[0]!.key)).toBe(true);
        expect(store.objects.has(surface.coverage.maskKey)).toBe(true);
      }
    };
    await publish(store, root, manifest, at);
    await expect(rollback(store, 'gfs', id, authority, now)).resolves.toBeUndefined();
    const pointer = store.objects.get(POINTER)!.bytes.slice();
    store.objects.get(surface.samples.shards[0]!.key)!.bytes[0] ^= 1;
    await expect(rollback(store, 'gfs', id, authority, now)).rejects.toThrow('Remote object corrupt');
    expect(store.objects.get(POINTER)!.bytes).toEqual(pointer);
  });

  it('binds the paged root to its manifest and rejects a different pin before commit', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const hash = manifest.surfaces[0]!.coverage.hash, key = `coverage/${hash}/paged-v1/root.json`;
    const bytes = await readFile(localPath(root, key));
    manifest.tool.pagedCoverage = { [hash]: { bytes: bytes.length, sha256: 'f'.repeat(64) } };
    await expect(publish(store, root, manifest, at)).rejects.toThrow('Paged coverage root differs');
    expect(store.objects.has(POINTER)).toBe(false);
    manifest.tool.pagedCoverage[hash]!.sha256 = sha256(bytes);
    await publish(store, root, manifest, at);
    expect(store.objects.get(key)!.bytes).toEqual(new Uint8Array(bytes));
    expect(JSON.parse(Buffer.from(store.objects.get(MANIFEST)!.bytes).toString()).tool.pagedCoverage).toEqual(manifest.tool.pagedCoverage);
  });

  it.each(['samples', 'coverage'] as const)('keeps the pointer uncommitted after a surface %s upload failure', async kind => {
    const { root, manifest } = await fixture(), surface = manifest.surfaces[0], store = new MemoryStorage();
    store.failKey = kind === 'samples' ? surface.samples.shards[0]!.key : surface.coverage.maskKey;
    await expect(publish(store, root, manifest, at)).rejects.toThrow('injected failure');
    expect(store.objects.has(POINTER)).toBe(false);
    expect(store.objects.has(MANIFEST)).toBe(false);
  });

  it('stops existing-object verification between bounded ranges when cancelled', async () => {
    const store = new MemoryStorage(), bytes = new Uint8Array(8 * 1024 * 1024), signal = new AbortController();
    await store.put('existing', bytes, { ifNoneMatch: '*' });
    const get = store.get.bind(store);
    store.get = async (...args) => { const result = await get(...args); signal.abort(new Error('cancelled proof')); return result; };
    await expect(writeImmutable(store, 'existing', bytes, { contentType: 'application/octet-stream', signal: signal.signal })).rejects.toThrow('cancelled proof');
    expect(store.gets).toHaveLength(1);
  });

  it('stops an ambiguous immutable upload on cancellation and proves it on resume', async () => {
    const store = new MemoryStorage(), bytes = Buffer.from('an immutable artifact'), controller = new AbortController();
    const put = store.put.bind(store);
    store.put = async (...args) => {
      await put(...args);
      controller.abort(new Error('cancelled upload'));
      throw new Error('response lost after upload');
    };
    await expect(writeImmutable(store, 'artifact', bytes, { contentType: 'application/octet-stream', signal: controller.signal })).rejects.toThrow('cancelled upload');
    expect(store.gets).toHaveLength(0);
    const writes = vi.fn(put); store.put = writes;
    await expect(writeImmutable(store, 'artifact', bytes, { contentType: 'application/octet-stream' })).resolves.toMatchObject({ bytes: bytes.byteLength });
    expect(writes).not.toHaveBeenCalled();
    expect(store.gets).toHaveLength(1);
  });

  it('rejects same-size corrupted existing bytes even when the reported ETag is unchanged', async () => {
    const { root, manifest, store } = await published();
    const pointer = store.objects.get(POINTER)!.bytes.slice();
    store.objects.get(manifest.artifacts[0].tilesKey)!.bytes[60] ^= 1;
    await expect(publish(store, root, manifest, at)).rejects.toThrow('Immutable object hash mismatch');
    expect(store.objects.get(POINTER)!.bytes).toEqual(pointer);
  });

  it('rejects local growth after upload reservations before allocating or publishing it', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const path = localPath(root, manifest.artifacts[0].tilesKey);
    let changed = false;
    store.beforePut = async key => {
      if (!changed && key.startsWith('coverage/')) { changed = true; await truncate(path, MAX_UPLOAD_ARTIFACT_BYTES + 1); }
    };
    await expect(publish(store, root, manifest, at)).rejects.toThrow('byte budget');
    expect(store.objects.has(manifest.artifacts[0].tilesKey)).toBe(false);
    expect(store.objects.has(POINTER)).toBe(false);
  });

  it('resumes a partial upload and proves existing objects without rewriting them', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    store.failKey = manifest.artifacts[2].tilesKey;
    await expect(publish(store, root, manifest, at)).rejects.toThrow('injected');
    const existing = new Set(store.objects.keys()), writes: string[] = [];
    store.failKey = ''; store.beforePut = key => { writes.push(key); };
    await publish(store, root, manifest, at);
    expect(writes.every(key => !existing.has(key))).toBe(true);
    expect(store.objects.has(POINTER)).toBe(true);
  });
  it.each(['artifact', 'pointer'])('reconciles an ambiguous successful %s write', async target => {
    const { root, manifest } = await fixture(), store = new MemoryStorage(), put = store.put.bind(store);
    const key = target === 'pointer' ? POINTER : manifest.artifacts[0].tilesKey;
    let once = true;
    store.put = async (...args) => { await put(...args); if (args[0] === key && once) { once = false; throw new Error('connection lost after commit'); } };
    await publish(store, root, manifest, at);
    expect(store.objects.has(POINTER)).toBe(true);
  });
  it('cancels before pointer commit and resumes the same immutable build', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage(), controller = new AbortController();
    store.beforePut = key => { if (key === MANIFEST) controller.abort(new Error('cancelled')); };
    await expect(publish(store, root, manifest, { ...at, signal: controller.signal })).rejects.toThrow('cancelled');
    expect(store.objects.has(POINTER)).toBe(false);
    store.beforePut = undefined;
    await publish(store, root, manifest, at);
    expect(store.objects.has(POINTER)).toBe(true);
  });
  it('bounds resident upload bytes independently of the file count', async () => {
    let active = 0, peak = 0;
    await uploadBounded([{ size: 9 }, { size: 8 }, { size: 2 }, { size: 3 }], 20, async item => {
      active += item.size * 2; peak = Math.max(peak, active);
      await new Promise(resolve => setImmediate(resolve));
      active -= item.size * 2;
    });
    expect(peak).toBeLessThanOrEqual(20);
    expect(active).toBe(0);
  });
  it.each([[undefined, 4], [1, 1]] as const)('limits concurrent uploads (concurrency %s)', async (concurrency, expected) => {
    const files = Array.from({ length: 8 }, () => ({ size: 1 }));
    let active = 0, peak = 0;
    await uploadBounded(files, 2 * files.length, async () => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
    }, concurrency);
    expect(peak).toBe(expected);
    expect(active).toBe(0);
  });
  /** A 36-hour hourly wrf-va-1km frame list from `cycle`. */
  const virginia = (cycle: string) => ({ model: 'wrf-va-1km', cycle, frames: Array.from({ length: 36 }, (_, index) => {
    const valid = Date.parse(cycle) + (index + 1) * 3_600_000;
    const end = new Date(valid).toISOString();
    return { id: `f${index + 1}`, validTime: end, intervalStart: new Date(valid - 3_600_000).toISOString(), intervalEnd: end };
  }) });
  it('admits a 36-hour Virginia publication through +12h (00:00 UTC) and rejects the next millisecond', () => {
    const manifest = virginia('2026-11-17T12:00:00.000Z');
    expect(() => assertUsefulHorizon(manifest, Date.parse('2026-11-18T00:00:00.000Z'))).not.toThrow();
    expect(() => assertUsefulHorizon(manifest, Date.parse('2026-11-18T00:00:00.001Z'))).toThrow('useful forecast horizon');
  });

it('admits a Virginia publication up to 3 hours before its cycle origin', () => {
  const manifest = virginia('2026-11-30T12:00:00.000Z'), origin = Date.parse(manifest.cycle);
  expect(() => assertUsefulHorizon(manifest, Date.parse('2026-11-30T09:48:00.000Z'))).not.toThrow();
  expect(() => assertUsefulHorizon(manifest, Date.parse('2026-11-30T09:00:00.000Z'))).not.toThrow();
  expect(() => assertUsefulHorizon(manifest, Date.parse('2026-11-30T08:59:59.999Z'))).toThrow('useful forecast horizon');
  expect(() => assertUsefulHorizon({ ...manifest, model: 'gfs' }, origin - 1)).toThrow('useful forecast horizon');
});

it.each(['old cycle', 'short horizon'])('refuses latest promotion with %s before writes', async defect => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    if (defect === 'old cycle') manifest.cycle = '2026-10-29T00:00:00.000Z';
    else {
      // The last map hour is 3 h ahead: inside the build's frames, short of the 6 h minimum.
      manifest.mapFrameCount = 3;
      manifest.artifacts = manifest.artifacts.slice(0, manifest.mapFrameCount);
    }
    await expect(publish(store, root, manifest, at)).rejects.toThrow('useful forecast horizon');
    expect(store.objects.size).toBe(0);
  });
  it.each([0, MAX_UPLOAD_ARTIFACT_BYTES + 1])('rejects a %i-byte artifact before reading it for upload', async size => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const path = localPath(root, manifest.artifacts[0].tilesKey);
    await truncate(path, size);
    await expect(publish(store, root, manifest, at)).rejects.toThrow('per-file upload limit');
    expect(vi.mocked(readFile).mock.calls.some(([file]) => file === path)).toBe(false);
    expect(store.objects.has(POINTER)).toBe(false);
  });
  it('rejects a persisted validation result before accessing storage', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const validated = JSON.parse(JSON.stringify({ root, manifest, hash: sha256(Buffer.from(JSON.stringify(manifest))) }));
    await expect(publish(store, root, manifest, { ...at, validated })).rejects.toThrow('validation result');
    expect(store.gets).toHaveLength(0);
    expect(store.objects.size).toBe(0);
  });
  it('publishes verified external provenance before the manifest and latest pointer', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage(), get = vi.spyOn(store, 'get');
    const writes: string[] = [];
    store.beforePut = key => { writes.push(key); };
    await publish(store, root, manifest, at);
    const key = manifest.source.provenanceKey as string;
    expect(sha256(store.objects.get(key)!.bytes)).toBe(manifest.source.provenanceSha256);
    expect(get.mock.calls.some(([read, range]) => read === key && !range)).toBe(true);
    expect(writes.slice(-3)).toEqual([key, MANIFEST, POINTER]);
  });
  it.each([['Provenance', 'missing'], ['Provenance', 'corrupt'], ['Manifest', 'missing'], ['Manifest', 'corrupt']] as const)('rejects %s readback that is %s before committing a publication', async (object, defect) => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const target = object === 'Provenance' ? manifest.source.provenanceKey : MANIFEST, get = store.get.bind(store);
    store.get = async (key, range) => {
      const result = await get(key, range);
      if (key !== target || range) return result;
      return defect === 'missing' ? null : { bytes: Buffer.from('corrupt object'), etag: 'corrupt' };
    };
    await expect(publish(store, root, manifest, at)).rejects.toThrow(`${object} readback mismatch`);
    expect(store.objects.has(POINTER)).toBe(false);
  });
  it('rejects a partial provenance reference before uploading any objects', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    Reflect.deleteProperty(manifest.source, 'provenanceSha256');
    await expect(publish(store, root, manifest, at)).rejects.toThrow(/provenance/i);
    expect(store.objects.size).toBe(0);
  });
  it.each(['wrong cycle', 'wrong schema'])('does not commit a hash-matching %s provenance receipt', async defect => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const existing = JSON.parse(await readFile(localPath(root, manifest.source.provenanceKey as string), 'utf8'));
    const receipt = Buffer.from(JSON.stringify({ ...existing, version: defect === 'wrong schema' ? 99 : 2, cycle: defect === 'wrong cycle' ? '2026-10-29T00:00:00.000Z' : manifest.cycle }));
    manifest.source.provenanceSha256 = sha256(receipt);
    await writeFile(localPath(root, manifest.source.provenanceKey as string), receipt);
    await expect(publish(store, root, manifest, at)).rejects.toThrow(/provenance|version/i);
    expect(committed(store)).toEqual([false, false]);
  });
  it('publishes only after artifact and manifest verification', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage(), get = vi.spyOn(store, 'get');
    const expectedFiles = forecastObjects(manifest).length + manifest.frames.length;
    await publish(store, root, manifest, at);
    expect((await readPointer(store)).latestBuildId).toBe(id);
    expect(store.objects.size).toBe(expectedFiles + 8);
    expect(store.checksums).toHaveLength(expectedFiles + 7);
    const artifactGets = get.mock.calls.filter(([key]) => key.startsWith(`builds/gfs/${id}/`) && !key.endsWith('/manifest.json') && !key.endsWith('/provenance.json'));
    expect(artifactGets).toHaveLength(expectedFiles);
    expect(artifactGets.every(([, range]) => range?.length === 32)).toBe(true);
    await expect(publish(store, root, manifest, at)).resolves.toBeUndefined();
  });
  it.each(['missing', 'size', 'hash', 'opaque', 'multipart'])('rejects %s artifact metadata without committing', async defect => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    store.headOverride = (_key, result) => {
      if (defect === 'missing') return null;
      if (!result) return null;
      if (defect === 'size') return { ...result, size: result.size + 1 };
      if (defect === 'hash') return { ...result, etag: '"00000000000000000000000000000000"' };
      if (defect === 'multipart') return { ...result, etag: `${result.etag.slice(0, -1)}-2"` };
      return { ...result, etag: 'opaque' };
    };
    await expect(publish(store, root, manifest, at)).rejects.toThrow('single-PUT MD5 ETag or size mismatch');
    expect(committed(store)).toEqual([false, false]);
  });
  it('bounds concurrent files to four and validates byte bodies', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    let active = 0, maximum = 0, started = 0;
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const four = new Promise<void>(resolve => { ready = resolve; });
    store.beforePut = async key => {
      if (!key.startsWith('builds/') || (!key.endsWith('.bin') && !key.endsWith('.pmtiles'))) return;
      active++; maximum = Math.max(maximum, active);
      if (++started === 4) ready();
      await gate;
      active--;
    };
    const result = publish(store, root, manifest, at);
    await four;
    expect(started).toBe(4);
    release();
    await result;
    expect(maximum).toBe(4);
    expect(store.checksums).toHaveLength(forecastObjects(manifest).length + manifest.frames.length + 7);
  });
  it('drains active uploads after failure without admitting more files or committing', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const prior: ModelPointer = { version: 1, model: 'gfs', latestBuildId: 'previous', retained: [{ buildId: 'previous', manifestKey: 'previous', cycle: '2026-10-29T18:00:00.000Z', expiresAt: manifest.expiresAt }] };
    await store.put(POINTER, Buffer.from(JSON.stringify(prior)), { ifNoneMatch: '*' });
    let started = 0, settled = 0, release!: () => void, fail!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const failGate = new Promise<void>(resolve => { fail = resolve; });
    const four = new Promise<void>(resolve => { ready = resolve; });
    store.beforePut = async key => {
      if (!key.startsWith('builds/') || (!key.endsWith('.bin') && !key.endsWith('.pmtiles'))) return;
      const index = ++started;
      if (started === 4) ready();
      await (index === 1 ? failGate : gate);
      settled++;
      if (index === 1) throw new Error('pool failure');
    };
    const result = publish(store, root, manifest, at);
    let completed = false;
    void result.then(() => { completed = true; }, () => { completed = true; });
    const rejection = expect(result).rejects.toThrow('pool failure');
    await four;
    fail();
    await new Promise(resolve => setImmediate(resolve));
    expect(completed).toBe(false);
    expect(started).toBe(4);
    release();
    await rejection;
    expect(started).toBe(4);
    expect(settled).toBe(4);
    expect(store.objects.has(MANIFEST)).toBe(false);
    expect(await readPointer(store)).toEqual(prior);
  });
  it('rejects a locally corrupted body before uploading it', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const key = manifest.artifacts[0].tilesKey;
    await writeFile(localPath(root, key), Buffer.from('corrupted bytes'));
    await expect(publish(store, root, manifest, at)).rejects.toThrow('Local hash mismatch');
    expect(store.objects.has(key)).toBe(false);
    expect(store.objects.has(MANIFEST)).toBe(false);
  });
  const transferDefects: Array<{ name: string; error: string; arrange: (store: MemoryStorage, target: string) => void }> = [
    { name: 'rejects a body corrupted in transit using Content-MD5', error: 'bad Content-MD5', arrange: store => {
      const put = store.put.bind(store);
      store.put = async (key, bytes, condition, contentType, contentMd5) => {
        const body = bytes.slice();
        if (contentMd5) body[0] ^= 1;
        await put(key, body, condition, contentType, contentMd5);
      };
    } },
    { name: 'rejects a mismatching tail even with matching metadata', error: 'tail or ETag mismatch', arrange: store => {
      const get = store.get.bind(store);
      store.get = async (key, range) => {
        const object = await get(key, range);
        return object && range ? { ...object, bytes: new Uint8Array(range.length) } : object;
      };
    } },
    { name: 'rejects an interior change when R2 reports its recomputed single-PUT MD5 ETag', error: 'single-PUT MD5 ETag or size mismatch',
      arrange: (store, target) => {
      const put = store.put.bind(store);
      store.put = async (key, bytes, condition, contentType, contentMd5, metadata) => {
        await put(key, bytes, condition, contentType, contentMd5, metadata);
        if (key !== target) return;
        const object = store.objects.get(key)!, originalTail = object.bytes.slice(-32);
        object.bytes[0] ^= 1;
        expect(object.bytes.slice(-32)).toEqual(originalTail);
        object.etag = md5Etag(object.bytes);
      };
    } },
    { name: 'rejects an object changed between HEAD and tail even when the tail is unchanged', error: 'tail or ETag mismatch', arrange: (store, target) => {
      const get = store.get.bind(store);
      store.get = async (key, range) => {
        if (key === target && range) { const object = store.objects.get(key)!; object.bytes[0] ^= 1; object.etag = md5Etag(object.bytes); }
        return get(key, range);
      };
    } },
    { name: 'rejects a tail response with a different ETag even when its bytes match', error: 'tail or ETag mismatch', arrange: store => {
      const get = store.get.bind(store);
      store.get = async (key, range) => {
        const object = await get(key, range);
        return object && range ? { ...object, etag: '"00000000000000000000000000000000"' } : object;
      };
    } }
  ];
  for (const { name, error, arrange } of transferDefects) it(name, async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    arrange(store, manifest.artifacts[0].tilesKey);
    await expect(publish(store, root, manifest, at)).rejects.toThrow(error);
    expect(committed(store)).toEqual([false, false]);
  });
  it('cannot detect interior corruption when a dishonest backend returns a stale MD5 ETag', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const put = store.put.bind(store), target = manifest.artifacts[0].tilesKey;
    store.put = async (key, bytes, condition, contentType, contentMd5, metadata) => {
      await put(key, bytes, condition, contentType, contentMd5, metadata);
      if (key === target) store.objects.get(key)!.bytes[0] ^= 1;
    };
    await publish(store, root, manifest, at);
    const object = store.objects.get(target)!;
    expect(object.etag).not.toBe(md5Etag(object.bytes));
    expect(store.objects.has(POINTER)).toBe(true);
  });
  it('does not publish after uploads exceed the lifetime', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    let clock = now, started = 0;
    store.beforePut = key => {
      if (key.endsWith('.bin') || key.endsWith('.pmtiles')) {
        started++;
        clock = buildIdTime(id) + 6 * 3600000 + 1;
      }
    };
    await expect(publish(store, root, manifest, { authority, now: () => clock })).rejects.toThrow('lifetime');
    expect(started).toBeLessThanOrEqual(4);
    expect(committed(store)).toEqual([false, false]);
  });
  it('leaves pointer untouched after interrupted upload and rejects expired IDs', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    store.failKey = manifest.artifacts[2].tilesKey;
    await expect(publish(store, root, manifest, at)).rejects.toThrow('injected');
    expect(await store.get(POINTER)).toBeNull();
    await expect(publish(store, root, manifest, { authority, now: () => now + 7 * 3600000 })).rejects.toThrow('lifetime');
    expect(buildIdTime(id)).toBe(now - 60000);
  });
  it('rejects an idempotent publish after another retained build becomes latest', async () => {
    const { root, manifest, store } = await published();
    const key = POINTER, object = await store.get(key);
    const pointer = JSON.parse(Buffer.from(object!.bytes).toString()) as ModelPointer;
    pointer.retained.push({ ...pointer.retained[0], buildId: 'replacement', manifestKey: 'replacement' });
    pointer.latestBuildId = 'replacement';
    await store.put(key, Buffer.from(JSON.stringify(pointer)), { ifMatch: object!.etag });
    await expect(publish(store, root, manifest, at)).rejects.toThrow('no longer latest');
    expect(JSON.parse(Buffer.from((await store.get(key))!.bytes).toString()).latestBuildId).toBe('replacement');
  });
  it('rejects idempotent recovery when latest changes during validation', async () => {
    const { root, manifest, store } = await published();
    const key = POINTER;
    let replaced = false;
    store.headOverride = (_objectKey, result) => {
      if (!replaced) {
        replaced = true;
        const object = store.objects.get(key)!;
        const pointer = JSON.parse(Buffer.from(object.bytes).toString()) as ModelPointer;
        pointer.retained.push({ ...pointer.retained[0], buildId: 'replacement', manifestKey: 'replacement' });
        pointer.latestBuildId = 'replacement';
        object.bytes = Buffer.from(JSON.stringify(pointer));
      }
      return result;
    };
    await expect(publish(store, root, manifest, { ...at, committedOnly: true })).rejects.toThrow('changed during validation');
  });
  it('recovers an expired-deadline committed build without permitting a new CAS', async () => {
    const { root, manifest, store } = await published();
    const deadline = Date.parse(manifest.createdAt) + BUILD_BUDGETS.elapsedMs;
    const options = { authority, now: () => deadline + 60_000, deadlineAt: new Date(deadline).toISOString(), committedOnly: true };
    await expect(publish(store, root, manifest, options)).resolves.toBeUndefined();
    store.objects.delete(POINTER);
    await expect(publish(store, root, manifest, options)).rejects.toThrow('Recovery requires');
  });
  it('does not admit a losing create-only CAS after a competing first publication', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const winner: ModelPointer = { version: 1, model: 'gfs', latestBuildId: 'winner', retained: [{ buildId: 'winner', manifestKey: 'winner', cycle: manifest.cycle, expiresAt: manifest.expiresAt }] };
    store.beforePut = key => { if (key === POINTER) store.objects.set(key, { bytes: Buffer.from(JSON.stringify(winner)), etag: 'winner-etag', lastModified: new Date(now) }); };
    await expect(publish(store, root, manifest, at)).rejects.toThrow('precondition failed');
    expect(await store.get(MANIFEST)).not.toBeNull();
    expect((await readPointer(store)).latestBuildId).toBe('winner');
  });
  it('does not overwrite a concurrent pointer update with stale If-Match', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const entry = { buildId: 'previous', manifestKey: 'previous', cycle: '2026-10-29T18:00:00.000Z', expiresAt: manifest.expiresAt };
    await store.put(POINTER, Buffer.from(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: 'previous', retained: [entry] })), { ifNoneMatch: '*' });
    store.beforePut = key => { if (key === POINTER) store.objects.set(key, { bytes: Buffer.from(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: 'winner', retained: [{ ...entry, buildId: 'winner' }] })), etag: 'new-etag', lastModified: new Date(now) }); };
    await expect(publish(store, root, manifest, at)).rejects.toThrow('precondition failed');
    expect((await readPointer(store)).latestBuildId).toBe('winner');
  });
  it('requires an unexpired retained rollback and protects retained and fresh objects during cleanup', async () => {
    const { manifest, store } = await published();
    expect(() => workflowAuthority({})).toThrow('workflow on main');
    await rollback(store, 'gfs', id, authority, now);
    await expect(rollback(store, 'gfs', id, authority, Date.parse(manifest.expiresAt))).rejects.toThrow('not retained');
    const stale = '20261020T000000Z-12345678-1234-4234-8234-123456789abc', fresh = '20261030T053000Z-12345678-1234-4234-8234-123456789abc';
    await store.put(`builds/gfs/${stale}/part`, Buffer.from('x'), { ifNoneMatch: '*' });
    await store.put(`builds/gfs/${fresh}/part`, Buffer.from('x'), { ifNoneMatch: '*' });
    store.objects.get(`builds/gfs/${stale}/part`)!.lastModified = new Date(now - (RETENTION_DAYS + 1) * 86400000);
    expect(await cleanup(store, 'gfs', authority, now)).toBe(1);
    expect(await store.get(`builds/gfs/${fresh}/part`)).not.toBeNull();
  expect(await store.get(`builds/gfs/${stale}/_control/plan.json`)).toBeNull();
    expect(await store.get(MANIFEST)).not.toBeNull();
  });
  it('refuses a rollback target whose last map hour has passed, however old its cycle', async () => {
    const { manifest, store } = await published();
    const last = Math.max(...manifest.frames.slice(0, manifest.mapFrameCount ?? manifest.frames.length).map(frame => Date.parse(frame.validTime)));
    expect(last).toBeLessThan(Date.parse(manifest.expiresAt));
    await expect(rollback(store, 'gfs', id, authority, last - 10 * 60_000)).rejects.toThrow('under 10 minutes of map hours left');
    await expect(rollback(store, 'gfs', id, authority, last - 11 * 60_000)).resolves.toBeUndefined();
  });
  it('refuses a rollback whose last map hour passes while it verifies', async () => {
    const { manifest, store } = await published();
    const last = Math.max(...manifest.frames.slice(0, manifest.mapFrameCount ?? manifest.frames.length).map(frame => Date.parse(frame.validTime)));
    const before = store.objects.get(POINTER)!.bytes;
    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(10);
    try {
      await expect(rollback(store, 'gfs', id, authority, last - 10 * 60_000 - 5)).rejects.toThrow('fell under 10 minutes of map hours during verification');
    } finally { clock.mockRestore(); }
    expect(store.objects.get(POINTER)!.bytes).toEqual(before);
  });
  it('refuses a rollback whose target expires while it verifies', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    manifest.expiresAt = '2026-10-30T12:00:00.000Z'; // before the last map hour, so only expiry can stop it
    await publish(store, root, manifest, at);
    const before = store.objects.get(POINTER)!.bytes;
    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(10);
    try {
      await expect(rollback(store, 'gfs', id, authority, Date.parse(manifest.expiresAt) - 5)).rejects.toThrow('expired during verification');
    } finally { clock.mockRestore(); }
    expect(store.objects.get(POINTER)!.bytes).toEqual(before);
  });
  it('rolls back a complete build with mandatory external provenance', async () => {
    const { store } = await published();
    const pointerObject = store.objects.get(POINTER)!;
    const pointer = JSON.parse(Buffer.from(pointerObject.bytes).toString()) as ModelPointer;
    pointer.retained.push({ ...pointer.retained[0], buildId: 'current', manifestKey: 'current' });
    pointer.latestBuildId = 'current';
    pointerObject.bytes = Buffer.from(JSON.stringify(pointer));
    const get = vi.spyOn(store, 'get');
    await rollback(store, 'gfs', id, authority, now);
    expect(storedPointer(store).latestBuildId).toBe(id);
    expect(get.mock.calls.some(([key]) => key.endsWith('/provenance.json'))).toBe(true);
    expect(get.mock.calls.some(([key, range]) => key.endsWith('/tiles.bin') && !!range)).toBe(true);
  });
  it.each(['missing descriptor', 'corrupt descriptor', 'missing sparse', 'corrupt sparse', 'missing tiles', 'corrupt tiles'])('preserves latest when rollback coverage has %s', async defect => {
    const { manifest, store } = await published();
    const name = defect.split(' ')[1], key = name === 'descriptor' ? manifest.surfaces[0].coverage.maskKey : `coverage/${manifest.surfaces[0].coverage.hash}/${name}.bin`;
    if (defect.startsWith('missing')) store.objects.delete(key);
    else store.objects.get(key)!.bytes[0] ^= 1;
    const pointer = store.objects.get(POINTER)!.bytes.slice(), writes: string[] = [];
    store.beforePut = key => { writes.push(key); };
    await expect(rollback(store, 'gfs', id, authority, now)).rejects.toThrow(/coverage|Remote object/);
    expect(writes).toEqual([]);
    expect(store.objects.get(POINTER)!.bytes).toEqual(pointer);
  });

  it('reconciles a rollback pointer timeout after a successful compare-and-swap', async () => {
    const { store } = await published();
    const put = store.put.bind(store);
    store.put = async (...args) => { await put(...args); if (args[0] === POINTER) throw new Error('timeout after commit'); };
    await expect(rollback(store, 'gfs', id, authority, now)).resolves.toBeUndefined();
    expect(storedPointer(store).latestBuildId).toBe(id);
  });
  it('retries rollback CAS across a concurrent publish while preserving retained history and verifying readback', async () => {
    const { store } = await published();
    const { root: nextRoot, manifest: nextManifest } = await fixture();
    const nextId = '20261030T060030Z-12345678-1234-4234-8234-123456789abd';
    nextManifest.buildId = nextId;
    nextManifest.createdAt = '2026-10-30T06:00:30.000Z';
    const nextPrefix = `builds/gfs/${nextId}`;
    const rewriteKey = (key: string) => key.replace(`builds/gfs/${id}`, nextPrefix);
    for (const artifact of nextManifest.artifacts) {
      const oldPath = localPath(nextRoot, artifact.tilesKey);
      artifact.tilesKey = rewriteKey(artifact.tilesKey);
      await mkdir(dirname(localPath(nextRoot, artifact.tilesKey)), { recursive: true });
      await writeFile(localPath(nextRoot, artifact.tilesKey), await readFile(oldPath));
    }
    for (const shard of nextManifest.surfaces[0]!.samples.shards) {
      const oldPath = localPath(nextRoot, shard.key);
      shard.key = rewriteKey(shard.key);
      await mkdir(dirname(localPath(nextRoot, shard.key)), { recursive: true });
      await writeFile(localPath(nextRoot, shard.key), await readFile(oldPath));
    }
    const oldProv = JSON.parse(await readFile(localPath(nextRoot, nextManifest.source.provenanceKey), 'utf8')) as {
      version: 2; model: string; buildId: string; cycle: string; provider: string;
      frames: Array<{ frame: string; hour: number; key: string; bytes: number; sha256: string }>;
    };
    const nextProvFrames = await Promise.all(oldProv.frames.map(async frame => {
      const parsed = JSON.parse(await readFile(localPath(nextRoot, frame.key), 'utf8')) as Record<string, unknown>;
      const chunk = Buffer.from(JSON.stringify({ ...parsed, buildId: nextId }));
      const key = rewriteKey(frame.key);
      await mkdir(dirname(localPath(nextRoot, key)), { recursive: true });
      await writeFile(localPath(nextRoot, key), chunk);
      return { ...frame, key, bytes: chunk.byteLength, sha256: sha256(chunk) };
    }));
    const nextProvBytes = Buffer.from(JSON.stringify({ ...oldProv, buildId: nextId, frames: nextProvFrames }));
    nextManifest.source.provenanceKey = rewriteKey(nextManifest.source.provenanceKey);
    nextManifest.source.provenanceSha256 = sha256(nextProvBytes);
    await writeFile(localPath(nextRoot, nextManifest.source.provenanceKey), nextProvBytes);

    let publishedConcurrently = false, pointerPuts = 0;
    const outcomes: string[] = [];
    store.beforePut = async key => {
      if (key !== POINTER) return;
      pointerPuts++;
      if (!publishedConcurrently) {
        publishedConcurrently = true;
        store.beforePut = undefined;
        await publish(store, nextRoot, nextManifest, { ...at, allowSameCycle: true });
      }
    };
    await expect(rollback(store, 'gfs', id, authority, now, { onPointerOutcome: outcome => outcomes.push(outcome) })).resolves.toBeUndefined();
    expect(pointerPuts).toBe(1);
    expect(outcomes).toEqual(['unconfirmed', 'confirmed']);
    const finalPointer = storedPointer(store) as ModelPointer;
    expect(finalPointer.latestBuildId).toBe(id);
    expect(finalPointer.retained.map(item => item.buildId)).toEqual([nextId, id]);
    const pointerGets = store.gets.filter(key => key === POINTER);
    expect(pointerGets.length).toBeGreaterThanOrEqual(3);
  });
  it('bounds rollback CAS retries to three attempts under persistent ETag contention', async () => {
    const { store } = await published();
    let pointerPuts = 0;
    const outcomes: string[] = [];
    store.beforePut = key => {
      if (key !== POINTER) return;
      pointerPuts++;
      const pointer = storedPointer(store) as ModelPointer;
      const competing = { ...pointer.retained[0]!, buildId: `competing-${pointerPuts}`, manifestKey: `builds/gfs/competing-${pointerPuts}/manifest.json` };
      const bytes = Buffer.from(JSON.stringify({ ...pointer, latestBuildId: competing.buildId, retained: [competing, ...pointer.retained] }));
      store.objects.set(POINTER, { bytes, etag: `"competing-${pointerPuts}"`, lastModified: new Date(now) });
    };
    await expect(rollback(store, 'gfs', id, authority, now, { onPointerOutcome: outcome => outcomes.push(outcome) })).rejects.toThrow('precondition failed');
    expect(pointerPuts).toBe(3);
    expect(outcomes).toEqual(['unconfirmed']);
    expect(storedPointer(store).latestBuildId).toBe('competing-3');
  });
  it('fails rollback when authoritative readback after CAS does not match the target', async () => {
    const { store } = await published();
    const put = store.put.bind(store), outcomes: string[] = [];
    store.put = async (...args) => {
      await put(...args);
      if (args[0] === POINTER) {
        const pointer = storedPointer(store) as ModelPointer;
        const competing = { ...pointer.retained[0]!, buildId: 'superseded', manifestKey: 'builds/gfs/superseded/manifest.json' };
        const bytes = Buffer.from(JSON.stringify({ ...pointer, latestBuildId: 'superseded', retained: [competing, ...pointer.retained] }));
        store.objects.set(POINTER, { bytes, etag: '"superseded"', lastModified: new Date(now) });
      }
    };
    await expect(rollback(store, 'gfs', id, authority, now, { onPointerOutcome: outcome => outcomes.push(outcome) })).rejects.toThrow('Rollback pointer readback mismatch');
    expect(outcomes).toEqual(['unconfirmed']);
  });
  it('refuses rollback CAS retry when concurrent update removes the target from retained history', async () => {
    const { store } = await published();
    let pointerPuts = 0;
    store.beforePut = key => {
      if (key !== POINTER) return;
      pointerPuts++;
      const pointer = storedPointer(store) as ModelPointer;
      const replacement = { ...pointer.retained[0]!, buildId: 'replacement', manifestKey: 'builds/gfs/replacement/manifest.json' };
      const bytes = Buffer.from(JSON.stringify({ ...pointer, latestBuildId: 'replacement', retained: [replacement] }));
      store.objects.set(POINTER, { bytes, etag: '"removed-target"', lastModified: new Date(now) });
    };
    await expect(rollback(store, 'gfs', id, authority, now)).rejects.toThrow('not retained');
    expect(pointerPuts).toBe(1);
  });
  it.each(['missing', 'corrupt', 'missing key', 'missing hash', 'wrong key', 'invalid hash', 'wrong cycle', 'wrong model', 'wrong build', 'wrong schema'])('does not change latest when rollback provenance is %s', async defect => {
    const { manifest, store } = await published();
    const provenanceKey = manifest.source.provenanceKey as string;
    if (defect === 'missing') store.objects.delete(provenanceKey);
    else if (defect === 'corrupt') store.objects.get(provenanceKey)!.bytes = Buffer.from('corrupt receipt');
    else {
      if (defect === 'missing key') Reflect.deleteProperty(manifest.source, 'provenanceKey');
      if (defect === 'missing hash') Reflect.deleteProperty(manifest.source, 'provenanceSha256');
      if (defect === 'wrong key') manifest.source.provenanceKey = 'builds/gfs/another/provenance.json';
      if (defect === 'invalid hash') manifest.source.provenanceSha256 = 'invalid';
      if (['wrong cycle', 'wrong model', 'wrong build', 'wrong schema'].includes(defect)) {
        const existing = JSON.parse(Buffer.from(store.objects.get(provenanceKey)!.bytes).toString());
        const receipt = Buffer.from(JSON.stringify({ ...existing, version: defect === 'wrong schema' ? 99 : 2, model: defect === 'wrong model' ? 'hrrr' : manifest.model, buildId: defect === 'wrong build' ? 'another' : manifest.buildId, cycle: defect === 'wrong cycle' ? '2026-10-29T00:00:00.000Z' : manifest.cycle }));
        store.objects.get(provenanceKey)!.bytes = receipt;
        manifest.source.provenanceSha256 = sha256(receipt);
      }
      store.objects.get(MANIFEST)!.bytes = Buffer.from(JSON.stringify(manifest));
    }
    const pointerObject = store.objects.get(POINTER)!;
    const pointer = JSON.parse(Buffer.from(pointerObject.bytes).toString()) as ModelPointer;
    pointer.retained.push({ ...pointer.retained[0], buildId: 'current', manifestKey: 'current' });
    pointer.latestBuildId = 'current';
    pointerObject.bytes = Buffer.from(JSON.stringify(pointer));
    const before = pointerObject.bytes.slice();
    const writes: string[] = [];
    store.beforePut = key => { writes.push(key); };
    await expect(rollback(store, 'gfs', id, authority, now)).rejects.toThrow(/provenance|version/i);
    expect(writes).toEqual([]);
    expect(store.objects.get(POINTER)!.bytes).toEqual(before);
  });
  it('rejects older and same-cycle replacement without intent', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const pointer: ModelPointer = { version: 1, model: 'gfs', latestBuildId: 'existing', retained: [{ buildId: 'existing', manifestKey: 'existing', cycle: manifest.cycle, expiresAt: manifest.expiresAt }] };
    await store.put(POINTER, Buffer.from(JSON.stringify(pointer)), { ifNoneMatch: '*' });
    await expect(publish(store, root, manifest, at)).rejects.toThrow('Same-cycle');
    pointer.retained[0].cycle = '2026-10-30T06:00:00.000Z';
    store.objects.delete(POINTER);
    await store.put(POINTER, Buffer.from(JSON.stringify(pointer)), { ifNoneMatch: '*' });
    await expect(publish(store, root, manifest, { ...at, allowSameCycle: true })).rejects.toThrow('Older cycle');
  });
  it('admits a same-cycle replacement only with explicit intent', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const pointer: ModelPointer = { version: 1, model: 'gfs', latestBuildId: 'existing', retained: [{ buildId: 'existing', manifestKey: 'existing', cycle: manifest.cycle, expiresAt: manifest.expiresAt }] };
    await store.put(POINTER, Buffer.from(JSON.stringify(pointer)), { ifNoneMatch: '*' });
    await publish(store, root, manifest, { ...at, allowSameCycle: true });
    const result = await readPointer(store);
    expect(result.latestBuildId).toBe(id);
    expect(result.retained).toHaveLength(2);
  });
  it('does not allow a rollback to bypass the highest retained cycle', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const pointer: ModelPointer = { version: 1, model: 'gfs', latestBuildId: 'older', retained: [{ buildId: 'older', manifestKey: 'older', cycle: '2026-10-29T18:00:00.000Z', expiresAt: manifest.expiresAt }, { buildId: 'newer', manifestKey: 'newer', cycle: '2026-10-30T06:00:00.000Z', expiresAt: manifest.expiresAt }] };
    await store.put(POINTER, Buffer.from(JSON.stringify(pointer)), { ifNoneMatch: '*' });
    await expect(publish(store, root, manifest, at)).rejects.toThrow('Older cycle');
  });
  it('refuses a missing local artifact and does not commit', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    await rm(localPath(root, manifest.surfaces[0].samples.shards[0]!.key));
    await expect(publish(store, root, manifest, at)).rejects.toThrow();
    expect(await store.get(POINTER)).toBeNull();
  });
  it('checks the six-hour deadline again before committing the pointer', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    let clock = now;
    store.beforePut = key => { if (key.endsWith('/manifest.json')) clock = buildIdTime(id) + 6 * 3600000 + 1; };
    await expect(publish(store, root, manifest, { authority, now: () => clock })).rejects.toThrow('lifetime');
    expect(await store.get(POINTER)).toBeNull();
  });
  it('refuses to evict an unexpired retained build when full', async () => {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const retained = Array.from({ length: 256 }, (_, i) => ({ buildId: `existing-${i}`, manifestKey: `existing-${i}`, cycle: '2026-10-29T18:00:00.000Z', expiresAt: manifest.expiresAt }));
    await store.put(POINTER, Buffer.from(JSON.stringify({ version: 1, model: 'gfs', latestBuildId: retained[0].buildId, retained })), { ifNoneMatch: '*' });
    await expect(publish(store, root, manifest, at)).rejects.toThrow('limit');
    expect(store.objects.size).toBe(1);
  });
  it('protects a stale build prefix containing a recently modified object', async () => {
    const { store } = await published();
    const stale = '20261020T000000Z-12345678-1234-4234-8234-123456789abc';
    await store.put(`builds/gfs/${stale}/old`, Buffer.from('x'), { ifNoneMatch: '*' });
    await store.put(`builds/gfs/${stale}/new`, Buffer.from('x'), { ifNoneMatch: '*' });
    store.objects.get(`builds/gfs/${stale}/old`)!.lastModified = new Date(now - (RETENTION_DAYS + 1) * 86400000);
    store.objects.get(`builds/gfs/${stale}/new`)!.lastModified = new Date(now - 1000);
    expect(await cleanup(store, 'gfs', authority, now)).toBe(0);
  });

  it('waits for the newest orphan object to pass retention before deleting a locked build prefix', async () => {
    const { store } = await published();
    const prefix = 'builds/gfs/20261020T000000Z-12345678-1234-4234-8234-123456789abc';
    const retention = RETENTION_DAYS * 86400000;
    for (const name of ['old', 'last']) {
      const key = `${prefix}/${name}`;
      await store.put(key, Buffer.from(name), { ifNoneMatch: '*' });
      store.objects.get(key)!.lastModified = new Date(now - retention - 86400000);
    }
    const last = store.objects.get(`${prefix}/last`)!;
    const remove = store.delete.bind(store);
    store.delete = vi.fn(async (keys: string[]) => {
      if (keys.some(key => store.objects.get(key)!.lastModified!.getTime() > now - retention)) throw new Error('ObjectLockedByBucketPolicy');
      await remove(keys);
    });
    for (const age of [86400000 + 1, retention - 1]) {
      last.lastModified = new Date(now - age);
      expect(await cleanup(store, 'gfs', authority, now)).toBe(0);
      expect(store.delete).not.toHaveBeenCalled();
      expect(store.objects.has(`${prefix}/old`)).toBe(true);
      expect(store.objects.has(`${prefix}/last`)).toBe(true);
    }
    last.lastModified = new Date(now - retention - 1);
    expect(await cleanup(store, 'gfs', authority, now)).toBe(2);
    expect(store.delete).toHaveBeenCalledOnce();
    expect(store.objects.has(`${prefix}/old`)).toBe(false);
    expect(store.objects.has(`${prefix}/last`)).toBe(false);
  });
});


it('refuses unservable provenance bytes or structure before committing a manifest or pointer', async () => {
  for (const receipt of [{ padding: 'x'.repeat(MAX_PROVENANCE_BYTES) }, { fields: Array(513).fill(0) }]) {
    const { root, manifest } = await fixture(), store = new MemoryStorage();
    const bytes = Buffer.from(JSON.stringify({ version: 2, model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle, frames: [receipt] }));
    await writeFile(localPath(root, manifest.source.provenanceKey), bytes);
    manifest.source.provenanceSha256 = sha256(bytes);
    await expect(publish(store, root, manifest, at)).rejects.toThrow(/budget|limit|large/);
    expect(store.objects.has(`builds/gfs/${manifest.buildId}/manifest.json`)).toBe(false);
    expect(store.objects.has(POINTER)).toBe(false);
  }
});


it('reports protected and orphan costs without treating missing object sizes as zero', async () => {
  const { store } = await published();
  const protectedObjects = await store.list('builds/gfs/');
  const protectedBytes = protectedObjects.reduce((sum, item) => sum + item.size!, 0);
  const stale = '20261020T000000Z-12345678-1234-4234-8234-123456789abc', fresh = '20261030T053000Z-12345678-1234-4234-8234-123456789abc';
  for (const [key, bytes] of [[`builds/gfs/${stale}/_control/plan.json`, 'abc'], [`builds/gfs/${stale}/unknown`, 'four'], [`builds/gfs/${fresh}/part`, 'fresh']]) {
    await store.put(key, Buffer.from(bytes), { ifNoneMatch: '*' });
    if (key.includes(stale)) store.objects.get(key)!.lastModified = new Date(now - (RETENTION_DAYS + 1) * 86400000);
  }
  const list = store.list.bind(store);
  store.list = async prefix => (await list(prefix)).map(item => item.key.endsWith('/unknown') ? { key: item.key, lastModified: item.lastModified } : item);
  let summary: CleanupSummary | undefined;
  expect(await cleanup(store, 'gfs', authority, now, report => { summary = report; })).toBe(2);
  expect(summary).toMatchObject({ status: 'complete', prefix: 'builds/gfs/',
    listed: { objects: protectedObjects.length + 3, knownBytes: protectedBytes + 8, unknownSizeObjects: 1 },
    protected: { objects: protectedObjects.length, knownBytes: protectedBytes, unknownSizeObjects: 0 },
    unreferenced: { objects: 3, knownBytes: 8, unknownSizeObjects: 1 },
    eligible: { objects: 2, knownBytes: 3, unknownSizeObjects: 1 },
    deleted: { objects: 2, knownBytes: 3, unknownSizeObjects: 1 }
  });
  expect(await store.get(`builds/gfs/${fresh}/part`)).not.toBeNull();
  expect(await store.get(`builds/gfs/${stale}/_control/plan.json`)).toBeNull();
});

it('reports unknown deletion progress after partial provider failure and unknown costs after listing failure', async () => {
  const { store } = await published();
  const stale = '20261020T000000Z-12345678-1234-4234-8234-123456789abc';
  for (const name of ['one', 'two']) { const key = `builds/gfs/${stale}/${name}`; await store.put(key, Buffer.from('x'), { ifNoneMatch: '*' }); store.objects.get(key)!.lastModified = new Date(now - (RETENTION_DAYS + 1) * 86400000); }
  const remove = store.delete.bind(store);
  store.delete = async keys => { await remove(keys.slice(0, 1)); throw new Error('partial provider failure'); };
  let summary: CleanupSummary | undefined;
  await expect(cleanup(store, 'gfs', authority, now, report => { summary = report; })).rejects.toThrow('partial provider');
  expect(summary).toMatchObject({ status: 'failed', eligible: { objects: 2, knownBytes: 2 }, deleted: null });
  store.list = async () => { throw new Error('listing unavailable'); };
  await expect(cleanup(store, 'gfs', authority, now, report => { summary = report; })).rejects.toThrow('listing unavailable');
  expect(summary).toMatchObject({ status: 'failed', listed: null, protected: null, unreferenced: null, eligible: null, deleted: { objects: 0, knownBytes: 0, unknownSizeObjects: 0 } });
});

it('cancels rollback verification before any pointer write', async () => {
  const { root, manifest } = await fixture(), store = new MemoryStorage(), controller = new AbortController();
  await publish(store, root, manifest, at);
  const before = store.objects.get(POINTER)!.bytes.slice(), get = store.get.bind(store), outcomes: string[] = [];
  store.get = async (...args) => { const result = await get(...args); if (args[0].endsWith('/tiles.bin')) controller.abort(new Error('cancel verification')); return result; };
  const put = vi.spyOn(store, 'put');
  await expect(rollback(store, 'gfs', id, authority, now, { signal: controller.signal, onPointerOutcome: outcome => outcomes.push(outcome) })).rejects.toThrow('cancel verification');
  expect(put).not.toHaveBeenCalled(); expect(outcomes).toEqual([]);
  expect(store.objects.get(POINTER)!.bytes).toEqual(before);
});
it.each([false, true])('confirms rollback committed during cancellation, including lost response=%s', async lostResponse => {
  const { root, manifest } = await fixture(), store = new MemoryStorage(), controller = new AbortController(), outcomes: string[] = [];
  await publish(store, root, manifest, at);
  const put = store.put.bind(store);
  store.put = async (...args) => { await put(...args); controller.abort(new Error('cancel after CAS')); if (lostResponse) throw new Error('lost CAS response'); };
  await expect(rollback(store, 'gfs', id, authority, now, { signal: controller.signal, onPointerOutcome: outcome => outcomes.push(outcome) })).resolves.toBeUndefined();
  expect(outcomes).toEqual(['unconfirmed', 'confirmed']);
});
it('keeps rollback unconfirmed when CAS response and authoritative reconciliation both fail', async () => {
  const { root, manifest } = await fixture(), store = new MemoryStorage(), controller = new AbortController(), outcomes: string[] = [];
  await publish(store, root, manifest, at);
  const put = store.put.bind(store), get = store.get.bind(store); let attempted = false;
  store.put = async (...args) => { await put(...args); attempted = true; controller.abort(); throw new Error('lost CAS response'); };
  store.get = async (...args) => { if (attempted && args[0] === POINTER) throw new Error('authority unavailable'); return get(...args); };
  await expect(rollback(store, 'gfs', id, authority, now, { signal: controller.signal, onPointerOutcome: outcome => outcomes.push(outcome) })).rejects.toThrow('authority unavailable');
  expect(outcomes).toEqual(['unconfirmed']);
});
it('cancels cleanup after listing without deleting objects', async () => {
  const { root, manifest } = await fixture(), store = new MemoryStorage(), controller = new AbortController();
  await publish(store, root, manifest, at);
  const list = store.list.bind(store), deleted = vi.spyOn(store, 'delete'); let summary: CleanupSummary | undefined;
  store.list = async (...args) => { const result = await list(...args); controller.abort(new Error('cancel listing')); return result; };
  await expect(cleanup(store, 'gfs', authority, now, value => { summary = value; }, controller.signal)).rejects.toThrow('cancel listing');
  expect(deleted).not.toHaveBeenCalled(); expect(summary).toMatchObject({ status: 'failed', deleted: { objects: 0 } });
});

it('cleans bounded build inventories beyond 100,000 total objects while protecting refreshed retention', async () => {
  const { manifest, store } = await published();
  const paged: ObjectStorage = store, prefix = 'builds/gfs/', stale = new Date(now - (RETENTION_DAYS + 1) * 86400000);
  const oldIds = [20, 21, 22].map(day => `202610${day}T000000Z-12345678-1234-4234-8234-123456789abc`);
  paged.listBuilds = async function* () {
    for (const buildId of [manifest.buildId, ...oldIds]) {
      if (buildId === oldIds[1]) {
        const pointer = storedPointer(store);
        pointer.retained.push({ ...pointer.retained[0], buildId, manifestKey: `${prefix}${buildId}/manifest.json` });
        await store.put(POINTER, Buffer.from(JSON.stringify(pointer)), {});
      }
      yield Array.from({ length: 60_000 }, (_, i) => ({ key: `${prefix}${buildId}/map-data/${i}.bin`, size: 1,
        lastModified: buildId === oldIds[0] && i === 59_999 ? new Date(now - 1) : stale }));
    }
  };
  const list = vi.spyOn(store, 'list'), remove = vi.spyOn(store, 'delete');
  let summary: CleanupSummary | undefined;
  expect(await cleanup(paged, 'gfs', authority, now, value => { summary = value; })).toBe(60_000);
  expect(list).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledOnce();
  expect(remove.mock.calls[0][0]).toHaveLength(60_000);
  expect(remove.mock.calls[0][0].every(key => key.startsWith(`${prefix}${oldIds[2]}/`))).toBe(true);
  expect(summary).toMatchObject({ status: 'complete', listed: { objects: 240_000, knownBytes: 240_000 },
    protected: { objects: 120_000 }, unreferenced: { objects: 120_000 }, eligible: { objects: 60_000 }, deleted: { objects: 60_000 } });
});

it('retains completed deletion progress when a later build listing fails', async () => {
  const { store } = await published();
  const paged: ObjectStorage = store;
  paged.listBuilds = async function* () {
    yield [{ key: 'builds/gfs/20261020T000000Z-12345678-1234-4234-8234-123456789abc/data', size: 3,
      lastModified: new Date(now - (RETENTION_DAYS + 1) * 86400000) }];
    throw new Error('later listing failed');
  };
  let summary: CleanupSummary | undefined;
  await expect(cleanup(paged, 'gfs', authority, now, value => { summary = value; })).rejects.toThrow('later listing failed');
  expect(summary).toMatchObject({ status: 'failed', listed: { objects: 1 }, eligible: { objects: 1 }, deleted: { objects: 1, knownBytes: 3 } });
});

it('keeps bare build-name objects outside streamed build-prefix deletion', async () => {
  const { store } = await published();
  const paged: ObjectStorage = store, key = 'builds/gfs/20261020T000000Z-12345678-1234-4234-8234-123456789abc';
  paged.listBuilds = async function* () {
    yield [{ key, lastModified: new Date(now - (RETENTION_DAYS + 1) * 86400000) }];
    yield [{ key: `${key}/recent`, lastModified: new Date(now - 1) }];
  };
  const remove = vi.spyOn(store, 'delete');
  expect(await cleanup(paged, 'gfs', authority, now)).toBe(0);
  expect(remove).not.toHaveBeenCalled();
});

it('reconciles absent retained manifests before cleanup without evicting the current build', async () => {
  const { store, manifest } = await published();
  const original = JSON.parse(Buffer.from(store.objects.get(POINTER)!.bytes).toString()) as ModelPointer;
  const absent = { ...original.retained[0], buildId: 'missing', manifestKey: 'builds/gfs/missing/manifest.json' };
  await store.put(POINTER, Buffer.from(JSON.stringify({ ...original, retained: [...original.retained, absent] })), { ifMatch: store.objects.get(POINTER)!.etag });
  await cleanup(store, 'gfs', authority, now);
  const current = JSON.parse(Buffer.from(store.objects.get(POINTER)!.bytes).toString()) as ModelPointer;
  expect(current.retained).toEqual(original.retained);
  expect(current.latestBuildId).toBe(manifest.buildId);
});

it('preserves the pointer on transient manifest errors and refuses cleanup of a missing latest', async () => {
  const { store, manifest } = await published();
  const original = Buffer.from(store.objects.get(POINTER)!.bytes).toString(), head = store.head.bind(store);
  store.head = async () => { throw new Error('temporary head failure'); };
  await expect(cleanup(store, 'gfs', authority, now)).rejects.toThrow('temporary head failure');
  expect(Buffer.from(store.objects.get(POINTER)!.bytes).toString()).toBe(original);
  store.head = head;
  store.objects.delete(`builds/gfs/${manifest.buildId}/manifest.json`);
  await expect(cleanup(store, 'gfs', authority, now)).rejects.toThrow('Latest manifest missing');
  expect(Buffer.from(store.objects.get(POINTER)!.bytes).toString()).toBe(original);
});

it('records monotonic pointer activations across publish, alreadyRetained resume, and rollback CAS retry', async () => {
  const { store, root, manifest } = await published();
  const afterFirst = await readPointer(store) as ModelPointer & { epoch?: number; nextSeq?: number; activations?: Array<{ seq: number; kind: string; buildId: string }> };
  expect(afterFirst.epoch).toBe(1);
  expect(afterFirst.nextSeq).toBe(2);
  expect(afterFirst.activations).toHaveLength(1);
  expect(afterFirst.activations?.[0]).toMatchObject({ seq: 1, kind: 'publish', buildId: manifest.buildId });

  // Resuming an alreadyRetained build must not allocate a duplicate seq.
  let resumedSeq: number | undefined;
  await publish(store, root, manifest, { ...at, onActivation(recorded) { resumedSeq = recorded.activation.seq; } });
  const afterResume = await readPointer(store) as typeof afterFirst;
  expect(resumedSeq).toBe(1);
  expect(afterResume.nextSeq).toBe(2);
  expect(afterResume.activations).toHaveLength(1);

  // Inject a competing CAS write advancing nextSeq to 4 before rollback attempt 1; attempt 2 must allocate seq=4.
  let injected = false;
  store.beforePut = key => {
    if (key !== POINTER || injected) return;
    injected = true;
    const current = JSON.parse(Buffer.from(store.objects.get(POINTER)!.bytes).toString()) as typeof afterFirst;
    const bumped = { ...current, nextSeq: 4, activations: [{ seq: 3, kind: 'publish', buildId: manifest.buildId, cycle: manifest.cycle, intentAt: new Date(now + 1000).toISOString() }, ...(current.activations ?? [])] };
    store.objects.set(POINTER, { bytes: Buffer.from(JSON.stringify(bumped)), etag: 'concurrent-etag', lastModified: new Date(now + 1000) });
  };
  let rollbackSeq: number | undefined;
  await rollback(store, 'gfs', manifest.buildId, authority, now + 2000, { onActivation(recorded) { rollbackSeq = recorded.activation.seq; } });
  const afterRollback = await readPointer(store) as typeof afterFirst;
  expect(rollbackSeq).toBe(4);
  expect(afterRollback.nextSeq).toBe(5);
  expect(afterRollback.activations?.[0]).toMatchObject({ seq: 4, kind: 'rollback', buildId: manifest.buildId });
});

it('records displaced previousBuildId on rollback and supersedes it on the next publish', async () => {
  const { store, root, manifest } = await published();
  const displacedId = '20261030T070000Z-12345678-1234-4234-8234-12345678900c';
  const current = await readPointer(store) as ModelPointer & { epoch?: number; nextSeq?: number; activations?: Array<{ seq: number; kind: string; buildId: string; cycle: string; intentAt: string; previousBuildId?: string }> };
  const withDisplaced = {
    ...current,
    latestBuildId: displacedId,
    retained: [...current.retained, { buildId: displacedId, manifestKey: `builds/gfs/${displacedId}/manifest.json`, cycle: manifest.cycle, expiresAt: manifest.expiresAt }],
    nextSeq: 3,
    activations: [{ seq: 2, kind: 'publish', buildId: displacedId, cycle: manifest.cycle, intentAt: new Date(now + 1000).toISOString(), previousBuildId: manifest.buildId }, ...(current.activations ?? [])]
  };
  store.objects.set(POINTER, { bytes: Buffer.from(JSON.stringify(withDisplaced)), etag: '"displaced-etag"', lastModified: new Date(now + 1000) });

  await rollback(store, 'gfs', manifest.buildId, authority, now + 2000);
  const afterRollback = await readPointer(store) as typeof current;
  expect(afterRollback.latestBuildId).toBe(manifest.buildId);
  expect(afterRollback.activations?.[0]).toMatchObject({ seq: 3, kind: 'rollback', buildId: manifest.buildId, previousBuildId: displacedId });

  // A subsequent publish over a rolled-back pointer records kind: 'publish' at the head of activations.
  const olderId = '20261030T050000Z-12345678-1234-4234-8234-12345678900a';
  const freshStore = new MemoryStorage();
  const rolledBackPointer = {
    version: 1, model: 'gfs', latestBuildId: olderId,
    retained: [{ buildId: olderId, manifestKey: `builds/gfs/${olderId}/manifest.json`, cycle: manifest.cycle, expiresAt: manifest.expiresAt }],
    epoch: 1, nextSeq: 3,
    activations: [{ seq: 2, kind: 'rollback', buildId: olderId, cycle: manifest.cycle, intentAt: new Date(now - 1000).toISOString(), previousBuildId: displacedId }]
  };
  await freshStore.put(POINTER, Buffer.from(JSON.stringify(rolledBackPointer)), { ifNoneMatch: '*' });
  await publish(freshStore, root, manifest, { ...at, allowSameCycle: true });
  const afterPublish = await readPointer(freshStore) as typeof current;
  expect(afterPublish.latestBuildId).toBe(manifest.buildId);
  expect(afterPublish.activations?.[0]).toMatchObject({ seq: 3, kind: 'publish', buildId: manifest.buildId, previousBuildId: olderId });
});

it('rejects independent digest and byte-length mapData conflicts on publish and rollback while preserving legacy manifests', async () => {
  const { root, manifest: base } = await fixture();
  const product = getProduct('gfs')!;
  const native = base.surfaces[0]!, grid = native.grid;
  const fineCoverage = await writeNativeCoverage(root, { grid, bounds: product.bounds, output: Uint8Array.of(7), halo: Uint8Array.of(0), tiles: Uint8Array.of(1), maxZoom: 0 }, { ...product, coverageId: product.coverageId, grid });
  const prefix = `builds/gfs/${id}`;
  const fineLayers = ['usable-lift-msl'] as const;
  const fineSamplesKey = `${prefix}/surfaces/fine/samples/g0-b0.bin`;
  const fineSamples = Buffer.alloc(3 * base.frames.length * 5);
  await mkdir(dirname(localPath(root, fineSamplesKey)), { recursive: true });
  await writeFile(localPath(root, fineSamplesKey), fineSamples);

  const cells = fineCoverage.mask.coverage.offsets[fineCoverage.mask.coverage.blockIds.length]!;
  const dataId = '1'.repeat(64), gridHash = sha256(Buffer.from(canonicalGridJson(grid)));
  const terrainPrefix = `terrain/prepared/${sha256(Buffer.from(JSON.stringify({ dataId, gridHash, method: PREPARED_TERRAIN_METHOD, coverageHash: fineCoverage.hash, layoutVersion: 1, oceanCoverage: 'verified', sourceIntegrity: 'sha256-before-sampling-v1' })))}`;
  const elevKey = `${terrainPrefix}/elevation-0.f32`, validKey = `${terrainPrefix}/valid-0.u8`, terrainKey = `${terrainPrefix}/manifest.json`;
  const elevBytes = Buffer.alloc(cells * 4), validBytes = Buffer.alloc(cells, 1);
  const terrainDescriptor = Buffer.from(JSON.stringify({
    version: 2, dataId, method: PREPARED_TERRAIN_METHOD, grid, gridHash, coverageHash: fineCoverage.hash, layoutVersion: 1,
    oceanCoverage: 'verified', sourceIntegrity: 'sha256-before-sampling-v1', cells,
    source: { id: 'copernicus-glo90-2021', release: '2021', units: 'm', verticalDatum: 'EGM2008', surface: 'DSM', horizontalCrs: 'EPSG:4326' },
    files: {
      elevationM: [{ key: elevKey, bytes: elevBytes.length, sha256: sha256(elevBytes) }],
      valid: [{ key: validKey, bytes: validBytes.length, sha256: sha256(validBytes) }]
    }
  }));
  for (const [k, b] of [[elevKey, elevBytes], [validKey, validBytes], [terrainKey, terrainDescriptor]] as const) {
    await mkdir(dirname(localPath(root, k)), { recursive: true });
    await writeFile(localPath(root, k), b);
  }

  const windLay = windLayout(grid.width, grid.height, 16, 1), fineLay = windLayout(grid.width, grid.height, WIND_FINE_TILE_SIZE);
  const liftStrides = liftOverviewStrides(grid);
  const writeWind = async (key: string, data: Uint8Array) => {
    await mkdir(dirname(localPath(root, key)), { recursive: true });
    await writeFile(localPath(root, key), data);
    return { bytes: data.byteLength, sha256: sha256(data) };
  };
  const frameRefs = [];
  for (const frame of base.frames) {
    const dir = `${prefix}/map-data/${frame.id}`;
    const wChunk = new Uint8Array(windLay.chunkBytes), wIdx = Buffer.from(sha256(wChunk), 'hex');
    const fChunk = new Uint8Array(fineLay.chunkBytes), fIdx = Buffer.from(sha256(fChunk), 'hex');
    const wBinRef = await writeWind(`${dir}/wind-0.bin`, wChunk), wIdxRef = await writeWind(`${dir}/wind-0.idx`, wIdx);
    const fBinRef = await writeWind(`${dir}/fine-0.bin`, fChunk), fIdxRef = await writeWind(`${dir}/fine-0.idx`, fIdx);
    const lift = [];
    for (const stride of liftStrides) {
      const { total, chunkBytes } = liftOverviewLayout(grid, stride);
      const lBin = new Uint8Array(total * chunkBytes), lIdx = new Uint8Array(total * 32);
      for (let i = 0; i < total; i++) lIdx.set(Buffer.from(sha256(lBin.subarray(i * chunkBytes, (i + 1) * chunkBytes)), 'hex'), i * 32);
      const lBinRef = await writeWind(`${dir}/lift-${stride}-0.bin`, lBin), lIdxRef = await writeWind(`${dir}/lift-${stride}-0.idx`, lIdx);
      lift.push({ stride, shards: [{ ...lBinRef, indexSha256: lIdxRef.sha256, count: total }] });
    }
    const desc = Buffer.from(JSON.stringify({
      version: 5, frame: frame.id, levels: 1, tileSize: 16, fineTileSize: WIND_FINE_TILE_SIZE,
      wind: [{ ...wBinRef, indexSha256: wIdxRef.sha256, count: windLay.count }],
      fine: [{ ...fBinRef, indexSha256: fIdxRef.sha256, count: fineLay.count }],
      lift
    }));
    const descRef = await writeWind(`${dir}.json`, desc);
    frameRefs.push({ id: frame.id, ...descRef });
  }
  const mapRoot = Buffer.from(JSON.stringify({ version: 1, model: 'gfs', buildId: id, frames: frameRefs }));
  const mapDataRef = await writeWind(`${prefix}/map-data.json`, mapRoot);

  const fineDesc = createWholeDomainDescriptors({ ...product, grid, layers: INDEXED_PRODUCT.layers });
  const descriptors = {
    ...base.descriptors,
    layers: { ...base.descriptors.layers, 'usable-lift-msl': { ...fineDesc.layers['usable-lift-msl']!, delivery: 'samples-only' as const } },
    methods: { ...base.descriptors.methods, [fineDesc.layers['usable-lift-msl']!.methodId]: fineDesc.methods[fineDesc.layers['usable-lift-msl']!.methodId]! }
  };
  const terrainRef = { dataId, key: terrainKey, sha256: sha256(terrainDescriptor), verticalDatum: 'EGM2008', surface: 'DSM', gridHash, coverageHash: fineCoverage.hash, layoutVersion: 1 as const };
  const manifest: ManifestV5 = {
    ...base,
    descriptors,
    layers: ['precip-rate', 'usable-lift-msl'],
    method: { ...base.method, id: `${base.descriptors.layers['precip-rate']!.methodId}+${fineDesc.layers['usable-lift-msl']!.methodId}` },
    source: { ...base.source, terrain: { dataId, key: terrainKey, sha256: terrainRef.sha256, arrayBytes: cells * PREPARED_TERRAIN_CELL_BYTES } },
    tool: { ...base.tool, terrainMethod: terrainColumnMethodForProduct(product).id, terrainClearance: TERRAIN_CLEARANCE_METHOD.id },
    surfaces: [
      native,
      {
        id: 'fine', kind: 'fine', grid, gridHash, layers: [...fineLayers],
        coverage: { id: product.coverageId, hash: fineCoverage.hash, maskKey: `coverage/${fineCoverage.hash}/manifest.json`, maxZoom: 0, gridHash },
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', blockCount: 1, storedCells: 3,
          channelCount: base.frames.length, coverageHash: fineCoverage.hash,
          shards: [{ group: 0, firstFrame: 0, frameCount: base.frames.length, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 3, bytes: fineSamples.length, key: fineSamplesKey, sha256: sha256(fineSamples) }]
        },
        terrain: terrainRef
      }
    ],
    mapData: mapDataRef
  };

  // Publish rejects independent digest and byte-length conflicts between manifest.mapData and local map-data.json.
  for (const bad of [{ ...mapDataRef, sha256: 'f'.repeat(64) }, { ...mapDataRef, bytes: mapDataRef.bytes + 1 }]) {
    await expect(publish(new MemoryStorage(), root, { ...manifest, mapData: bad }, { ...at, publishNumericWind: true }))
      .rejects.toThrow('Manifest numeric wind identity mismatch');
  }

  // Matching publish succeeds.
  const store = new MemoryStorage();
  await publish(store, root, manifest, { ...at, publishNumericWind: true });

  // Resume publish rejects independent retained.mapData digest and byte-length conflicts.
  const committedPtr = storedPointer(store);
  for (const bad of [{ ...mapDataRef, sha256: 'f'.repeat(64) }, { ...mapDataRef, bytes: mapDataRef.bytes + 1 }]) {
    const mutated = structuredClone(committedPtr);
    mutated.retained[0].mapData = bad;
    store.objects.set(POINTER, { bytes: Buffer.from(JSON.stringify(mutated)), etag: '"mutated"', lastModified: new Date(now) });
    await expect(publish(store, root, manifest, { ...at, publishNumericWind: true }))
      .rejects.toThrow('Retained numeric wind identity mismatch');
    // Rollback rejects independent retained.mapData digest and byte-length conflicts as well.
    await expect(rollback(store, 'gfs', id, authority, now)).rejects.toThrow('Rollback wind identity mismatch');
  }

  // Restore matching pointer: rollback succeeds.
  store.objects.set(POINTER, { bytes: Buffer.from(JSON.stringify(committedPtr)), etag: '"restored"', lastModified: new Date(now) });
  await expect(rollback(store, 'gfs', id, authority, now)).resolves.toBeUndefined();

  // Legacy manifest without mapData (retained entry still carries mapData): rollback preserves legacy behavior.
  const legacyManifest = { ...manifest, mapData: undefined };
  store.objects.set(MANIFEST, { bytes: Buffer.from(JSON.stringify(legacyManifest)), etag: '"legacy"', lastModified: new Date(now) });
  await expect(rollback(store, 'gfs', id, authority, now)).resolves.toBeUndefined();
});

describe('concurrent rollback verification', () => {
  /** Builds a published fixture with `frameCount` frames and `shardCount` sample shards. */
  async function largePublished(frameCount = 12, shardCount = 6) {
    const root = await temp.dir('av-rollback-concurrent-');
    const bytes = Buffer.from('test artifact contents long enough to exercise a 32-byte tail range'.padEnd(120, '.'));
    const hash = sha256(bytes), prefix = `builds/gfs/${id}`, cycle = '2026-10-30T00:00:00.000Z';
    const validAt = (hour: number) => new Date(Date.parse(cycle) + hour * 3600000).toISOString();
    const frames = Array.from({ length: frameCount }, (_, i) => {
      const hour = (i + 1) * 3, end = validAt(hour);
      return { id: `f${String(hour).padStart(3, '0')}`, validTime: end, intervalStart: validAt(hour - 3), intervalEnd: end };
    });
    const layers = ['precip-rate'] as const, grid = { kind: 'regular-latlon' as const, width: 3, height: 1, earthRadiusM: 6371229,
      lat0: 0, lon0: 0, dx: 1, dy: -1, wrapLongitude: false };
    const product = { ...INDEXED_PRODUCT, grid, layers: [...layers] };
    const coverage = await writeNativeCoverage(root, { grid, bounds: product.bounds, output: Uint8Array.of(7), halo: Uint8Array.of(0), tiles: Uint8Array.of(1), maxZoom: 0 }, product);
    const { gridHash } = coverage.descriptor;
    const current = createWholeDomainDescriptors({ ...product, layers: INDEXED_PRODUCT.layers });
    const { delivery: _delivery, ...rain } = current.layers['precip-rate']!;
    const descriptors = { ...current, layers: { ...current.layers, 'precip-rate': { ...rain, palette: 'lift' as const } } };
    const artifacts = frames.map(frame => ({ layer: layers[0], frame: frame.id, tilesKey: `${prefix}/${layers[0]}/${frame.id}.pmtiles`, tilesSha256: hash }));
    const framesPerGroup = frameCount / shardCount;
    const shardBytes = Buffer.alloc(3 * framesPerGroup * layers.length * 5, 1), shardHash = sha256(shardBytes);
    const shards = Array.from({ length: shardCount }, (_, group) => {
      const key = `${prefix}/surfaces/native/samples/g${group}-b0.bin`;
      return { group, firstFrame: group * framesPerGroup, frameCount: framesPerGroup, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 3, bytes: shardBytes.byteLength, key, sha256: shardHash };
    });
    const provenanceFrames = await Promise.all(frames.map(async frame => {
      const hour = Number(frame.id.slice(1)), key = `${prefix}/provenance/${frame.id}.json`;
      const window = { start: frame.intervalStart, end: frame.intervalEnd };
      const chunk = Buffer.from(JSON.stringify({ version: 1, model: 'gfs', buildId: id, cycle, frame, hour,
        intervals: { profileTime: frame.validTime, fluxWindow: window, precipitationWindow: window }, receipt: {} }));
      const path = localPath(root, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, chunk);
      return { frame: frame.id, hour, key, bytes: chunk.byteLength, sha256: sha256(chunk) };
    }));
    for (const key of artifacts.map(a => a.tilesKey)) {
      const path = localPath(root, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }
    for (const shard of shards) {
      const path = localPath(root, shard.key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, shardBytes);
    }
    const provenanceKey = `${prefix}/provenance.json`, receipt = Buffer.from(JSON.stringify({ version: 2, model: 'gfs', buildId: id, cycle, provider: 'NOAA', frames: provenanceFrames }));
    await writeFile(localPath(root, provenanceKey), receipt);
    const manifest: ManifestV5 = { version: 5, descriptors, recipe: createRecipeIdentity(product, hash), model: 'gfs', buildId: id,
      cycle, createdAt: '2026-10-30T06:00:00.000Z', expiresAt: '2026-11-06T06:00:00.000Z', method: { id: descriptors.layers[layers[0]]!.methodId, hash },
      frames, layers: [...layers], artifacts, source: { provider: 'NOAA', provenanceKey, provenanceSha256: sha256(receipt) }, tool: { useStoredMslNoLift: true }, palettes: ['lift'], metrics: {},
      surfaces: [{ id: 'native', kind: 'native', grid, gridHash, layers: [...layers], coverage: { id: product.coverageId, hash: coverage.hash, maskKey: `coverage/${coverage.hash}/manifest.json`, maxZoom: 0, gridHash },
        samples: { format: 'frame-group-block-shards-v1', blockSize: 16, channelOrder: 'frame-then-layer', blockCount: 1, storedCells: 3,
          channelCount: frames.length, coverageHash: coverage.hash, shards } }] };
    const store = new MemoryStorage();
    await publish(store, root, manifest, at);
    return { root, manifest, store };
  }

  it('bounds concurrent provenance, shard, and artifact verification during rollback', async () => {
    const { manifest, store } = await largePublished(12, 6);
    const get = store.get.bind(store), head = store.head.bind(store);
    let provActive = 0, provPeak = 0, provStarted = 0;
    let shardActive = 0, shardPeak = 0, shardStarted = 0;
    let artActive = 0, artPeak = 0, artStarted = 0;
    let releaseProv!: () => void, releaseShard!: () => void, releaseArt!: () => void;
    const provGate = new Promise<void>(resolve => { releaseProv = resolve; });
    const shardGate = new Promise<void>(resolve => { releaseShard = resolve; });
    const artGate = new Promise<void>(resolve => { releaseArt = resolve; });

    store.get = async (key, range, maxBytes, signal) => {
      if (key.includes('/provenance/f')) {
        provActive++; provPeak = Math.max(provPeak, provActive); provStarted++;
        try { await provGate; return await get(key, range, maxBytes, signal); }
        finally { provActive--; }
      }
      return get(key, range, maxBytes, signal);
    };
    store.head = async key => {
      if (key.includes('/samples/')) {
        shardActive++; shardPeak = Math.max(shardPeak, shardActive); shardStarted++;
        try { await shardGate; return await head(key); }
        finally { shardActive--; }
      }
      if (key.endsWith('.pmtiles')) {
        artActive++; artPeak = Math.max(artPeak, artActive); artStarted++;
        try { await artGate; return await head(key); }
        finally { artActive--; }
      }
      return head(key);
    };

    const run = rollback(store, 'gfs', id, authority, now);
    await waitFor(() => expect(provStarted).toBe(8));
    expect(provPeak).toBe(8);
    releaseProv();

    await waitFor(() => expect(shardStarted).toBe(4));
    expect(shardPeak).toBe(4);
    releaseShard();

    await waitFor(() => expect(artStarted).toBe(8));
    expect(artPeak).toBe(8);
    releaseArt();

    await run;
    expect(provStarted).toBe(manifest.frames.length);
    expect(shardStarted).toBe(manifest.surfaces[0]!.samples.shards.length);
    expect(artStarted).toBe(manifest.artifacts.length);
    expect(provPeak).toBe(8);
    expect(shardPeak).toBe(4);
    expect(artPeak).toBe(8);
  });

  it.each(['corrupt-shard', 'missing-artifact', 'corrupt-provenance'] as const)('fails fast without admitting remaining work on %s', async defect => {
    const { manifest, store } = await largePublished(12, 6);
    const before = store.objects.get(POINTER)!.bytes.slice();
    const get = store.get.bind(store), head = store.head.bind(store);
    let release!: () => void, started = 0, settled = false;
    const gate = new Promise<void>(resolve => { release = resolve; });

    if (defect === 'corrupt-shard') {
      const target = manifest.surfaces[0]!.samples.shards[0]!.key;
      store.objects.get(target)!.bytes[0] ^= 1;
      store.head = async key => {
        if (key.includes('/samples/')) {
          started++;
          if (key !== target) await gate;
        }
        return head(key);
      };
    } else if (defect === 'missing-artifact') {
      const target = manifest.artifacts[0]!.tilesKey;
      store.objects.delete(target);
      store.head = async key => {
        if (key.endsWith('.pmtiles')) {
          started++;
          if (key !== target) await gate;
        }
        return head(key);
      };
    } else {
      const target = `builds/gfs/${id}/provenance/${manifest.frames[0]!.id}.json`;
      store.objects.get(target)!.bytes[0] ^= 1;
      store.get = async (key, range, maxBytes, signal) => {
        if (key.includes('/provenance/f')) {
          started++;
          if (key !== target) await gate;
        }
        return get(key, range, maxBytes, signal);
      };
    }

    const expectedLimit = defect === 'corrupt-shard' ? 4 : 8;
    const expectedError = defect === 'corrupt-shard' ? 'Remote object corrupt'
      : defect === 'missing-artifact' ? 'Remote object missing or invalid size or metadata'
        : 'Rollback provenance missing or corrupt';
    const work = rollback(store, 'gfs', id, authority, now).catch(error => error).finally(() => { settled = true; });
    await waitFor(() => expect(started).toBe(expectedLimit));
    expect(settled).toBe(false);
    release();
    expect(await work).toMatchObject({ message: expect.stringContaining(expectedError) });
    expect(started).toBe(expectedLimit);
    expect(store.objects.get(POINTER)!.bytes).toEqual(before);
  });

  it('propagates abort during concurrent provenance, shard, and artifact verification without writing pointer', async () => {
    for (const stage of ['provenance', 'shard', 'artifact'] as const) {
      const { store } = await largePublished(12, 6);
      const before = store.objects.get(POINTER)!.bytes.slice();
      const controller = new AbortController();
      const get = store.get.bind(store), head = store.head.bind(store);
      let started = 0;
      if (stage === 'provenance') {
        store.get = async (key, range, maxBytes, signal) => {
          if (key.includes('/provenance/f')) {
            started++;
            controller.abort(new Error('abort provenance'));
            signal?.throwIfAborted();
          }
          return get(key, range, maxBytes, signal);
        };
      } else {
        const match = stage === 'shard' ? (key: string) => key.includes('/samples/') : (key: string) => key.endsWith('.pmtiles');
        (store as ObjectStorage).head = async (key, signal) => {
          if (match(key)) {
            started++;
            controller.abort(new Error(`abort ${stage}`));
            signal?.throwIfAborted();
          }
          return head(key);
        };
      }
      await expect(rollback(store, 'gfs', id, authority, now, { signal: controller.signal }))
        .rejects.toThrow(`abort ${stage}`);
      expect(started).toBeLessThanOrEqual(stage === 'shard' ? 4 : 8);
      expect(store.objects.get(POINTER)!.bytes).toEqual(before);
    }
  });

  it.each(['corrupt-shard', 'missing-artifact', 'corrupt-provenance'] as const)(
    'aborts sibling in-flight reads promptly on %s while rethrowing the root cause',
    async defect => {
      const { manifest, store } = await largePublished(12, 6);
      const before = store.objects.get(POINTER)!.bytes.slice();
      const get = store.get.bind(store), head = store.head.bind(store);
      let started = 0, siblingAborts = 0;
      const waitAbort = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => {
        const abortError = () => new DOMException('The operation was aborted', 'AbortError');
        if (signal?.aborted) { siblingAborts++; reject(abortError()); return; }
        signal?.addEventListener('abort', () => { siblingAborts++; reject(abortError()); }, { once: true });
      });

      if (defect === 'corrupt-shard') {
        const target = manifest.surfaces[0]!.samples.shards[0]!.key;
        store.objects.get(target)!.bytes[0] ^= 1;
        (store as ObjectStorage).head = async (key, signal) => {
          if (key.includes('/samples/')) {
            started++;
            if (key !== target) return waitAbort(signal);
          }
          return head(key);
        };
      } else if (defect === 'missing-artifact') {
        const target = manifest.artifacts[0]!.tilesKey;
        store.objects.delete(target);
        (store as ObjectStorage).head = async (key, signal) => {
          if (key.endsWith('.pmtiles')) {
            started++;
            if (key !== target) return waitAbort(signal);
          }
          return head(key);
        };
      } else {
        const target = `builds/gfs/${id}/provenance/${manifest.frames[0]!.id}.json`;
        store.objects.get(target)!.bytes[0] ^= 1;
        store.get = async (key, range, maxBytes, signal) => {
          if (key.includes('/provenance/f')) {
            started++;
            if (key !== target) return waitAbort(signal);
          }
          return get(key, range, maxBytes, signal);
        };
      }

      const expectedLimit = defect === 'corrupt-shard' ? 4 : 8;
      const expectedError = defect === 'corrupt-shard' ? 'Remote object corrupt'
        : defect === 'missing-artifact' ? 'Remote object missing or invalid size or metadata'
          : 'Rollback provenance missing or corrupt';
      await expect(rollback(store, 'gfs', id, authority, now)).rejects.toThrow(expectedError);
      expect(started).toBe(expectedLimit);
      expect(siblingAborts).toBe(expectedLimit - 1);
      expect(store.objects.get(POINTER)!.bytes).toEqual(before);
    }
  );

  it('aligns out-of-order provenance completions with manifest.frames[index]', async () => {
    const { manifest, store } = await largePublished(12, 6);
    const get = store.get.bind(store);
    const frame0Key = `builds/gfs/${id}/provenance/${manifest.frames[0]!.id}.json`;
    let releaseFrame0!: () => void, completedOthers = 0;
    const frame0Gate = new Promise<void>(resolve => { releaseFrame0 = resolve; });
    store.get = async (key, range, maxBytes, signal) => {
      if (key === frame0Key) await frame0Gate;
      const result = await get(key, range, maxBytes, signal);
      if (key.includes('/provenance/f') && key !== frame0Key) {
        completedOthers++;
        if (completedOthers === manifest.frames.length - 1) releaseFrame0();
      }
      return result;
    };
    await expect(rollback(store, 'gfs', id, authority, now)).resolves.toBeUndefined();
    expect(completedOthers).toBe(manifest.frames.length - 1);

    // Corrupt a non-zero frame index (frame 5) with frame 4's payload while frame 0 is still delayed behind later frames.
    const provKey = manifest.source.provenanceKey;
    const provDoc = JSON.parse(Buffer.from(store.objects.get(provKey)!.bytes).toString()) as {
      frames: Array<{ frame: string; hour: number; key: string; bytes: number; sha256: string }>;
    };
    const frame4Bytes = store.objects.get(provDoc.frames[4]!.key)!.bytes;
    const frame5Key = provDoc.frames[5]!.key;
    store.objects.set(frame5Key, { bytes: Buffer.from(frame4Bytes), etag: md5Etag(frame4Bytes), lastModified: new Date(now) });
    provDoc.frames[5]!.bytes = frame4Bytes.byteLength;
    provDoc.frames[5]!.sha256 = sha256(frame4Bytes);
    const updatedProv = Buffer.from(JSON.stringify(provDoc));
    store.objects.set(provKey, { bytes: updatedProv, etag: md5Etag(updatedProv), lastModified: new Date(now) });
    const updatedManifest = Buffer.from(JSON.stringify({ ...manifest, source: { ...manifest.source, provenanceSha256: sha256(updatedProv) } }));
    store.objects.set(MANIFEST, { bytes: updatedManifest, etag: md5Etag(updatedManifest), lastModified: new Date(now) });

    completedOthers = 0;
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>(resolve => { releaseSecond = resolve; });
    store.get = async (key, range, maxBytes, signal) => {
      if (key === frame0Key) {
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) { reject(signal.reason); return; }
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          void secondGate.then(resolve);
        });
      }
      return get(key, range, maxBytes, signal);
    };
    await expect(rollback(store, 'gfs', id, authority, now)).rejects.toThrow(/provenance|frame|hour/i);
    releaseSecond();
  });
});
