import { zstdCompressSync } from 'node:zlib';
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
  STATUS_VALID,
  type Grid,
  type LayerId,
  type ManifestV5,
  type StoredModelPointer
} from '@av/contracts';
import { getProduct } from '@av/contracts/models';
import { profileRecordBytes, writeProfileRecord } from '@av/records/profile-pack';
import { readArchivedRosterCoordinates, runArchiveCycle } from './cycle.js';
import { restoreGridSample } from './grids.js';
import { createMemoryArchiveStore, sha256Hex } from './storage.js';

function seedSyntheticLiveModelBuild(
  live: ReturnType<typeof createMemoryArchiveStore>,
  modelId: 'wrf-va-1km' | 'gfs',
  buildId: string,
  cycle: string,
  expiresAt: string,
  gridOrigin: { lon0: number; lat0: number; dx: number; dy: number },
  seq = 1
): void {
  const product = getProduct(modelId)!;
  const grid: Grid = {
    kind: 'regular-latlon',
    width: 4,
    height: 4,
    earthRadiusM: 6371229,
    lon0: gridOrigin.lon0,
    lat0: gridOrigin.lat0,
    dx: gridOrigin.dx,
    dy: gridOrigin.dy,
    wrapLongitude: false
  };
  const gHash = sha256Hex(Buffer.from(canonicalGridJson(grid)));
  const output = new Uint8Array(32);
  const halo = new Uint8Array(32);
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
  const south = Math.min(gridOrigin.lat0, gridOrigin.lat0 + 3 * gridOrigin.dy);
  const north = Math.max(gridOrigin.lat0, gridOrigin.lat0 + 3 * gridOrigin.dy);
  const west = gridOrigin.lon0;
  const east = gridOrigin.lon0 + 3 * gridOrigin.dx;
  const bounds: [number, number, number, number] = [west, south, east, north];
  const covDesc = {
    version: 2,
    id: `${modelId}-cov`,
    grid,
    gridHash: gHash,
    bounds,
    policy: 'test-policy',
    maxZoom: 2,
    supportHaloCells: 1,
    sampleLayout: { format: 'cell-major-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE },
    files: {
      sparse: { bytes: sparseBin.byteLength, sha256: sha256Hex(sparseBin) },
      tiles: { bytes: tilesBin.byteLength, sha256: sha256Hex(tilesBin) }
    }
  };
  const covDescBytes = encodeBoundedJson(covDesc, MAX_MANIFEST_BYTES);
  const covHash = sha256Hex(covDescBytes);
  live.raw.set(`coverage/${covHash}/manifest.json`, { bytes: covDescBytes, etag: `cm-${modelId}` });
  live.raw.set(`coverage/${covHash}/sparse.bin`, { bytes: sparseBin, etag: `cs-${modelId}` });
  live.raw.set(`coverage/${covHash}/tiles.bin`, { bytes: tilesBin, etag: `ct-${modelId}` });

  const elevArr = new Float32Array(16).fill(420);
  const validArr = new Uint8Array(16).fill(1);
  const elevBytes = new Uint8Array(elevArr.buffer.slice(0));
  const terrainPrefix = `terrain/prepared/${sha256Hex(Buffer.from(modelId))}`;
  const terrainManBytes = encodeBoundedJson({
    version: 2,
    dataId: '6'.repeat(64),
    gridHash: gHash,
    coverageHash: covHash,
    layoutVersion: 1,
    cells: 16,
    files: {
      elevationM: [{ key: `${terrainPrefix}/elevation-0.f32`, bytes: elevBytes.byteLength, sha256: sha256Hex(elevBytes) }],
      valid: [{ key: `${terrainPrefix}/valid-0.u8`, bytes: validArr.byteLength, sha256: sha256Hex(validArr) }]
    }
  }, MAX_MANIFEST_BYTES);
  const terrainSha = sha256Hex(terrainManBytes);
  live.raw.set(`${terrainPrefix}/manifest.json`, { bytes: terrainManBytes, etag: 'tm' });
  live.raw.set(`${terrainPrefix}/elevation-0.f32`, { bytes: elevBytes, etag: 'te' });
  live.raw.set(`${terrainPrefix}/valid-0.u8`, { bytes: validArr, etag: 'tv' });

  const frameValid = new Date(Date.parse(cycle) + 3_600_000).toISOString();
  const frames = [{ id: 'f001', validTime: frameValid, intervalStart: cycle, intervalEnd: frameValid }];
  const fineLayers: LayerId[] = ['usable-lift-agl'];
  const nativeLayers: LayerId[] = ['wind-10m-u', 'wind-10m-v'];
  const fineBytes = new Uint8Array(16 * CELL_BYTES);
  const nativeBytes = new Uint8Array(16 * 2 * CELL_BYTES);
  for (let i = 0; i < 16; i++) {
    new DataView(fineBytes.buffer, i * CELL_BYTES, CELL_BYTES).setFloat32(0, 800 + i, true);
    fineBytes[i * CELL_BYTES + 4] = STATUS_VALID;
    new DataView(nativeBytes.buffer, i * 2 * CELL_BYTES, CELL_BYTES).setFloat32(0, 4.5 + i * 0.1, true);
    nativeBytes[i * 2 * CELL_BYTES + 4] = STATUS_VALID;
    new DataView(nativeBytes.buffer, (i * 2 + 1) * CELL_BYTES, CELL_BYTES).setFloat32(0, -1.5, true);
    nativeBytes[(i * 2 + 1) * CELL_BYTES + 4] = STATUS_VALID;
  }
  const fineShardKey = `builds/${modelId}/${buildId}/surfaces/fine/samples/g0-b0.bin`;
  const nativeShardKey = `builds/${modelId}/${buildId}/surfaces/native/samples/g0-b0.bin`;
  live.raw.set(fineShardKey, { bytes: fineBytes, etag: `fs-${buildId}` });
  live.raw.set(nativeShardKey, { bytes: nativeBytes, etag: `ns-${buildId}` });

  const f1Key = `builds/${modelId}/${buildId}/provenance/f001.json`;
  const f1Bytes = encodeBoundedJson({
    version: 1, model: modelId, buildId, cycle, frame: frames[0]!, hour: 1,
    intervals: { profileTime: frameValid, fluxWindow: { start: cycle, end: frameValid } }, receipt: {}
  }, MAX_MANIFEST_BYTES);
  const provKey = `builds/${modelId}/${buildId}/provenance.json`;
  const provBytes = encodeBoundedJson({
    version: 2, model: modelId, buildId, cycle,
    frames: [{ hour: 1, frame: 'f001', key: f1Key, bytes: f1Bytes.byteLength, sha256: sha256Hex(f1Bytes) }]
  }, MAX_MANIFEST_BYTES);
  live.raw.set(f1Key, { bytes: f1Bytes, etag: `pf1-${buildId}` });
  live.raw.set(provKey, { bytes: provBytes, etag: `pidx-${buildId}` });

  const allDescriptors = createProductDescriptors({ ...product, layers: [...fineLayers, ...nativeLayers] });
  const methodIds = [...new Set([...fineLayers, ...nativeLayers].map(l => allDescriptors.layers[l]!.methodId))];
  const manifest: ManifestV5 = {
    version: 5,
    model: modelId,
    buildId,
    cycle,
    createdAt: cycle,
    expiresAt,
    mapFrameCount: 1,
    method: { id: methodIds.join('+'), hash: '1'.repeat(64) },
    recipe: createRecipeIdentity(product, '2'.repeat(64), '3'.repeat(40), false, '4'.repeat(64)),
    frames,
    layers: [...fineLayers, ...nativeLayers],
    artifacts: [],
    source: { provider: 'TEST', provenanceKey: provKey, provenanceSha256: sha256Hex(provBytes) },
    tool: { useStoredMslNoLift: true },
    palettes: ['lift'],
    metrics: {},
    descriptors: { ...allDescriptors, bounds },
    surfaces: [
      {
        id: 'fine', kind: 'fine', grid, gridHash: gHash,
        coverage: { id: `${modelId}-cov`, hash: covHash, maskKey: `coverage/${covHash}/manifest.json`, maxZoom: 2, gridHash: gHash },
        layers: [...fineLayers],
        terrain: {
          dataId: '6'.repeat(64), key: `${terrainPrefix}/manifest.json`, sha256: terrainSha,
          verticalDatum: 'EGM2008', surface: 'DSM', gridHash: gHash, coverageHash: covHash, layoutVersion: 1
        },
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer',
          channelCount: 1, coverageHash: covHash, blockCount: 1, storedCells: 16,
          shards: [{ group: 0, firstFrame: 0, frameCount: 1, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 16, bytes: fineBytes.byteLength, key: fineShardKey, sha256: sha256Hex(fineBytes) }]
        }
      },
      {
        id: 'native', kind: 'native', grid, gridHash: gHash,
        coverage: { id: `${modelId}-cov`, hash: covHash, maskKey: `coverage/${covHash}/manifest.json`, maxZoom: 2, gridHash: gHash },
        layers: [...nativeLayers],
        samples: {
          format: 'frame-group-block-shards-v1', blockSize: SAMPLE_BLOCK_SIZE, channelOrder: 'frame-then-layer',
          channelCount: 2, coverageHash: covHash, blockCount: 1, storedCells: 16,
          shards: [{ group: 0, firstFrame: 0, frameCount: 1, blockShard: 0, firstBlock: 0, blockCount: 1, storedCells: 16, bytes: nativeBytes.byteLength, key: nativeShardKey, sha256: sha256Hex(nativeBytes) }]
        }
      }
    ]
  };
  live.raw.set(`builds/${modelId}/${buildId}/manifest.json`, { bytes: encodeBoundedJson(manifest, MAX_MANIFEST_BYTES), etag: `man-${buildId}` });

  const pointer: StoredModelPointer = {
    version: 1,
    model: modelId,
    latestBuildId: buildId,
    retained: [{ buildId, manifestKey: `builds/${modelId}/${buildId}/manifest.json`, cycle, expiresAt }],
    epoch: 1,
    nextSeq: seq + 1,
    activations: [{ seq, buildId, cycle, kind: 'publish', intentAt: cycle }]
  };
  live.raw.set(`catalog/${modelId}/latest.json`, { bytes: encodeBoundedJson(pointer, MAX_MANIFEST_BYTES), etag: `ptr-${modelId}` });
}

