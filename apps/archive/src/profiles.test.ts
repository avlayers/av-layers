import { describe, expect, it } from 'vitest';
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
  STATUS_VALID,
  type Grid,
  type LayerId,
  type ManifestV5
} from '@av/contracts';
import { getProduct } from '@av/contracts/models';
import { prepareShardedSamplePackLayout, SAMPLE_SHARD_TARGET_BYTES } from '@av/records/sample-pack';
import { profileRecordBytes, writeProfileRecord } from '@av/records/profile-pack';
import { benchmarkProfileReads, decodeProfilesZst, extractBuildProfiles, forEachArchivedProfilesPart, parseProfileArchiveManifest } from './profiles.js';
import { createMemoryArchiveStore, sha256Hex, type ArchiveReadStore } from './storage.js';

function writeCell(buf: Uint8Array, offset: number, value: number, status = STATUS_VALID): void {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, CELL_BYTES);
  view.setFloat32(0, value, true);
  view.setUint8(4, status);
}

function buildSyntheticProfileFixture(lat0 = 47) {
  const live = createMemoryArchiveStore();
  const product = getProduct('gfs')!;
  const grid: Grid = {
    kind: 'regular-latlon',
    width: 4,
    height: 4,
    earthRadiusM: 6371229,
    lon0: 10.0,
    lat0,
    dx: 0.25,
    dy: -0.25,
    wrapLongitude: false
  };
  const gHash = sha256Hex(Buffer.from(canonicalGridJson(grid)));

  // Mark cells (0..3, 0..3) where (0,0) is halo-only and remaining cells are output so we test output-filtered donor selection!
  const outputMask = new Uint8Array(32);
  const haloMask = new Uint8Array(32);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const bit = y * SAMPLE_BLOCK_SIZE + x;
      if (x === 0 && y === 0) haloMask[bit >> 3]! |= 1 << (bit & 7);
      else outputMask[bit >> 3]! |= 1 << (bit & 7);
    }
  }
  const sparseCov = createSparseCoverage({
    width: 4,
    height: 4,
    wrapLongitude: false,
    gridHash: gHash,
    blockIds: new Uint32Array([0]),
    offsets: new Uint32Array([0, 16]),
    output: outputMask,
    halo: haloMask
  });
  const sparseBin = encodeSparseCoverage(sparseCov);
  const tilesBin = new Uint8Array(3);
  const covDescBase = {
    version: 2,
    id: 'gfs-prof-cov',
    grid,
    gridHash: gHash,
    bounds: [10, Math.max(-90, lat0 - 0.75), 10.75, lat0] as [number, number, number, number],
    policy: 'test-policy',
    maxZoom: 2,
    supportHaloCells: 1,
    sampleLayout: { format: 'cell-major-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE },
    files: {
      sparse: { bytes: sparseBin.byteLength, sha256: sha256Hex(sparseBin) },
      tiles: { bytes: tilesBin.byteLength, sha256: sha256Hex(tilesBin) }
    }
  };
  const covDescBytes = encodeBoundedJson(covDescBase, MAX_MANIFEST_BYTES);
  const covHash = sha256Hex(covDescBytes);
  live.raw.set(`coverage/${covHash}/manifest.json`, { bytes: covDescBytes, etag: 'cov-m' });
  live.raw.set(`coverage/${covHash}/sparse.bin`, { bytes: sparseBin, etag: 'cov-s' });
  live.raw.set(`coverage/${covHash}/tiles.bin`, { bytes: tilesBin, etag: 'cov-t' });

  const buildId = '20261214T060000Z-aaaa1111-bbbb-4ccc-8ddd-eeee22223333';
  const cycle = '2026-12-14T06:00:00.000Z';
  const frames = [
    { id: 'f001', validTime: '2026-12-14T07:00:00.000Z', intervalStart: '2026-12-14T06:00:00.000Z', intervalEnd: '2026-12-14T07:00:00.000Z' },
    { id: 'f002', validTime: '2026-12-14T08:00:00.000Z', intervalStart: '2026-12-14T07:00:00.000Z', intervalEnd: '2026-12-14T08:00:00.000Z' }
  ];

  // Build native profile shard (2 frames, maxLevels = 4).
  const levelCount = 4;
  const recBytes = profileRecordBytes(levelCount);
  const profileLayout = prepareShardedSamplePackLayout(grid, sparseCov.blockIds, frames.length, SAMPLE_SHARD_TARGET_BYTES, recBytes);
  const profileShardBytes = new Uint8Array(profileLayout.shards[0]!.byteLength);
  for (let cell = 0; cell < 16; cell++) {
    for (let f = 0; f < frames.length; f++) {
      const offset = (cell * frames.length + f) * recBytes;
      const slice = profileShardBytes.subarray(offset, offset + recBytes);
      writeProfileRecord(slice, {
        modelTerrainM: 500 + cell * 10,
        surfacePressureHpa: 950.5,
        status: 'valid',
        levels: [
          { pressureHpa: 925, heightM: 750 + cell * 10, temperatureC: 12.5 - f, dewPointC: 6.0, uWindMps: 4.0 + cell * 0.1, vWindMps: -2.0, omegaPaS: -0.1 },
          { pressureHpa: 850, heightM: 1450 + cell * 10, temperatureC: 7.2 - f, dewPointC: 1.5, uWindMps: 6.5, vWindMps: -1.0, omegaPaS: 0.05 }
        ]
      });
    }
  }
  const profileShardKey = `builds/gfs/${buildId}/surfaces/native/profiles/g0-b0.bin`;
  live.raw.set(profileShardKey, { bytes: profileShardBytes, etag: 'ps-0' });

  // Build native scalar shard containing a subset of PROFILE_DERIVED_LAYERS.
  const nativeLayers: LayerId[] = ['sfc-temp-c', 'wind-10m-u', 'wind-10m-v', 'thermal-velocity'];
  const nativeBytes = new Uint8Array(16 * frames.length * nativeLayers.length * CELL_BYTES);
  for (let cell = 0; cell < 16; cell++) {
    for (let f = 0; f < frames.length; f++) {
      const base = (cell * frames.length * nativeLayers.length + f * nativeLayers.length) * CELL_BYTES;
      writeCell(nativeBytes, base, 15.0 + cell * 0.5 + f, STATUS_VALID);
      writeCell(nativeBytes, base + CELL_BYTES, 3.0 + cell * 0.2, STATUS_VALID);
      writeCell(nativeBytes, base + 2 * CELL_BYTES, -1.5, STATUS_VALID);
      writeCell(nativeBytes, base + 3 * CELL_BYTES, 1.8 + f * 0.4, STATUS_VALID);
    }
  }
  const nativeShardKey = `builds/gfs/${buildId}/surfaces/native/samples/g0-b0.bin`;
  live.raw.set(nativeShardKey, { bytes: nativeBytes, etag: 'ns-0' });

  const provKey = `builds/gfs/${buildId}/provenance.json`;
  const provBytes = encodeBoundedJson({ version: 2, model: 'gfs', buildId, cycle, frames: [] }, MAX_MANIFEST_BYTES);
  live.raw.set(provKey, { bytes: provBytes, etag: 'pidx' });

  const allDescriptors = createProductDescriptors(product);
  const methodIds = [...new Set(nativeLayers.map(l => allDescriptors.layers[l]!.methodId))];
  const manifest: ManifestV5 = {
    version: 5,
    model: 'gfs',
    buildId,
    cycle,
    createdAt: '2026-12-14T06:30:00.000Z',
    expiresAt: '2026-12-16T06:30:00.000Z',
    mapFrameCount: 2,
    method: { id: methodIds.join('+'), hash: '1'.repeat(64) },
    recipe: createRecipeIdentity(product, '2'.repeat(64), '3'.repeat(40), false, '4'.repeat(64)),
    frames,
    layers: [...nativeLayers],
    artifacts: [],
    source: { provider: 'NOAA', provenanceKey: provKey, provenanceSha256: sha256Hex(provBytes) },
    tool: { useStoredMslNoLift: true, profileDewpointReference: 'liquid-vapor-pressure' },
    palettes: ['lift'],
    metrics: {},
    descriptors: { ...allDescriptors, bounds: [10, Math.max(-90, lat0 - 1), 11, lat0] },
    surfaces: [
      {
        id: 'native', kind: 'native', grid, gridHash: gHash,
        coverage: { id: 'gfs-prof-cov', hash: covHash, maskKey: `coverage/${covHash}/manifest.json`, maxZoom: 2, gridHash: gHash },
        layers: [...nativeLayers],
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer',
          channelCount: frames.length * nativeLayers.length, coverageHash: covHash, blockCount: 1, storedCells: 16,
          shards: [{ group: 0, firstFrame: 0, frameCount: 2, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 16, bytes: nativeBytes.byteLength, key: nativeShardKey, sha256: sha256Hex(nativeBytes) }]
        },
        profiles: {
          format: 'native-column-profile-v1',
          blockSize: SAMPLE_BLOCK_SIZE,
          recordBytes: recBytes,
          levelCount,
          coverageHash: covHash,
          blockCount: 1,
          storedCells: 16,
          groups: [{
            firstFrame: 0,
            frameCount: 2,
            shards: [{
              firstBlock: 0,
              blockCount: 1,
              storedCells: 16,
              bytes: profileShardBytes.byteLength,
              key: profileShardKey,
              sha256: sha256Hex(profileShardBytes)
            }]
          }]
        }
      }
    ]
  };
  live.raw.set(`builds/gfs/${buildId}/manifest.json`, { bytes: encodeBoundedJson(manifest, MAX_MANIFEST_BYTES), etag: 'man-1' });
  return { live, buildId, profileShardKey };
}

