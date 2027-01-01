import { describe, expect, it, vi } from 'vitest';
import {
  canonicalGridJson,
  CELL_BYTES,
  createProductDescriptors,
  createRecipeIdentity,
  createSparseCoverage,
  encodeBoundedJson,
  encodeSparseCoverage,
  MAX_MANIFEST_BYTES,
  SAMPLE_BLOCK_SIZE,
  sampleStatusName,
  STATUS_VALID,
  type Grid,
  type LayerId,
  type ManifestV5
} from '@av/contracts';
import { getProduct } from '@av/contracts/models';
import { packedCellsFromRange, planShardedPackedSample, prepareShardedSamplePackLayout, SAMPLE_SHARD_TARGET_BYTES } from '@av/records/sample-pack';
import { planSample, publishedReduction, sampleCells } from '@av/contracts/sample-reduction';
import { readBuildCandidate, readSurfaceMask } from './build-reader.js';
import { archiveBuildGrid, gridArchiveKey, planarTransposeCells, planarUntransposeCells, restoreGridSample } from './grids.js';
import { createMemoryArchiveStore, sha256Hex } from './storage.js';

function writeCell(buf: Uint8Array, offset: number, value: number, status = STATUS_VALID): void {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, CELL_BYTES);
  view.setFloat32(0, value, true);
  view.setUint8(4, status);
}

