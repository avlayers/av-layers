import { zstdCompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  canonicalGridJson, CELL_BYTES, createProductDescriptors, createRecipeIdentity, createSparseCoverage,
  encodeBoundedJson, encodeSparseCoverage, MAX_MANIFEST_BYTES, SAMPLE_BLOCK_SIZE, STATUS_NO_LIFT,
  STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_CUMULUS, SUPPORT_PARCEL_CROSSING,
  type Grid, type ManifestV5
} from '@av/contracts';
import { getProduct } from '@av/contracts/models';
import { prepareShardedSamplePackLayout } from '@av/records/sample-pack';
import {
  computeGenerationHash, decodeLayerState, decodePointsZst, encodeLayerState, extractBuildPoints, forEachGenerationPointsPart, readGenerationPoints
} from './extract.js';
import { coalesceByteRanges } from './build-reader.js';
import { sha256Hex, type ArchiveWriteStore } from './storage.js';

function createMemoryArchiveStore(): ArchiveWriteStore & { raw: Map<string, { bytes: Uint8Array; etag: string; metadata?: Record<string, string> }> } {
  const raw = new Map<string, { bytes: Uint8Array; etag: string; metadata?: Record<string, string> }>();
  let v = 1;
  return {
    raw,
    async get(key, range) {
      const entry = raw.get(key);
      if (!entry) return null;
      const bytes = range ? entry.bytes.subarray(range.offset, range.offset + range.length) : entry.bytes;
      return { bytes: new Uint8Array(bytes), etag: entry.etag };
    },
    async head(key) {
      const entry = raw.get(key);
      return entry ? { size: entry.bytes.byteLength, etag: entry.etag, metadata: entry.metadata } : null;
    },
    async put(key, bytes, condition, _contentType, metadata) {
      if (condition.ifNoneMatch === '*' && raw.has(key)) {
        throw Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
      }
      raw.set(key, { bytes: new Uint8Array(bytes), etag: `e-${v++}`, metadata });
    },
    async list(prefix) {
      return [...raw.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, val]) => ({ key, size: val.bytes.byteLength }));
    }
  };
}