describe('end-to-end runArchiveCycle orchestrator', () => {
  const model = 'wrf-va-1km', buildId = '20261214T120000Z-11111111-1111-4111-8111-111111111111';
  const manifestKey = `builds/${model}/${buildId}/manifest.json`;
  function regional() {
    const liveStore = createMemoryArchiveStore(), archiveStore = createMemoryArchiveStore();
    seedSyntheticLiveModelBuild(liveStore, model, buildId, '2026-12-14T12:00:00.000Z', '2026-12-15T12:00:00.000Z',
      { lon0: -79, lat0: 39.2, dx: 0.4, dy: -0.4 });
    return { environment: 'production', models: [model], liveStore, archiveStore,
      includeLaunches: false, now: () => Date.parse('2026-12-15T09:00:00Z') } as const;
  }

  it('archives one source verbatim across grids, points and native profiles and reloads next cycle', async () => {
    const options = { ...regional(), extractProfiles: true }, { liveStore, archiveStore } = options;
    const original = liveStore.raw.get(manifestKey)!;
    const manifest: ManifestV5 = JSON.parse(Buffer.from(original.bytes).toString());
    const native = manifest.surfaces[1]!, recordBytes = profileRecordBytes(1), bytes = new Uint8Array(16 * recordBytes);
    for (let i = 0; i < bytes.length; i += recordBytes) {
      writeProfileRecord(bytes.subarray(i, i + recordBytes), { status: 'unavailable', modelTerrainM: null, levels: [] });
    }
    const key = `builds/${model}/${buildId}/surfaces/native/profiles/g0-b0.bin`;
    liveStore.raw.set(key, { bytes, etag: 'native' });
    manifest.tool.profileDewpointReference = 'liquid-vapor-pressure';
    native.profiles = {
      format: 'native-column-profile-v1', blockSize: SAMPLE_BLOCK_SIZE, levelCount: 1, recordBytes,
      coverageHash: native.coverage.hash, blockCount: 1, storedCells: 16,
      groups: [{ firstFrame: 0, frameCount: 1, shards: [{ firstBlock: 0, blockCount: 1, storedCells: 16, key, bytes: bytes.length, sha256: sha256Hex(bytes) }] }]
    };
    original.bytes = Buffer.from(JSON.stringify(manifest, null, 2));
    const get = vi.spyOn(liveStore, 'get');
    const summary = await runArchiveCycle(options);
    expect(summary.failures).toEqual([]);
    expect(summary.profilesExtracted).toHaveLength(1);
    expect(summary.pointsExtracted).toHaveLength(1);
    expect(get.mock.calls.filter(([k]) => k === manifestKey)).toHaveLength(1);
    expect(archiveStore.raw.get(`grids/v1/production/${model}/${buildId}/manifest.json`)?.bytes).toEqual(new Uint8Array(original.bytes));
    const generations = [...archiveStore.raw].filter(([k]) => /^(runs|profiles)\//.test(k) && k.endsWith('/manifest.json'));
    expect(generations).toHaveLength(2);
    for (const [, part] of generations) expect(JSON.parse(Buffer.from(part.bytes).toString()).sourceManifestSha256).toBe(sha256Hex(original.bytes));
    expect((await runArchiveCycle(options)).profilesExtracted).toEqual([]);
    expect(get.mock.calls.filter(([k]) => k === manifestKey)).toHaveLength(2);
  });

  it.each(['missing', 'malformed', 'oversized', 'identity', 'grid only', 'archived points'])('preserves writer attribution on %s input', async defect => {
    const options = regional(), { liveStore, archiveStore } = options;
    if (defect === 'archived points') await runArchiveCycle({ ...options, archiveRegionalGrids: false });
    if (defect === 'missing') {
      const get = liveStore.get;
      liveStore.get = (key, ...args) => key === manifestKey ? Promise.resolve(null) : get(key, ...args);
    } else if (defect === 'malformed' || defect === 'oversized') {
      liveStore.raw.get(manifestKey)!.bytes = defect === 'oversized' ? new Uint8Array(MAX_MANIFEST_BYTES + 1) : Buffer.from('{');
    } else {
      const other = createMemoryArchiveStore();
      seedSyntheticLiveModelBuild(other, 'gfs', buildId, '2026-12-14T12:00:00.000Z', '2026-12-15T12:00:00.000Z',
        { lon0: -79, lat0: 39.2, dx: 0.4, dy: -0.4 });
      liveStore.raw.set(manifestKey, other.raw.get(`builds/gfs/${buildId}/manifest.json`)!);
    }
    const summary = await runArchiveCycle({ ...options, extractPoints: defect !== 'grid only' });
    const failures = defect === 'missing' ? [] : defect === 'malformed' || defect === 'oversized' ? ['manifest']
      : defect === 'identity' ? ['grid', 'points'] : ['grid'];
    expect(summary.failures.map(f => f.split('(')[0])).toEqual(failures);
    expect(summary.gridsArchived).toEqual([]);
    expect(summary.pointsExtracted).toEqual([]);
    expect([...archiveStore.raw.keys()].some(k => k.startsWith('grids/'))).toBe(false);
  });

  it('keeps missing regional grids in the live backlog until committed, even across a deferred retry', async () => {
    const options = regional(), { liveStore: live, archiveStore: archive } = options;
    const get = vi.spyOn(live, 'get');
    const failed = await runArchiveCycle({ ...options, archiveStore: { ...archive, async put(key, ...args) {
      if (key.startsWith('grids/')) throw new Error('grid write interrupted');
      return archive.put(key, ...args);
    } } });
    expect(failed.failures).toEqual([expect.stringContaining('grid write interrupted')]);
    expect(failed.pointsExtracted).toHaveLength(1);
    const deferred = await runArchiveCycle({ ...options, maxDurationMs: 0 });
    expect(deferred.deferredBuilds).toBe(1);
    expect(get.mock.calls.filter(([k]) => k === manifestKey)).toHaveLength(1);
    for (const summary of [failed, deferred]) {
      expect(summary.models[model]).toMatchObject({ archivedBuilds: 0, recoverableBuilds: 1, expiringSoonBuilds: 1 });
      expect(summary).toMatchObject({ recoverableBuilds: 1, expiringSoonBuilds: 1 });
    }
    const disabled = await runArchiveCycle({ ...options, archiveRegionalGrids: false });
    expect(disabled.models[model]?.archivedBuilds).toBe(1);
    live.raw.delete(`catalog/${model}/latest.json`);
    get.mockClear();
    const rolledOff = await runArchiveCycle({ ...options, maxDurationMs: 0 });
    expect(get.mock.calls.some(([k]) => k === manifestKey)).toBe(false);
    expect(rolledOff.models[model]).toMatchObject({ archivedBuilds: 0, recoverableBuilds: 1, expiringSoonBuilds: 0 });
    const unavailable = async () => { throw new Error('metadata unavailable'); };
    const blockedGrids = { ...archive, head: (key: string) => key.startsWith('grids/') ? unavailable() : archive.head(key) };
    for (const cycle of [
      { archiveStore: blockedGrids },
      { maxDurationMs: 0, archiveStore: blockedGrids },
      { maxDurationMs: 0, liveStore: { ...live, head: unavailable } }
    ]) {
      const uncertain = await runArchiveCycle({ ...options, ...cycle });
      expect(uncertain.models[model]).toMatchObject({ archivedBuilds: 0, recoverableBuilds: 1 });
      expect(uncertain.failures).toContainEqual(expect.stringContaining('metadata unavailable'));
    }
    const recovered = await runArchiveCycle(options);
    expect(recovered.gridsArchived).toEqual([{ model, buildId }]);
    expect(recovered.pointsExtracted).toHaveLength(0);
    const complete = await runArchiveCycle({ ...options, maxDurationMs: 0 });
    for (const summary of [recovered, complete]) {
      expect(summary.models[model]).toMatchObject({ archivedBuilds: 1, recoverableBuilds: 0, expiringSoonBuilds: 0 });
      expect(summary).toMatchObject({ recoverableBuilds: 0, expiringSoonBuilds: 0 });
    }
    const head = vi.spyOn(archive, 'head');
    const historic = await runArchiveCycle({ ...options, now: () => Date.parse('2026-12-30T00:00:00Z') });
    expect(historic.models[model]?.archivedBuilds).toBe(1);
    expect(head.mock.calls.some(([key]) => key.startsWith('grids/'))).toBe(false);
  });

  it('drains ledgers, persists self-describing roster, archives regional WRF grids, and extracts points by urgency', async () => {
    const live = createMemoryArchiveStore();
    const archive = createMemoryArchiveStore();

    const wrfBuildId = '20261214T120000Z-11111111-1111-4111-8111-111111111111';
    const gfsBuildId = '20261214T060000Z-22222222-2222-4222-8222-222222222222';
    // Seed WRF around Northern Virginia center (38.7, -78.5) and GFS around (0, 0).
    seedSyntheticLiveModelBuild(live, 'wrf-va-1km', wrfBuildId, '2026-12-14T12:00:00.000Z', '2026-12-15T12:00:00.000Z', { lon0: -79.0, lat0: 39.2, dx: 0.4, dy: -0.4 });
    seedSyntheticLiveModelBuild(live, 'gfs', gfsBuildId, '2026-12-14T06:00:00.000Z', '2026-12-14T20:00:00.000Z', { lon0: -1.0, lat0: 6.0, dx: 1.0, dy: -1.0 });

    // Seed an optional rights-cleared active station inside GFS coverage.
    archive.raw.set('rosters/v1/production/stations-active.json', {
      bytes: Buffer.from(JSON.stringify([{
        sourceNetwork: 'madis',
        stationId: 'st-1',
        epochId: 'st-1-e1',
        lat: 5.2,
        lon: -0.2,
        elevationM: 120,
        sensorHeightM: 10,
        effectiveFrom: '2025-01-01T00:00:00.000Z',
        effectiveTo: null,
        isPrivate: false,
        gustWindowSeconds: 180,
        license: { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true }
      }])),
      etag: 'st-act'
    });

    const get = vi.spyOn(live, 'get');
    // Run 1: soft deadline 0ms still drains ledgers cleanly while deferring build capture!
    const deferred = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['wrf-va-1km', 'gfs'],
      includeLaunches: false,
      maxDurationMs: 0,
      now: () => Date.parse('2026-12-14T13:35:00.000Z')
    });
    expect(deferred.failures).toEqual([]);
    expect(deferred.deferredBuilds).toBe(2);
    expect(deferred.recoverableBuilds).toBe(2);
    expect(deferred.expiringSoonBuilds).toBe(1);
    expect(deferred.permanentlyLostBuilds).toBe(0);
    expect(deferred.newlyPermanentlyLostBuilds).toBe(0);
    expect(deferred.models['gfs']).toMatchObject({
      recoverableBuilds: 1,
      expiringSoonBuilds: 1,
      deferredBuilds: 1,
      permanentlyLostBuilds: 0
    });
    expect(deferred.models['wrf-va-1km']).toMatchObject({
      recoverableBuilds: 1,
      expiringSoonBuilds: 0,
      deferredBuilds: 1,
      permanentlyLostBuilds: 0
    });
    expect(deferred.gridsArchived).toHaveLength(0);

    // Run 2: full capture (wholeShardThresholdBytes=100 forces 'range' mode on GFS & WRF points).
    const summary = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['wrf-va-1km', 'gfs'],
      includeLaunches: false,
      wholeShardThresholdBytes: 100,
      now: () => Date.parse('2026-12-14T13:36:00.000Z')
    });

    expect(summary.failures).toEqual([]);
    expect(summary.deferredBuilds).toBe(0);
    for (const key of [`builds/gfs/${gfsBuildId}/manifest.json`, `builds/wrf-va-1km/${wrfBuildId}/manifest.json`]) {
      expect(get.mock.calls.filter(([k]) => k === key)).toEqual([[key, undefined, MAX_MANIFEST_BYTES, undefined]]);
    }
    expect(summary.recoverableBuilds).toBe(0);
    expect(summary.expiringSoonBuilds).toBe(0);
    expect(summary.permanentlyLostBuilds).toBe(0);
    expect(summary.newlyPermanentlyLostBuilds).toBe(0);
    // Only wrf-va-1km (wrf-zarr-v3) gets full-grid archive; gfs does not!
    expect(summary.gridsArchived).toEqual([{ model: 'wrf-va-1km', buildId: wrfBuildId }]);
    // Urgency ordering: gfs expires 2026-12-14T20:00Z before wrf-va-1km 2026-12-15T12:00Z!
    expect(summary.pointsExtracted.map(p => p.model)).toEqual(['gfs', 'wrf-va-1km']);
    expect(summary.pointsExtracted.every(p => p.readMode === 'range' && p.rowCount > 0)).toBe(true);

    // Verify self-describing roster coordinate snapshot round-trips from archiveStore.
    const snap = await readArchivedRosterCoordinates(archive, 'production', summary.rosterHash!);
    expect(snap.coordinateCount).toBeGreaterThan(1);

    // Verify adding a station at the exact same coordinate as an existing probe (wrf-va-1km luray: 38.665, -78.459)
    // updates attribution without triggering a 412 conflict on the identical coords/{rosterHash}.json.zst object!
    const prevRosterHash = summary.rosterHash!;
    archive.raw.set('rosters/v1/production/stations-active.json', {
      bytes: Buffer.from(JSON.stringify([
        {
          sourceNetwork: 'madis',
          stationId: 'st-1',
          epochId: 'st-1-e1',
          lat: 5.2,
          lon: -0.2,
          elevationM: 120,
          sensorHeightM: 10,
          effectiveFrom: '2025-01-01T00:00:00.000Z',
          effectiveTo: null,
          isPrivate: false,
          gustWindowSeconds: 180,
          license: { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true }
        },
        {
          sourceNetwork: 'noaa_awc',
          stationId: 'KLUR',
          epochId: 'klur-e1',
          lat: 38.665,
          lon: -78.459,
          elevationM: 280,
          sensorHeightM: 10,
          effectiveFrom: '2025-01-01T00:00:00.000Z',
          effectiveTo: null,
          isPrivate: false,
          gustWindowSeconds: 600,
          license: { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true }
        }
      ])),
      etag: 'st-act-2'
    });
    const attrChangedRun = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['wrf-va-1km', 'gfs'],
      includeLaunches: false,
      now: () => Date.parse('2026-12-14T13:40:00.000Z')
    });
    expect(attrChangedRun.failures).toEqual([]);
    expect(attrChangedRun.rosterHash).toBe(prevRosterHash);

    // Tampered attribution content with spoofed self-reported attributionHash is caught on next head-hit verification!
    const attrKeys = [...archive.raw.keys()].filter(k => k.startsWith('rosters/v1/production/attribution/'));
    const latestAttrKey = attrKeys[attrKeys.length - 1]!;
    const origAttrBytes = archive.raw.get(latestAttrKey)!.bytes;
    const expectedAttrHash = latestAttrKey.split('/').pop()!.replace(/\.json\.zst$/, '');
    const spoofedAttr = zstdCompressSync(Buffer.from(JSON.stringify({
      version: 1,
      rosterHash: prevRosterHash,
      attributionHash: expectedAttrHash,
      sourceCounts: { probes: 0, stations: 0, pge: 0, osm: 0 },
      sources: { probes: [], stationCoordIds: [], pgeCoordIds: [], osmCoordIds: [] }
    }), 'utf8'));
    archive.raw.set(latestAttrKey, { bytes: new Uint8Array(spoofedAttr), etag: 'tampered-attr' });
    const tamperedAttrRun = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      now: () => Date.parse('2026-12-14T13:41:00.000Z')
    });
    expect(tamperedAttrRun.failures).toEqual([expect.stringContaining('attribution content digest mismatch')]);
    archive.raw.set(latestAttrKey, { bytes: origAttrBytes, etag: 'restored-attr' });

    // Verify clean-room restore works on the archived regional WRF grid!
    const restored = await restoreGridSample({
      archiveStore: archive,
      environment: 'production',
      model: 'wrf-va-1km',
      buildId: wrfBuildId,
      lat: 38.7,
      lon: -78.5
    });
    expect(restored.frames['f001']!['wind-10m-u']!.status).toBe('valid');

    // Run 3: idempotent re-run skips already-archived grids and point generations.
    const replay = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['wrf-va-1km', 'gfs'],
      includeLaunches: false,
      wholeShardThresholdBytes: 100,
      now: () => Date.parse('2026-12-15T07:35:00.000Z')
    });
    expect(replay.failures).toEqual([]);
    expect(replay.gridsArchived).toHaveLength(0);
    expect(replay.pointsExtracted).toHaveLength(0);

    // Rolled-off recoverable build (in pointer.activations, omitted from pointer.retained -> expiresAt undefined) sorts FIRST
    // and a new roster preserves already-archived buildId's original generation.
    const rolledOffBuildId = '20261214T180000Z-33333333-3333-4333-8333-333333333333';
    seedSyntheticLiveModelBuild(live, 'gfs', rolledOffBuildId, '2026-12-14T18:00:00.000Z', '2026-12-16T18:00:00.000Z', { lon0: -1.0, lat0: 6.0, dx: 1.0, dy: -1.0 });
    const rolledOffPointer: StoredModelPointer = {
      version: 1,
      model: 'gfs',
      latestBuildId: gfsBuildId,
      retained: [{ buildId: gfsBuildId, manifestKey: `builds/gfs/${gfsBuildId}/manifest.json`, cycle: '2026-12-14T06:00:00.000Z', expiresAt: '2026-12-16T06:00:00.000Z' }],
      epoch: 1,
      nextSeq: 3,
      activations: [
        { seq: 2, buildId: rolledOffBuildId, cycle: '2026-12-14T18:00:00.000Z', kind: 'publish', intentAt: '2026-12-14T18:10:00.000Z' },
        { seq: 1, buildId: gfsBuildId, cycle: '2026-12-14T06:00:00.000Z', kind: 'publish', intentAt: '2026-12-14T06:00:00.000Z' }
      ]
    };
    live.raw.set('catalog/gfs/latest.json', { bytes: encodeBoundedJson(rolledOffPointer, MAX_MANIFEST_BYTES), etag: 'ptr-gfs-2' });

    // Add a new station so rosterHash changes: already-archived gfsBuildId must NOT be re-extracted,
    // while new rolledOffBuildId IS extracted under the updated roster.
    archive.raw.set('rosters/v1/production/stations-active.json', {
      bytes: Buffer.from(JSON.stringify([{
        sourceNetwork: 'madis',
        stationId: 'st-2',
        epochId: 'st-2-e1',
        lat: 5.1,
        lon: -0.1,
        elevationM: 110,
        sensorHeightM: 10,
        effectiveFrom: '2025-01-01T00:00:00.000Z',
        effectiveTo: null,
        isPrivate: false,
        gustWindowSeconds: 180,
        license: { allowRetention: true, allowEvaluation: true, allowMlTraining: true, allowRedistribution: true }
      }])),
      etag: 'st-act-3'
    });

    const lateRun = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      now: () => Date.parse('2026-12-15T08:35:00.000Z')
    });
    expect(lateRun.failures).toEqual([]);
    // Only the new recoverable rolledOffBuildId is extracted; already-archived gfsBuildId keeps its existing generation.
    expect(lateRun.pointsExtracted.map(p => p.buildId)).toEqual([rolledOffBuildId]);
    const gfsGenerations = [...archive.raw.keys()].filter(k => k.startsWith(`runs/production/gfs/${gfsBuildId}/`) && k.endsWith('/manifest.json'));
    expect(gfsGenerations).toHaveLength(1);
  });

  it('flags newly permanently_lost builds as failures once while continuing to report historical permanentlyLostBuilds', async () => {
    const live = createMemoryArchiveStore();
    const archive = createMemoryArchiveStore();
    const lostBuildId = '20261214T000000Z-44444444-4444-4444-8444-444444444444';
    const pointer: StoredModelPointer = {
      version: 1,
      model: 'gfs',
      latestBuildId: lostBuildId,
      retained: [{ buildId: lostBuildId, manifestKey: `builds/gfs/${lostBuildId}/manifest.json`, cycle: '2026-12-14T00:00:00.000Z', expiresAt: '2026-12-14T12:00:00.000Z' }],
      epoch: 1,
      nextSeq: 2,
      activations: [{ seq: 1, buildId: lostBuildId, cycle: '2026-12-14T00:00:00.000Z', kind: 'publish', intentAt: '2026-12-14T00:05:00.000Z' }]
    };
    live.raw.set('catalog/gfs/latest.json', { bytes: encodeBoundedJson(pointer, MAX_MANIFEST_BYTES), etag: 'ptr-lost' });

    const first = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      extractPoints: false,
      now: () => Date.parse('2026-12-14T13:00:00.000Z')
    });
    expect(first.permanentlyLostBuilds).toBe(1);
    expect(first.newlyPermanentlyLostBuilds).toBe(1);
    expect(first.failures).toEqual([`permanently_lost(gfs/${lostBuildId})`]);

    const second = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      extractPoints: false,
      now: () => Date.parse('2026-12-14T14:00:00.000Z')
    });
    expect(second.permanentlyLostBuilds).toBe(1);
    expect(second.newlyPermanentlyLostBuilds).toBe(0);
    expect(second.failures).toEqual([]);
  });
});