function buildSyntheticRegionalGridFixture(coverageVersion: 2 | 3 = 2) {
  const live = createMemoryArchiveStore();
  const product = getProduct('wrf-va-1km')!;
  const grid: Grid = {
    kind: 'regular-latlon',
    width: 4,
    height: 4,
    earthRadiusM: 6371229,
    lon0: -79.0,
    lat0: 39.0,
    dx: 0.25,
    dy: -0.25,
    wrapLongitude: false
  };
  const gHash = sha256Hex(Buffer.from(canonicalGridJson(grid)));
  const output = new Uint8Array(32), halo = new Uint8Array(32);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const bit = y * SAMPLE_BLOCK_SIZE + x;
      if (x < 3 && y < 3) output[bit >> 3]! |= 1 << (bit & 7);
      else halo[bit >> 3]! |= 1 << (bit & 7);
    }
  }
  const sparseCov = createSparseCoverage({
    width: 4,
    height: 4,
    wrapLongitude: false,
    gridHash: gHash,
    blockIds: new Uint32Array([0]),
    offsets: new Uint32Array([0, 16]),
    output,
    halo
  });
  const sparseBin = encodeSparseCoverage(sparseCov);
  const tilesBin = new Uint8Array(3);
  const bounds: [number, number, number, number] = [-79, 38.25, -78.25, 39];
  const covDesc = {
    version: coverageVersion,
    id: 'wrf-test-cov',
    grid,
    gridHash: gHash,
    bounds,
    policy: 'test-policy',
    maxZoom: 2,
    supportHaloCells: 1,
    sampleLayout: { format: 'cell-major-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE },
    files: {
      sparse: { bytes: sparseBin.byteLength, sha256: sha256Hex(sparseBin) },
      ...(coverageVersion === 2 ? { tiles: { bytes: tilesBin.byteLength, sha256: sha256Hex(tilesBin) } } : {})
    }
  };
  const covDescFixedBytes = encodeBoundedJson(covDesc, MAX_MANIFEST_BYTES);
  const actualCovHash = sha256Hex(covDescFixedBytes);
  live.raw.set(`coverage/${actualCovHash}/manifest.json`, { bytes: covDescFixedBytes, etag: 'cov-m' });
  live.raw.set(`coverage/${actualCovHash}/sparse.bin`, { bytes: sparseBin, etag: 'cov-s' });
  if (coverageVersion === 2) live.raw.set(`coverage/${actualCovHash}/tiles.bin`, { bytes: tilesBin, etag: 'cov-t' });

  // Prepared terrain assets for fine surface.
  const elevArr = new Float32Array(16);
  const validArr = new Uint8Array(16).fill(1);
  for (let i = 0; i < 16; i++) elevArr[i] = 450 + i * 25.5;
  const elevBytes = new Uint8Array(elevArr.buffer.slice(0));
  const terrainPrefixHash = '9'.repeat(64);
  const terrainPrefix = `terrain/prepared/${terrainPrefixHash}`;
  const elevKey = `${terrainPrefix}/elevation-0.f32`;
  const validKey = `${terrainPrefix}/valid-0.u8`;
  const terrainManifestBytes = encodeBoundedJson({
    version: 2,
    dataId: '6'.repeat(64),
    gridHash: gHash,
    coverageHash: actualCovHash,
    layoutVersion: 1,
    cells: 16,
    files: {
      elevationM: [{ key: elevKey, bytes: elevBytes.byteLength, sha256: sha256Hex(elevBytes) }],
      valid: [{ key: validKey, bytes: validArr.byteLength, sha256: sha256Hex(validArr) }]
    }
  }, MAX_MANIFEST_BYTES);
  const terrainSha = sha256Hex(terrainManifestBytes);
  const terrainManifestKey = `${terrainPrefix}/manifest.json`;
  live.raw.set(terrainManifestKey, { bytes: terrainManifestBytes, etag: 'ter-m' });
  live.raw.set(elevKey, { bytes: elevBytes, etag: 'ter-e' });
  live.raw.set(validKey, { bytes: validArr, etag: 'ter-v' });

  const buildId = '20261214T120000Z-11111111-2222-4333-8444-555555555555';
  const cycle = '2026-12-14T12:00:00.000Z';
  const frames = [
    { id: 'f001', validTime: '2026-12-14T13:00:00.000Z', intervalStart: '2026-12-14T12:00:00.000Z', intervalEnd: '2026-12-14T13:00:00.000Z' },
    { id: 'f002', validTime: '2026-12-14T14:00:00.000Z', intervalStart: '2026-12-14T13:00:00.000Z', intervalEnd: '2026-12-14T14:00:00.000Z' }
  ];

  const fineLayers: LayerId[] = ['usable-lift-agl'];
  const nativeLayers: LayerId[] = ['wind-10m-u', 'wind-10m-v', 'star-rating'];
  const fineBytes = new Uint8Array(16 * frames.length * fineLayers.length * CELL_BYTES);
  const nativeBytes = new Uint8Array(16 * frames.length * nativeLayers.length * CELL_BYTES);

  for (let cell = 0; cell < 16; cell++) {
    for (let f = 0; f < frames.length; f++) {
      writeCell(fineBytes, (cell * frames.length + f) * CELL_BYTES, 900 + cell * 17.25 + f * 50, STATUS_VALID);
      const nBase = (cell * frames.length * nativeLayers.length + f * nativeLayers.length) * CELL_BYTES;
      writeCell(nativeBytes, nBase, 3.5 + cell * 0.25 + f, STATUS_VALID);
      writeCell(nativeBytes, nBase + CELL_BYTES, -1.25 + cell * 0.1 - f * 0.5, STATUS_VALID);
      writeCell(nativeBytes, nBase + 2 * CELL_BYTES, 8.75 + cell * 0.3 + f * 0.8, STATUS_VALID);
    }
  }

  const fineShardKey = `builds/wrf-va-1km/${buildId}/surfaces/fine/samples/g0-b0.bin`;
  const nativeShardKey = `builds/wrf-va-1km/${buildId}/surfaces/native/samples/g0-b0.bin`;
  live.raw.set(fineShardKey, { bytes: fineBytes, etag: 'fs-0' });
  live.raw.set(nativeShardKey, { bytes: nativeBytes, etag: 'ns-0' });

  const f1Key = `builds/wrf-va-1km/${buildId}/provenance/f001.json`;
  const f2Key = `builds/wrf-va-1km/${buildId}/provenance/f002.json`;
  const f1Bytes = encodeBoundedJson({
    version: 1, model: 'wrf-va-1km', buildId, cycle, frame: frames[0]!, hour: 1,
    intervals: { profileTime: frames[0]!.validTime, fluxWindow: { start: frames[0]!.intervalStart, end: frames[0]!.intervalEnd } }, receipt: {}
  }, MAX_MANIFEST_BYTES);
  const f2Bytes = encodeBoundedJson({
    version: 1, model: 'wrf-va-1km', buildId, cycle, frame: frames[1]!, hour: 2,
    intervals: { profileTime: frames[1]!.validTime, fluxWindow: { start: frames[1]!.intervalStart, end: frames[1]!.intervalEnd } }, receipt: {}
  }, MAX_MANIFEST_BYTES);
  const provKey = `builds/wrf-va-1km/${buildId}/provenance.json`;
  const provBytes = encodeBoundedJson({
    version: 2, model: 'wrf-va-1km', buildId, cycle,
    frames: [
      { hour: 1, frame: 'f001', key: f1Key, bytes: f1Bytes.byteLength, sha256: sha256Hex(f1Bytes) },
      { hour: 2, frame: 'f002', key: f2Key, bytes: f2Bytes.byteLength, sha256: sha256Hex(f2Bytes) }
    ]
  }, MAX_MANIFEST_BYTES);
  live.raw.set(f1Key, { bytes: f1Bytes, etag: 'pf1' });
  live.raw.set(f2Key, { bytes: f2Bytes, etag: 'pf2' });
  live.raw.set(provKey, { bytes: provBytes, etag: 'pidx' });

  const allDescriptors = createProductDescriptors(product);
  const methodIds = [...new Set([...fineLayers, ...nativeLayers].map(l => allDescriptors.layers[l]!.methodId))];
  const manifest: ManifestV5 = {
    version: 5,
    model: 'wrf-va-1km',
    buildId,
    cycle,
    createdAt: '2026-12-14T12:30:00.000Z',
    expiresAt: '2026-12-15T12:30:00.000Z',
    mapFrameCount: 2,
    method: { id: methodIds.join('+'), hash: '1'.repeat(64) },
    recipe: createRecipeIdentity(product, '2'.repeat(64), '3'.repeat(40), false, '4'.repeat(64)),
    frames,
    layers: [...fineLayers, ...nativeLayers],
    artifacts: [],
    source: { provider: 'AV-WRF', provenanceKey: provKey, provenanceSha256: sha256Hex(provBytes), forcingCycle: '2026-12-14T06:00:00.000Z' },
    tool: { useStoredMslNoLift: true },
    palettes: ['lift'],
    metrics: {},
    descriptors: { ...allDescriptors, bounds },
    surfaces: [
      {
        id: 'fine', kind: 'fine', grid, gridHash: gHash,
        coverage: { id: 'wrf-test-cov', hash: actualCovHash, maskKey: `coverage/${actualCovHash}/manifest.json`, maxZoom: 2, gridHash: gHash },
        layers: [...fineLayers],
        terrain: {
          dataId: '6'.repeat(64), key: terrainManifestKey, sha256: terrainSha,
          verticalDatum: 'EGM2008', surface: 'DSM', gridHash: gHash, coverageHash: actualCovHash, layoutVersion: 1
        },
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer',
          channelCount: frames.length * fineLayers.length, coverageHash: actualCovHash, blockCount: 1, storedCells: 16,
          shards: [{ group: 0, firstFrame: 0, frameCount: 2, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 16, bytes: fineBytes.byteLength, key: fineShardKey, sha256: sha256Hex(fineBytes) }]
        }
      },
      {
        id: 'native', kind: 'native', grid, gridHash: gHash,
        coverage: { id: 'wrf-test-cov', hash: actualCovHash, maskKey: `coverage/${actualCovHash}/manifest.json`, maxZoom: 2, gridHash: gHash },
        layers: [...nativeLayers],
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer',
          channelCount: frames.length * nativeLayers.length, coverageHash: actualCovHash, blockCount: 1, storedCells: 16,
          shards: [{ group: 0, firstFrame: 0, frameCount: 2, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 16, bytes: nativeBytes.byteLength, key: nativeShardKey, sha256: sha256Hex(nativeBytes) }]
        }
      }
    ]
  };
  live.raw.set(`builds/wrf-va-1km/${buildId}/manifest.json`, { bytes: encodeBoundedJson(manifest, MAX_MANIFEST_BYTES), etag: 'man-1' });
  return { live, buildId, manifest, sparseCov, fineBytes, nativeBytes };
}