function buildSyntheticV5Fixture() {
  const live = createMemoryArchiveStore();
  const buildId = '20261214T060000Z-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const grid: Grid = { kind: 'regular-latlon', width: 4, height: 4, earthRadiusM: 6371229, lon0: 10, lat0: 47, dx: 0.25, dy: -0.25, wrapLongitude: false };
  const gridHash = sha256Hex(Buffer.from(canonicalGridJson(grid)));
  const output = new Uint8Array(32), halo = new Uint8Array(32);
  // Mark inner 3x3 cells (rows 0..2, cols 0..2) as output; row 3 / col 3 as halo.
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
    const bit = r * SAMPLE_BLOCK_SIZE + c;
    if (r < 3 && c < 3) output[bit >> 3] |= 1 << (bit & 7);
    else halo[bit >> 3] |= 1 << (bit & 7);
  }
  const sparse = createSparseCoverage({
    width: 4, height: 4, wrapLongitude: false, gridHash,
    blockIds: new Uint32Array([0]), offsets: new Uint32Array([0, 16]), output, halo
  });
  const sparseBytes = encodeSparseCoverage(sparse);
  const tilesBytes = new Uint8Array(3);
  const bounds: [number, number, number, number] = [10, 46.25, 10.75, 47];
  const covDesc = {
    version: 2, id: 'test-cov', grid, gridHash, bounds, policy: 'test-policy', maxZoom: 2,
    supportHaloCells: 1, sampleLayout: { format: 'cell-major-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE },
    files: {
      sparse: { bytes: sparseBytes.byteLength, sha256: sha256Hex(sparseBytes) },
      tiles: { bytes: tilesBytes.byteLength, sha256: sha256Hex(tilesBytes) }
    }
  };
  const covDescBytes = encodeBoundedJson(covDesc, MAX_MANIFEST_BYTES);
  const covHash = sha256Hex(covDescBytes);
  const covPrefix = `coverage/${covHash}`;
  live.raw.set(`${covPrefix}/manifest.json`, { bytes: covDescBytes, etag: 'c-desc' });
  live.raw.set(`${covPrefix}/sparse.bin`, { bytes: sparseBytes, etag: 'c-sparse' });

  const nativeLayers = ['wind-10m-u', 'star-rating'] as const;
  const fineLayers = ['usable-lift-agl'] as const;
  const frames = [
    { id: 'f001', validTime: '2026-12-14T07:00:00.000Z', intervalStart: '2026-12-14T06:00:00.000Z', intervalEnd: '2026-12-14T07:00:00.000Z' },
    { id: 'f002', validTime: '2026-12-14T08:00:00.000Z', intervalStart: '2026-12-14T07:00:00.000Z', intervalEnd: '2026-12-14T08:00:00.000Z' }
  ];

  // Pack 2 frames x 2 native layers = 4 channels into 1 block (4x4 = 16 stored cells).
  const nativeLayout = prepareShardedSamplePackLayout(grid, sparse.blockIds, frames.length * nativeLayers.length, undefined, CELL_BYTES);
  const nativeBytes = new Uint8Array(nativeLayout.byteLength);
  const nativeView = new DataView(nativeBytes.buffer);
  for (let cell = 0; cell < 16; cell++) {
    for (let f = 0; f < 2; f++) {
      const base = (cell * 4 + f * 2) * CELL_BYTES;
      nativeView.setFloat32(base, 5.5 + f + cell * 0.1, true);
      nativeView.setUint8(base + 4, STATUS_VALID);
      nativeView.setFloat32(base + CELL_BYTES, 3.0, true);
      nativeView.setUint8(base + CELL_BYTES + 4, STATUS_VALID);
    }
  }
  const nativeShardKey = `builds/gfs/${buildId}/surfaces/native/samples/g0-b0.bin`;
  const nativeShardSha = sha256Hex(nativeBytes);
  live.raw.set(nativeShardKey, { bytes: nativeBytes, etag: 'nat-1', metadata: { sha256: nativeShardSha } });

  // Pack 1 map frame (mapFrameCount = 1) x 1 fine layer = 1 channel into 1 block.
  const fineLayout = prepareShardedSamplePackLayout(grid, sparse.blockIds, 1, undefined, CELL_BYTES);
  const fineBytes = new Uint8Array(fineLayout.byteLength);
  const fineView = new DataView(fineBytes.buffer);
  for (let cell = 0; cell < 16; cell++) {
    fineView.setFloat32(cell * CELL_BYTES, 1200 + cell * 10, true);
    fineView.setUint8(cell * CELL_BYTES + 4, STATUS_VALID | SUPPORT_PARCEL_CROSSING);
  }
  const fineShardKey = `builds/gfs/${buildId}/surfaces/fine/samples/g0-b0.bin`;
  const fineShardSha = sha256Hex(fineBytes);
  live.raw.set(fineShardKey, { bytes: fineBytes, etag: 'fine-1', metadata: { sha256: fineShardSha } });

  const product = getProduct('gfs')!;
  const allDescriptors = createProductDescriptors({ ...product, layers: [...fineLayers, ...nativeLayers] });
  const methodIds = [...new Set([...fineLayers, ...nativeLayers].map(layer => allDescriptors.layers[layer]!.methodId))];
  const cycle = '2026-12-14T06:00:00.000Z';
  const f1Key = `builds/gfs/${buildId}/provenance/f001.json`;
  const f2Key = `builds/gfs/${buildId}/provenance/f002.json`;
  const f1Intervals = { profileTime: frames[0]!.validTime, fluxWindow: { start: frames[0]!.intervalStart, end: frames[0]!.intervalEnd } };
  const f2Intervals = { profileTime: frames[1]!.validTime, fluxWindow: { start: frames[1]!.intervalStart, end: frames[1]!.intervalEnd } };
  const f1Bytes = encodeBoundedJson({ version: 1, model: 'gfs', buildId, cycle, frame: frames[0]!, hour: 1, intervals: f1Intervals, receipt: {} }, MAX_MANIFEST_BYTES);
  const f2Bytes = encodeBoundedJson({ version: 1, model: 'gfs', buildId, cycle, frame: frames[1]!, hour: 2, intervals: f2Intervals, receipt: {} }, MAX_MANIFEST_BYTES);
  const provKey = `builds/gfs/${buildId}/provenance.json`;
  const provBytes = encodeBoundedJson({
    version: 2, model: 'gfs', buildId, cycle,
    frames: [
      { hour: 1, frame: 'f001', key: f1Key, bytes: f1Bytes.byteLength, sha256: sha256Hex(f1Bytes) },
      { hour: 2, frame: 'f002', key: f2Key, bytes: f2Bytes.byteLength, sha256: sha256Hex(f2Bytes) }
    ]
  }, MAX_MANIFEST_BYTES);
  live.raw.set(f1Key, { bytes: f1Bytes, etag: 'pf1' });
  live.raw.set(f2Key, { bytes: f2Bytes, etag: 'pf2' });
  live.raw.set(provKey, { bytes: provBytes, etag: 'pidx' });

  const manifest: ManifestV5 = {
    version: 5,
    model: 'gfs',
    buildId,
    cycle,
    createdAt: '2026-12-14T06:30:00.000Z',
    expiresAt: '2026-12-16T06:30:00.000Z',
    mapFrameCount: 1,
    method: { id: methodIds.join('+'), hash: '1'.repeat(64) },
    recipe: createRecipeIdentity(product, '2'.repeat(64), '3'.repeat(40), false, '4'.repeat(64)),
    frames,
    layers: [...fineLayers, ...nativeLayers],
    artifacts: [],
    source: { provider: 'NOAA', provenanceKey: provKey, provenanceSha256: sha256Hex(provBytes) },
    tool: { useStoredMslNoLift: true },
    palettes: ['lift'],
    metrics: {},
    descriptors: { ...allDescriptors, bounds },
    surfaces: [
      {
        id: 'fine', kind: 'fine', grid, gridHash,
        coverage: { id: 'test-cov', hash: covHash, maskKey: `${covPrefix}/manifest.json`, maxZoom: 2, gridHash },
        layers: [...fineLayers],
        terrain: {
          dataId: '6'.repeat(64), key: `terrain/prepared/${'7'.repeat(64)}/manifest.json`, sha256: '8'.repeat(64),
          verticalDatum: 'EGM2008', surface: 'DSM', gridHash, coverageHash: covHash, layoutVersion: 1
        },
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer',
          channelCount: 1, coverageHash: covHash, blockCount: 1, storedCells: 16,
          shards: [{ group: 0, firstFrame: 0, frameCount: 1, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 16, bytes: fineBytes.byteLength, key: fineShardKey, sha256: fineShardSha }]
        }
      },
      {
        id: 'native', kind: 'native', grid, gridHash,
        coverage: { id: 'test-cov', hash: covHash, maskKey: `${covPrefix}/manifest.json`, maxZoom: 2, gridHash },
        layers: [...nativeLayers],
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer',
          channelCount: 4, coverageHash: covHash, blockCount: 1, storedCells: 16,
          shards: [{ group: 0, firstFrame: 0, frameCount: 2, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 16, bytes: nativeBytes.byteLength, key: nativeShardKey, sha256: nativeShardSha }]
        }
      }
    ]
  };
  live.raw.set(`builds/gfs/${buildId}/manifest.json`, { bytes: encodeBoundedJson(manifest, MAX_MANIFEST_BYTES), etag: 'man-1' });
  return { live, buildId, nativeShardKey };
}