describe('native profile donor extraction & benchmark harness', () => {
  it('omits a covered donor whose inverse projection falls beyond the pole', async () => {
    const { live, buildId } = buildSyntheticProfileFixture(-89.55);
    const archiveStore = createMemoryArchiveStore();
    const roster = [{ coordId: 'beyond', latE5: -8999000, lonE5: 1050000 }, { coordId: 'inside', latE5: -8980000, lonE5: 1050000 }];
    const manifest = await extractBuildProfiles({
      liveStore: live, archiveStore, environment: 'production', model: 'gfs', buildId, roster, rosterHash: 'b'.repeat(64), readMode: 'whole'
    });
    const payload = decodeProfilesZst(archiveStore.raw.get(manifest.files.profiles.key)!.bytes);
    expect(payload.rosterDonors).toEqual([{ coordId: 'beyond', donorIndex: null }, { coordId: 'inside', donorIndex: 6 }]);
  });

  it('applies output-filtered donor selection, deduplicates donors, and matches whole vs range outputs', async () => {
    const { live, buildId } = buildSyntheticProfileFixture();
    const roster = [
      { coordId: 'near-halo', latE5: 4680000, lonE5: 1020000 },
      { coordId: 'interior-a', latE5: 4652000, lonE5: 1052000 },
      { coordId: 'interior-b', latE5: 4653000, lonE5: 1053000 },
      { coordId: 'outside', latE5: 1000000, lonE5: 1000000 }
    ];
    const rosterHash = 'b'.repeat(64);

    const wholeStore = createMemoryArchiveStore();
    const wholeMan = await extractBuildProfiles({
      liveStore: live, archiveStore: wholeStore, environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'whole'
    });
    expect(wholeMan.integrity).toBe('object-sha256');
    expect(wholeMan.files.profiles.key).toBe(`profiles/v1/production/gfs/${buildId}/gen-${wholeMan.generationHash}/profiles.json.zst`);
    expect(wholeMan.rosterCount).toBe(4);
    expect(wholeMan.donorCount).toBe(2); // deduplicated!

    const payload = decodeProfilesZst(wholeStore.raw.get(wholeMan.files.profiles.key)!.bytes);
    expect(payload.rosterDonors).toEqual([
      { coordId: 'near-halo', donorIndex: 5 },
      { coordId: 'interior-a', donorIndex: 10 },
      { coordId: 'interior-b', donorIndex: 10 },
      { coordId: 'outside', donorIndex: null }
    ]);
    expect(payload.rows).toHaveLength(4); // 2 unique donors * 2 frames
    expect(payload.rows[0]!.profile.levels).toHaveLength(2);
    expect(payload.rows[0]!.derived['sfc-temp-c']!.status).toBe('valid');

    // Separate generation hashes prevent range-mode extraction from downgrading whole-mode extraction in the same store.
    const rangeMan = await extractBuildProfiles({
      liveStore: live, archiveStore: wholeStore, environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'range'
    });
    expect(rangeMan.integrity).toBe('etag-and-bounds');
    expect(rangeMan.generationHash).not.toBe(wholeMan.generationHash);

    // Run whole vs range benchmark harness.
    const report = await benchmarkProfileReads({
      liveStore: live, environment: 'production', model: 'gfs', buildId, roster, rosterHash
    });
    expect(report.outputsIdentical).toBe(true);
    expect(report.whole.integrity).toBe('object-sha256');
    expect(report.range.integrity).toBe('etag-and-bounds');
    expect(report.range.bytesRead).toBeLessThanOrEqual(report.whole.bytesRead);
    expect(report.range.headCalls).toBeGreaterThan(0);
  });

  it('rejects injected range corruption and mid-read ETag drift', async () => {
    const { live, buildId, profileShardKey } = buildSyntheticProfileFixture();
    const roster = [{ coordId: 'p1', latE5: 4655000, lonE5: 1055000 }];
    const rosterHash = 'c'.repeat(64);

    // 1. Corrupt profile record bytes on range read -> readProfileRecord rejects invalid header/version.
    const corruptRangeLive: ArchiveReadStore = {
      head: (k, s) => live.head(k, s),
      list: (p, s) => live.list(p, s),
      async get(key, range, maxBytes, signal) {
        const res = await live.get(key, range, maxBytes, signal);
        if (res && key === profileShardKey && range) {
          const mutated = new Uint8Array(res.bytes);
          mutated[5] = 99; // invalid profile version byte
          return { bytes: mutated, etag: res.etag };
        }
        return res;
      }
    };
    await expect(extractBuildProfiles({
      liveStore: corruptRangeLive, archiveStore: createMemoryArchiveStore(), environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'range'
    })).rejects.toThrow('Invalid profile header');

    // 2. Drifted ETag mid-read -> strictly rejected.
    const driftLive: ArchiveReadStore = {
      head: (k, s) => live.head(k, s),
      list: (p, s) => live.list(p, s),
      async get(key, range, maxBytes, signal) {
        const res = await live.get(key, range, maxBytes, signal);
        if (res && key === profileShardKey && range) {
          return { ...res, etag: 'drifted-etag' };
        }
        return res;
      }
    };
    await expect(extractBuildProfiles({
      liveStore: driftLive, archiveStore: createMemoryArchiveStore(), environment: 'production', model: 'gfs', buildId, roster, rosterHash, readMode: 'range'
    })).rejects.toThrow('ETag changed');

  });

  it('resumes numbered profile parts and reads historical generations without row totals', async () => {
    const { live, buildId } = buildSyntheticProfileFixture();
    const multiRoster = [
      { coordId: 'near-halo', latE5: 4680000, lonE5: 1020000 },
      { coordId: 'interior-a', latE5: 4652000, lonE5: 1052000 }
    ];
    const multiStore = createMemoryArchiveStore();
    const options = {
      liveStore: live, archiveStore: multiStore, environment: 'production', model: 'gfs', buildId, roster: multiRoster,
      rosterHash: 'b'.repeat(64), maxPartUncompressedBytes: 1400, now: () => new Date(0)
    } as const;
    for (const size of [0, -2]) {
      const archiveStore = { ...multiStore, head: async () => ({ size, etag: 'wrong' }) };
      await expect(extractBuildProfiles({ ...options, archiveStore })).rejects.toThrow('size mismatch');
      expect([...multiStore.raw.keys()].some(k => k.endsWith('/manifest.json'))).toBe(false);
    }
    const multiMan = await extractBuildProfiles({ ...options, archiveStore: { ...multiStore, head: async () => ({ size: -1, etag: 'omitted' }) } });
    const prefix = `profiles/v1/production/gfs/${buildId}/gen-${multiMan.generationHash}`;
    expect([...multiStore.raw.keys()]).toEqual(['profiles.json.zst', 'profiles-part-0001.json.zst',
      'profiles-part-0002.json.zst', 'manifest.json'].map(file => `${prefix}/${file}`));
    expect(await extractBuildProfiles(options)).toEqual(multiMan);
    const stored = multiStore.raw.get(`${prefix}/manifest.json`)!;
    const parsedMan = parseProfileArchiveManifest(stored.bytes);
    delete parsedMan.rowCount;
    let totalStreamedRows = 0;
    let firstPartDonors = 0;
    await forEachArchivedProfilesPart(multiStore, parsedMan, (part, idx) => {
      if (idx === 0) firstPartDonors = part.rosterDonors.length;
      else expect(part.rosterDonors).toEqual([]);
      totalStreamedRows += part.rows.length;
    });
    expect(firstPartDonors).toBe(2);
    expect(totalStreamedRows).toBe(4);
    parsedMan.files.additionalProfiles!.reverse();
    stored.bytes = encodeBoundedJson(parsedMan, MAX_MANIFEST_BYTES);
    await expect(extractBuildProfiles(options)).rejects.toThrow('additionalProfiles key mismatch');
  });
});