describe('standalone regional full-grid archive & clean-room restore', () => {
  it('round-trips planar byte-plane transposition losslessly', () => {
    const raw = new Uint8Array(32 * CELL_BYTES);
    for (let i = 0; i < 32; i++) writeCell(raw, i * CELL_BYTES, 100.125 + i * 1.5, STATUS_VALID);
    const planar = planarTransposeCells(raw);
    expect(planar.byteLength).toBe(raw.byteLength);
    const restored = planarUntransposeCells(planar);
    expect(restored).toEqual(raw);
    expect(() => planarTransposeCells(new Uint8Array(7))).toThrow('CELL_BYTES');
  });

  it('pins the requested identity before the first read and rejects a different write target', async () => {
    const { live, buildId } = buildSyntheticRegionalGridFixture();
    const archiveStore = createMemoryArchiveStore();
    const request = { liveStore: live, model: 'wrf-va-1km' as const, buildId };
    const pending = readBuildCandidate(request);
    request.buildId = buildId.replace('11111111', '22222222');
    const candidate = await pending;
    expect(candidate!.source.buildId).toBe(buildId);
    await expect(archiveBuildGrid({ ...candidate!.source, archiveStore, environment: 'production', buildId: request.buildId }))
      .rejects.toThrow('Archive candidate changed');
    expect(archiveStore.raw.size).toBe(0);
  });

  it('reads, archives and restores a build whose coverage descriptor has no tile bitset', async () => {
    const { live, buildId, manifest, sparseCov } = buildSyntheticRegionalGridFixture(3);
    expect((await readSurfaceMask(live, manifest.surfaces[0]!)).coverage).toEqual(sparseCov);
    const archive = createMemoryArchiveStore();
    const gridManifest = await archiveBuildGrid({ liveStore: live, archiveStore: archive, environment: 'production', model: 'wrf-va-1km', buildId });
    expect(gridManifest.coverage[0]).not.toHaveProperty('tiles');
    expect([...archive.raw.keys()].some(key => key.endsWith('/tiles.bin'))).toBe(false);
    const restored = await restoreGridSample({ archiveStore: archive, environment: 'production', model: 'wrf-va-1km', buildId, lat: 38.65, lon: -78.63 });
    expect(restored.frames['f001']!['usable-lift-agl']!.status).toBe('valid');
  });

  it('archives complete grid bundle and reproduces arbitrary off-roster coordinates from a disposable copy', async () => {
    const { live, buildId, manifest, sparseCov, fineBytes, nativeBytes } = buildSyntheticRegionalGridFixture();
    const archive = createMemoryArchiveStore();
    const archiveStore = { ...archive, head: (key: string) => key.endsWith('/manifest.json') ? Promise.resolve(null) : archive.head(key) };
    await expect(archiveBuildGrid({ liveStore: live, archiveStore, environment: 'production', model: 'wrf-va-1km', buildId }))
      .rejects.toThrow('sibling missing');
    expect(archive.raw.has(gridArchiveKey('production', 'wrf-va-1km', buildId))).toBe(false);
    const get = vi.spyOn(live, 'get');
    const gridManifest = await archiveBuildGrid({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      model: 'wrf-va-1km',
      buildId,
      now: () => new Date('2026-12-14T12:45:00.000Z')
    });

    expect(gridManifest.forcingCycle).toBe('2026-12-14T06:00:00.000Z');
    expect(gridManifest.coverage).toHaveLength(1);
    expect(gridManifest.terrain).toHaveLength(1);
    expect(gridManifest.surfaces).toHaveLength(2);
    expect(gridManifest.surfaces[0]!.shards).toHaveLength(1);
    expect(gridManifest.surfaces[1]!.shards).toHaveLength(1);
    expect(gridManifest.frameProvenance).toHaveLength(2);

    // Idempotent second call returns identical manifest.
    const second = await archiveBuildGrid({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      model: 'wrf-va-1km',
      buildId
    });
    expect(second).toEqual(gridManifest);
    const key = `builds/wrf-va-1km/${buildId}/manifest.json`;
    expect(get.mock.calls.filter(([k]) => k === key)).toHaveLength(2);
    const standalone = { liveStore: live, archiveStore: archive, environment: 'production', model: 'wrf-va-1km', buildId } as const;
    live.raw.set(key, { bytes: Buffer.from(JSON.stringify(manifest).replaceAll(buildId, '20261214T120000Z-11111111-1111-4111-8111-111111111111')), etag: 'wrong' });
    await expect(archiveBuildGrid(standalone)).rejects.toThrow('identity mismatch');
    live.raw.delete(key);
    await expect(archiveBuildGrid(standalone)).rejects.toThrow('Missing build manifest');
    await expect(archiveBuildGrid({ ...standalone, signal: AbortSignal.abort(new Error('stop')) })).rejects.toThrow('stop');

    // Clean-room restore from a disposable copy with ZERO live bindings.
    const disposableArchive = createMemoryArchiveStore();
    for (const [k, v] of archive.raw.entries()) {
      disposableArchive.raw.set(k, { bytes: new Uint8Array(v.bytes), etag: v.etag });
    }

    const lat = 38.65, lon = -78.63;
    const restored = await restoreGridSample({
      archiveStore: disposableArchive,
      environment: 'production',
      model: 'wrf-va-1km',
      buildId,
      lat,
      lon
    });

    // Compare against direct live sampling for every surface, frame, and layer.
    const plan = planSample(manifest.surfaces[0]!.grid, lat, lon)!;

    for (const surface of manifest.surfaces) {
      const rawShard = surface.id === 'fine' ? fineBytes : nativeBytes;
      const layout = prepareShardedSamplePackLayout(surface.grid, sparseCov.blockIds, manifest.frames.length * surface.layers.length, SAMPLE_SHARD_TARGET_BYTES, CELL_BYTES);
      for (let f = 0; f < manifest.frames.length; f++) {
        const frame = manifest.frames[f]!;
        const channels = surface.layers.map((_, idx) => f * surface.layers.length + idx);
        const packed = planShardedPackedSample(layout, plan, channels, surface.samples.shards);
        const rangeBytes = rawShard.subarray(packed.byteRange.offset, packed.byteRange.offset + packed.byteRange.length);
        for (let l = 0; l < surface.layers.length; l++) {
          const layer = surface.layers[l]!;
          const expected = sampleCells(plan, packedCellsFromRange(packed, rangeBytes, f * surface.layers.length + l), publishedReduction(layer, manifest.descriptors.layers[layer]));
          const actual = restored.frames[frame.id]![layer]!;
          expect(actual.status).toBe(sampleStatusName(expected.status, layer));
          expect(actual.value).toBe(expected.value);
          expect(actual.support).toBe(expected.support);
        }
      }
    }

    // Outside-domain coordinate cleanly returns outside-domain without throwing.
    const outside = await restoreGridSample({
      archiveStore: disposableArchive,
      environment: 'production',
      model: 'wrf-va-1km',
      buildId,
      lat: 10.0,
      lon: 10.0
    });
    expect(outside.frames['f001']!['wind-10m-u']!.status).toBe('outside-domain');

    // Invalid coordinates must reject.
    await expect(restoreGridSample({
      archiveStore: disposableArchive,
      environment: 'production',
      model: 'wrf-va-1km',
      buildId,
      lat: Number.NaN,
      lon
    })).rejects.toThrow('Invalid restore coordinates');

    // Corrupt archived planar shard must be strictly rejected on restore.
    const shardKey = gridManifest.surfaces[0]!.shards[0]!.archiveKey;
    disposableArchive.raw.get(shardKey)!.bytes[0] ^= 0xff;
    await expect(restoreGridSample({
      archiveStore: disposableArchive,
      environment: 'production',
      model: 'wrf-va-1km',
      buildId,
      lat,
      lon
    })).rejects.toThrow('Archived planar shard missing or corrupt');

    expect(gridArchiveKey('production', 'wrf-va-1km', buildId)).toBe(`grids/v1/production/wrf-va-1km/${buildId}/grid-archive.json`);
  });
});