describe('generation-scoped archive extraction', () => {
  it('isolates generations across roster, manifest, schema, and extractor version changes', () => {
    const base = { sourceManifestSha256: 'a'.repeat(64), rosterHash: 'b'.repeat(64) };
    const gen1 = computeGenerationHash(base);
    const gen2 = computeGenerationHash({ ...base, rosterHash: 'c'.repeat(64) });
    const gen3 = computeGenerationHash({ ...base, sourceManifestSha256: 'd'.repeat(64) });
    const gen4 = computeGenerationHash({ ...base, extractorVersion: '2' });
    expect(new Set([gen1, gen2, gen3, gen4]).size).toBe(4);
    expect(computeGenerationHash(base)).toBe(gen1);
  });

  it('preserves per-layer wire flags, support bits, interpolated bit, and retainedNoLift bit losslessly', () => {
    const rawFlags = STATUS_VALID | SUPPORT_PARCEL_CROSSING | SUPPORT_CUMULUS;
    expect(decodeLayerState(encodeLayerState(rawFlags, true, true))).toEqual({
      status: STATUS_VALID, support: SUPPORT_PARCEL_CROSSING | SUPPORT_CUMULUS, interpolated: true, retainedNoLift: true
    });
    expect(decodeLayerState(encodeLayerState(STATUS_NO_LIFT, false, true))).toEqual({
      status: STATUS_NO_LIFT, support: 0, interpolated: false, retainedNoLift: true
    });
  });

  it('extracts synthetic v5 builds end-to-end in whole-shard and range modes with parity, donor selection, and corruption guards', async () => {
    const { live, buildId, nativeShardKey } = buildSyntheticV5Fixture();
    const archive = createMemoryArchiveStore();
    const roster = [
      { coordId: '18446744073709551615', latE5: 4687500, lonE5: 1012500 }, // covered interior point
      { coordId: '2', latE5: 4000000, lonE5: 2000000 } // outside coverage
    ];
    const rosterHash = 'f'.repeat(64);

    // Whole-shard extraction
    const man1 = await extractBuildPoints({ liveStore: live, archiveStore: archive, environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'whole-shard', now: 1_700_000_000_000 });
    expect(man1.inputIntegrity).toBe('object-sha256');
    expect(man1.rowCount).toBe(4);
    expect(man1.files.points.key).toBe(`runs/production/gfs/${buildId}/${man1.generationHash}/points.json.zst`);
    expect(man1.surfaces).toEqual([
      { id: 'fine', kind: 'fine', coveredPoints: 1 },
      { id: 'native', kind: 'native', coveredPoints: 1 }
    ]);

    const rows = decodePointsZst(archive.raw.get(man1.files.points.key)!.bytes);
    const coveredF0 = rows.find(r => r.coordId === '18446744073709551615' && r.frameIndex === 0)!;
    const coveredF1 = rows.find(r => r.coordId === '18446744073709551615' && r.frameIndex === 1)!;
    const outsideF0 = rows.find(r => r.coordId === '2' && r.frameIndex === 0)!;
    const outsideF1 = rows.find(r => r.coordId === '2' && r.frameIndex === 1)!;

    expect(coveredF0.donorCellIndex).toBe(0);
    expect(decodeLayerState(coveredF0.states['wind-10m-u']!)).toMatchObject({ status: STATUS_VALID, interpolated: true });
    expect(decodeLayerState(coveredF0.states['star-rating']!)).toMatchObject({ status: STATUS_VALID, interpolated: false });
    expect(decodeLayerState(coveredF0.states['usable-lift-agl']!)).toMatchObject({ status: STATUS_VALID, support: SUPPORT_PARCEL_CROSSING, interpolated: true });
    // Frame 1 is past mapFrameCount=1: fine surface must report STATUS_UNAVAILABLE for both covered and outside points
    expect(decodeLayerState(coveredF1.states['usable-lift-agl']!).status).toBe(STATUS_UNAVAILABLE);
    expect(decodeLayerState(outsideF1.states['usable-lift-agl']!).status).toBe(STATUS_UNAVAILABLE);
    expect(decodeLayerState(outsideF0.states['wind-10m-u']!).status).toBe(STATUS_OUTSIDE);
    expect(outsideF0.donorCellIndex).toBeNull();

    // Idempotent re-run at a later timestamp returns the existing generation manifest cleanly
    const manReplay = await extractBuildPoints({ liveStore: live, archiveStore: archive, environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'whole-shard', now: 1_700_000_999_000 });
    expect(manReplay).toEqual(man1);

    // Range-mode extraction into a fresh archive matches values and sets inputIntegrity: 'etag-and-bounds'
    const archiveRange = createMemoryArchiveStore();
    const manRange = await extractBuildPoints({ liveStore: live, archiveStore: archiveRange, environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'range' });
    expect(manRange.inputIntegrity).toBe('etag-and-bounds');
    expect(decodePointsZst(archiveRange.raw.get(manRange.files.points.key)!.bytes)).toEqual(rows);

    // Corrupt shard bytes fail whole-shard SHA-256 verification
    const corrupt = createMemoryArchiveStore();
    for (const [k, v] of live.raw.entries()) corrupt.raw.set(k, { ...v, bytes: new Uint8Array(v.bytes) });
    corrupt.raw.get(nativeShardKey)!.bytes[0] ^= 0xff;
    await expect(extractBuildPoints({ liveStore: corrupt, archiveStore: createMemoryArchiveStore(), environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'whole-shard' }))
      .rejects.toThrow('Shard missing or hash mismatch');

    // ETag drift between head and range get fails range-mode extraction
    let gets = 0;
    const driftingLive = {
      ...live,
      async get(key: string, range?: { offset: number; length: number }) {
        const res = await live.get(key, range);
        if (res && key === nativeShardKey && range && ++gets >= 1) return { ...res, etag: 'drifted-etag' };
        return res;
      }
    };
    await expect(extractBuildPoints({ liveStore: driftingLive, archiveStore: createMemoryArchiveStore(), environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'range' }))
      .rejects.toThrow('ETag changed');
  });

  it('archives forcingCycle, provenance index, and per-frame intervals and rejects corrupt provenance', async () => {
    const { live, buildId } = buildSyntheticV5Fixture();
    const manifestKey = `builds/gfs/${buildId}/manifest.json`;
    const manifest = JSON.parse(Buffer.from(live.raw.get(manifestKey)!.bytes).toString('utf8')) as ManifestV5;
    const f1Key = `builds/gfs/${buildId}/provenance/f001.json`;
    const f2Key = `builds/gfs/${buildId}/provenance/f002.json`;
    const f1Frame = manifest.frames[0]!;
    const f2Frame = manifest.frames[1]!;
    const f1Intervals = { profileTime: f1Frame.validTime, fluxWindow: { start: f1Frame.intervalStart, end: f1Frame.intervalEnd } };
    const f2Intervals = { profileTime: f2Frame.validTime, fluxWindow: { start: f2Frame.intervalStart, end: f2Frame.intervalEnd } };
    const f1Bytes = encodeBoundedJson({ version: 1, model: 'gfs', buildId, cycle: manifest.cycle, frame: f1Frame, hour: 1, intervals: f1Intervals, receipt: {} }, MAX_MANIFEST_BYTES);
    const f2Bytes = encodeBoundedJson({ version: 1, model: 'gfs', buildId, cycle: manifest.cycle, frame: f2Frame, hour: 2, intervals: f2Intervals, receipt: {} }, MAX_MANIFEST_BYTES);
    const provBytes = encodeBoundedJson({
      version: 2, model: 'gfs', buildId, cycle: manifest.cycle,
      frames: [
        { hour: 1, frame: 'f001', key: f1Key, bytes: f1Bytes.byteLength, sha256: sha256Hex(f1Bytes) },
        { hour: 2, frame: 'f002', key: f2Key, bytes: f2Bytes.byteLength, sha256: sha256Hex(f2Bytes) }
      ]
    }, MAX_MANIFEST_BYTES);
    const provKey = `builds/gfs/${buildId}/provenance.json`;
    live.raw.set(f1Key, { bytes: f1Bytes, etag: 'pf1' });
    live.raw.set(f2Key, { bytes: f2Bytes, etag: 'pf2' });
    live.raw.set(provKey, { bytes: provBytes, etag: 'pidx' });
    const updatedManifest: ManifestV5 = {
      ...manifest,
      source: { ...manifest.source, provenanceKey: provKey, provenanceSha256: sha256Hex(provBytes), forcingCycle: '2026-12-14T00:00:00.000Z' }
    };
    live.raw.set(manifestKey, { bytes: encodeBoundedJson(updatedManifest, MAX_MANIFEST_BYTES), etag: 'man-2' });

    const archive = createMemoryArchiveStore();
    const roster = [{ coordId: '1', latE5: 4687500, lonE5: 1012500 }];
    const out = await extractBuildPoints({ liveStore: live, archiveStore: archive, environment: 'production', model: 'gfs', buildId, roster, rosterHash: 'e'.repeat(64) });
    const desc = JSON.parse(Buffer.from(archive.raw.get(out.files.descriptors.key)!.bytes).toString('utf8')) as {
      forcingCycle?: string; provenanceSha256?: string; frameIntervals?: Record<string, unknown>;
    };
    expect(desc.forcingCycle).toBe('2026-12-14T00:00:00.000Z');
    expect(desc.provenanceSha256).toBe(sha256Hex(provBytes));
    expect(desc.frameIntervals).toEqual({ f001: f1Intervals, f002: f2Intervals });

    // Corrupt frame provenance must reject
    live.raw.get(f1Key)!.bytes[0] ^= 0xff;
    await expect(extractBuildPoints({ liveStore: live, archiveStore: createMemoryArchiveStore(), environment: 'production', model: 'gfs', buildId, roster, rosterHash: 'e'.repeat(64) }))
      .rejects.toThrow('Frame provenance missing or hash mismatch');

    // Corrupt provenance index must reject
    live.raw.get(provKey)!.bytes[0] ^= 0xff;
    await expect(extractBuildPoints({ liveStore: live, archiveStore: createMemoryArchiveStore(), environment: 'production', model: 'gfs', buildId, roster, rosterHash: 'e'.repeat(64) }))
      .rejects.toThrow('Provenance index hash mismatch');

    // Missing provenance index must reject
    live.raw.delete(provKey);
    await expect(extractBuildPoints({ liveStore: live, archiveStore: createMemoryArchiveStore(), environment: 'production', model: 'gfs', buildId, roster, rosterHash: 'e'.repeat(64) }))
      .rejects.toThrow('Provenance index missing');
  });

  it('rejects oversized zstd payloads in decodePointsZst', () => {
    const compressed = zstdCompressSync(Buffer.from(JSON.stringify([{ coordId: '1', pad: 'x'.repeat(2048) }])));
    expect(() => decodePointsZst(compressed, 128)).toThrow();
  });

  it('splits large extractions across bounded additionalPoints parts, omits uncovered points when requested, and coalesces byte ranges', async () => {
    const spans = coalesceByteRanges([
      { byteRange: { offset: 100, length: 50 } },
      { byteRange: { offset: 120, length: 60 } },
      { byteRange: { offset: 500_000, length: 40 } }
    ], 1024, 4096);
    expect(spans).toHaveLength(2);
    expect(spans[0]!.offset).toBe(100);
    expect(spans[0]!.length).toBe(80);

    const { live, buildId } = buildSyntheticV5Fixture();
    const archive = createMemoryArchiveStore();
    const roster = [
      { coordId: 'cov-1', latE5: 4687500, lonE5: 1012500 },
      { coordId: 'cov-2', latE5: 4680000, lonE5: 1020000 },
      { coordId: 'uncovered', latE5: 1000000, lonE5: 1000000 }
    ];
    const options = {
      liveStore: live, archiveStore: archive, environment: 'production', model: 'gfs', buildId, roster,
      rosterHash: 'a'.repeat(64), readMode: 'range', omitUncoveredPoints: true, maxPartUncompressedBytes: 420, now: 0
    } as const;
    for (const failed of ['points.json.zst', 'descriptors.json']) {
      const archiveStore = { ...archive, head: (key: string) => key.endsWith(failed) ? Promise.resolve(null) : archive.head(key) };
      await expect(extractBuildPoints({ ...options, archiveStore })).rejects.toThrow(failed);
      expect([...archive.raw.keys()].some(k => k.endsWith('/manifest.json'))).toBe(false);
    }
    const man = await extractBuildPoints(options);
    const prefix = `runs/production/gfs/${buildId}/${man.generationHash}`;
    expect([...archive.raw.keys()]).toEqual(['points.json.zst', 'points-part-0001.json.zst', 'points-part-0002.json.zst',
      'points-part-0003.json.zst', 'descriptors.json', 'manifest.json'].map(file => `${prefix}/${file}`));
    expect(await extractBuildPoints(options)).toEqual(man);
    expect(man.omitUncoveredPoints).toBe(true);
    expect(man.pointCount).toBe(2); // uncovered point omitted!
    expect(man.rowCount).toBe(4);
    expect(man.files.additionalPoints?.length).toBeGreaterThan(0);

    const allRows = await readGenerationPoints(archive, man);
    expect(allRows).toHaveLength(4);
    expect(allRows.some(r => r.coordId === 'uncovered')).toBe(false);

    // Streaming iterator visits each part in order, and readGenerationPoints enforces maxTotalRows cap.
    let streamedCount = 0;
    await forEachGenerationPointsPart(archive, man, partRows => {
      streamedCount += partRows.length;
    });
    expect(streamedCount).toBe(4);
    await expect(readGenerationPoints(archive, man, undefined, 2)).rejects.toThrow('exceeds in-memory readGenerationPoints cap');

    // Tampered additionalPoints key in stored manifest is rejected on idempotent replay.
    const manKey = `runs/production/gfs/${buildId}/${man.generationHash}/manifest.json`;
    const tampered = {
      ...man,
      files: {
        ...man.files,
        additionalPoints: [{ ...man.files.additionalPoints![0]!, key: 'runs/evil/points-part-0001.json.zst' }]
      }
    };
    archive.raw.set(manKey, { bytes: encodeBoundedJson(tampered, MAX_MANIFEST_BYTES), etag: 'tampered' });
    await expect(extractBuildPoints(options)).rejects.toThrow('additionalPoints key mismatch');
  });
});
