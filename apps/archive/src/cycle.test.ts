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
import { readCompactionCheckpoint } from './compact-checkpoint.js';
import { compactPointGenerations, resolveLatestCompactionCatalog } from './compact.js';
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

  it.each(['missing', 'malformed', 'oversized', 'identity', 'grid only', 'archived points'])('preserves checkpoint and writer attribution on %s input', async defect => {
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
    const summary = await runArchiveCycle({ ...options, autoCompactYesterday: true, extractPoints: defect !== 'grid only' });
    const failures = defect === 'missing' ? [] : defect === 'malformed' || defect === 'oversized' ? ['manifest']
      : defect === 'identity' ? ['grid', 'points'] : ['grid'];
    expect(summary.failures.map(f => f.split('(')[0])).toEqual(failures);
    expect(summary.gridsArchived).toEqual([]);
    expect(summary.pointsExtracted).toEqual([]);
    expect([...archiveStore.raw.keys()].some(k => k.startsWith('grids/'))).toBe(false);
    const checkpoint = await readCompactionCheckpoint(archiveStore, 'production', model);
    expect(checkpoint !== null).toBe(['grid only', 'archived points', 'missing'].includes(defect));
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

  it('drains ledgers, persists self-describing roster, archives regional WRF grids, extracts points by urgency, and compacts UTC days', async () => {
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

    // Run 2: full capture + UTC-day compaction (wholeShardThresholdBytes=100 forces 'range' mode on GFS & WRF points).
    const summary = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['wrf-va-1km', 'gfs'],
      includeLaunches: false,
      wholeShardThresholdBytes: 100,
      compactDate: '2026-12-14',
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
    expect(summary.compactions).toHaveLength(2);

    // Verify self-describing roster coordinate snapshot round-trips from archiveStore.
    const snap = await readArchivedRosterCoordinates(archive, 'production', summary.rosterHash!);
    expect(snap.coordinateCount).toBeGreaterThan(1);

    // A prior manual partition can lock a generation outside the discovery window.
    const key = [...archive.raw.keys()].find(k => k.startsWith(`runs/production/gfs/${gfsBuildId}/`) && k.endsWith('/manifest.json'))!;
    const partitionKey = '2026-12-01';
    await compactPointGenerations({
      archiveStore: archive, environment: 'production', model: 'gfs', partitionKey, sourceManifestKeys: [key],
      spatialCellByCoordId: new Map(snap.coordinates.map(c => [c.coordId, c.spatialCellId]))
    });
    const repeat = await runArchiveCycle({
      liveStore: live, archiveStore: archive, environment: 'production', models: ['gfs'],
      includeLaunches: false, compactDate: partitionKey, now: () => Date.parse('2026-12-14T13:37:00Z')
    });
    expect(repeat.failures).toEqual([]);
    expect(repeat.compactions).toEqual([expect.objectContaining({ partitionKey, seq: 1 })]);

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

    // Verify compaction catalog committed for 2026-12-14.
    const gfsCat = await resolveLatestCompactionCatalog(archive, 'production', 'gfs', '2026-12-14');
    expect(gfsCat?.seq).toBe(1);

    // Run 3: idempotent re-run skips already-archived grids and point generations, and autoCompactYesterday self-heals >= 06:00 UTC!
    const replay = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['wrf-va-1km', 'gfs'],
      includeLaunches: false,
      wholeShardThresholdBytes: 100,
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-15T07:35:00.000Z')
    });
    expect(replay.failures).toEqual([]);
    expect(replay.gridsArchived).toHaveLength(0);
    expect(replay.pointsExtracted).toHaveLength(0);
    // Yesterday (2026-12-14) was already compacted at seq 1, so autoCompactYesterday skips re-compacting cleanly!
    expect(replay.compactions).toHaveLength(0);

    // Rolled-off recoverable build (in pointer.activations, omitted from pointer.retained -> expiresAt undefined) sorts FIRST
    // AND re-compaction with a new roster + late-arriving build preserves already-compacted buildId's original generation!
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
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-15T08:35:00.000Z')
    });
    expect(lateRun.failures).toEqual([]);
    // Only the new recoverable rolledOffBuildId is extracted; already-archived gfsBuildId keeps its existing generation.
    expect(lateRun.pointsExtracted.map(p => p.buildId)).toEqual([rolledOffBuildId]);
    const gfsGenerations = [...archive.raw.keys()].filter(k => k.startsWith(`runs/production/gfs/${gfsBuildId}/`) && k.endsWith('/manifest.json'));
    expect(gfsGenerations).toHaveLength(1);
    // Auto-compaction merged late arrival into seq 2 without Duplicate buildId error!
    expect(lateRun.compactions).toEqual([expect.objectContaining({ model: 'gfs', partitionKey: '2026-12-14', seq: 2 })]);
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

  it.each(['legacy', '2026-1214T060000Z', '202612-14T060000Z', '20260230T060000Z-22222222-2222-4222-8222-222222222222'])('lists the shared date window and undated ledger entry %s', async id => {
    const archive = createMemoryArchiveStore();
    const options = {
      liveStore: createMemoryArchiveStore(), archiveStore: archive, environment: 'production', models: ['gfs'],
      extractPoints: false, autoCompactYesterday: true
    } as const;
    const prefix = 'runs/production/gfs/';
    await runArchiveCycle({ ...options, now: () => Date.parse('2026-12-14T06:35:00Z') });
    for (const stamp of ['20251215T', '20261212T', '20261214T', '2026-12-18T', '20261219T']) {
      archive.raw.set(`${prefix}${stamp}000000Z-old/hash/points.bin`, { bytes: new Uint8Array(), etag: 'x' });
    }
    seedSyntheticLiveModelBuild(options.liveStore, 'gfs', id, '2026-12-14T06:00:00Z', '2026-12-17T06:00:00Z',
      { lon0: -1, lat0: 6, dx: 1, dy: -1 });
    archive.raw.set(`${prefix}${id}/hash/points.bin`, { bytes: new Uint8Array(), etag: 'x' });
    const returned: string[] = [];
    const list = archive.list;
    archive.list = async (...args) => {
      const result = await list(...args);
      if (!args[2]?.delimiter) {
        returned.push(...result.filter(i => i.key.startsWith(prefix)).map(i => i.key.slice(prefix.length).split(/[T/]/)[0]!));
      }
      return result;
    };
    const cycle = await runArchiveCycle({ ...options, now: () => Date.parse('2026-12-16T06:35:00Z') });
    expect(cycle.failures).toEqual([]);
    expect(returned.sort()).toEqual(['2026-12-18', '20261212', '20261214', id.split('T')[0]].sort());
  });

  it('persists compaction checkpoints for daily compaction, multi-day catch-up across empty days, bounded catch-up, failures, and idempotent re-runs', async () => {
    const live = createMemoryArchiveStore();
    const archive = createMemoryArchiveStore();
    const gfsGrid = { lon0: -1.0, lat0: 6.0, dx: 1.0, dy: -1.0 };

    const activations: StoredModelPointer['activations'] = [];
    const seedAndExtractDay = async (utcDate: string, runAt: string): Promise<string> => {
      const compactDay = utcDate.replaceAll('-', '');
      const buildId = `${compactDay}T060000Z-${compactDay}-1111-4111-8111-111111111111`;
      const cycle = `${utcDate}T06:00:00.000Z`;
      const expiresAt = new Date(Date.parse(cycle) + 24 * 3_600_000).toISOString();
      seedSyntheticLiveModelBuild(live, 'gfs', buildId, cycle, expiresAt, gfsGrid);
      const seq = activations.length + 1;
      activations.unshift({ seq, buildId, cycle, kind: 'publish', intentAt: cycle });
      const pointer: StoredModelPointer = {
        version: 1,
        model: 'gfs',
        latestBuildId: buildId,
        retained: [{ buildId, manifestKey: `builds/gfs/${buildId}/manifest.json`, cycle, expiresAt }],
        epoch: 1,
        nextSeq: seq + 1,
        activations: [...activations]
      };
      live.raw.set('catalog/gfs/latest.json', { bytes: encodeBoundedJson(pointer, MAX_MANIFEST_BYTES), etag: `ptr-gfs-${seq}` });
      const extracted = await runArchiveCycle({
        liveStore: live,
        archiveStore: archive,
        environment: 'production',
        models: ['gfs'],
        includeLaunches: false,
        autoCompactYesterday: false,
        now: () => Date.parse(runAt)
      });
      expect(extracted.failures).toEqual([]);
      expect(extracted.pointsExtracted).toHaveLength(1);
      return buildId;
    };

    // Seed active station inside GFS coverage so point extraction produces rows.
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

    // 1. Normal daily compaction persists checkpoint for yesterday (2026-12-10).
    await seedAndExtractDay('2026-12-10', '2026-12-10T07:00:00.000Z');
    const day1 = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-11T06:35:00.000Z')
    });
    expect(day1.failures).toEqual([]);
    expect(day1.compactions).toEqual([expect.objectContaining({ model: 'gfs', partitionKey: '2026-12-10', seq: 1 })]);
    const cp1 = await readCompactionCheckpoint(archive, 'production', 'gfs');
    expect(cp1).toMatchObject({ lastCompactedDate: '2026-12-10', status: 'compacted', revision: 1 });

    // 2. Idempotent re-run on the same day skips re-compacting and does not append a redundant checkpoint revision.
    const day1Rerun = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-11T18:35:00.000Z')
    });
    expect(day1Rerun.failures).toEqual([]);
    expect(day1Rerun.compactions).toEqual([]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toEqual(cp1);

    // 3. Multi-day missed schedule with bounded catch-up and an empty day (2026-12-12 has zero builds).
    await seedAndExtractDay('2026-12-11', '2026-12-11T07:00:00.000Z');
    await seedAndExtractDay('2026-12-13', '2026-12-13T07:00:00.000Z');
    await seedAndExtractDay('2026-12-14', '2026-12-14T07:00:00.000Z');

    // Run on 2026-12-15 (yesterday = 2026-12-14) with maxCompactDaysPerCycle = 2 -> processes 2026-12-11 (compacted) and 2026-12-12 (empty).
    const catchup1 = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      maxCompactDaysPerCycle: 2,
      now: () => Date.parse('2026-12-15T06:35:00.000Z')
    });
    expect(catchup1.failures).toEqual([]);
    expect(catchup1.compactions).toEqual([expect.objectContaining({ model: 'gfs', partitionKey: '2026-12-11', seq: 1 })]);
    expect(await resolveLatestCompactionCatalog(archive, 'production', 'gfs', '2026-12-10')).toMatchObject({ seq: 1 });
    expect(await resolveLatestCompactionCatalog(archive, 'production', 'gfs', '2026-12-12')).toBeNull();
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toMatchObject({
      lastCompactedDate: '2026-12-12',
      status: 'empty',
      revision: 3
    });

    // Next bounded run catches up 2026-12-13 and 2026-12-14 without duplicating already-compacted dates.
    const catchup2 = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      maxCompactDaysPerCycle: 2,
      now: () => Date.parse('2026-12-15T18:35:00.000Z')
    });
    expect(catchup2.failures).toEqual([]);
    expect(catchup2.compactions.map(c => ({ partitionKey: c.partitionKey, seq: c.seq }))).toEqual([
      { partitionKey: '2026-12-13', seq: 1 },
      { partitionKey: '2026-12-14', seq: 1 }
    ]);
    const cpCaughtUp = await readCompactionCheckpoint(archive, 'production', 'gfs');
    expect(cpCaughtUp).toMatchObject({ lastCompactedDate: '2026-12-14', status: 'compacted', revision: 5 });

    // Idempotent re-run once caught up does no extra compaction and writes no new checkpoint revision.
    const catchupRerun = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      maxCompactDaysPerCycle: 2,
      now: () => Date.parse('2026-12-15T19:35:00.000Z')
    });
    expect(catchupRerun.failures).toEqual([]);
    expect(catchupRerun.compactions).toEqual([]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toEqual(cpCaughtUp);

    // 4. Failure on an intermediate date halts checkpoint advancement before that date so the next run retries it.
    await seedAndExtractDay('2026-12-15', '2026-12-15T07:00:00.000Z');
    const build16 = await seedAndExtractDay('2026-12-16', '2026-12-16T07:00:00.000Z');
    await seedAndExtractDay('2026-12-17', '2026-12-17T07:00:00.000Z');

    const points16Key = [...archive.raw.keys()].find(k => k.startsWith(`runs/production/gfs/${build16}/`) && k.endsWith('.json.zst'))!;
    const origPoints16 = archive.raw.get(points16Key)!;
    archive.raw.set(points16Key, { bytes: Buffer.from('corrupt'), etag: 'tampered-points16' });

    const partialFail = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-18T06:35:00.000Z')
    });
    expect(partialFail.compactions).toEqual([expect.objectContaining({ model: 'gfs', partitionKey: '2026-12-15', seq: 1 })]);
    expect(partialFail.failures).toEqual([expect.stringContaining('compact(gfs/2026-12-16)')]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toMatchObject({
      lastCompactedDate: '2026-12-15',
      status: 'compacted'
    });
    expect(await resolveLatestCompactionCatalog(archive, 'production', 'gfs', '2026-12-17')).toBeNull();

    // Restore 2026-12-16 points and re-run -> retries 2026-12-16 and finishes 2026-12-17 cleanly.
    archive.raw.set(points16Key, origPoints16);
    const recovered = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-18T18:35:00.000Z')
    });
    expect(recovered.failures).toEqual([]);
    expect(recovered.compactions.map(c => ({ partitionKey: c.partitionKey, seq: c.seq }))).toEqual([
      { partitionKey: '2026-12-16', seq: 1 },
      { partitionKey: '2026-12-17', seq: 1 }
    ]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toMatchObject({
      lastCompactedDate: '2026-12-17',
      status: 'compacted'
    });
  });

  it.each([
    ['empty', '18:35', '2026-12-15T19:35:00Z', 7, 1],
    ['compacted', '18:35', '2026-12-16T01:35:00Z', 1, 2],
    ['empty', '19:35', '2026-12-15T20:35:00Z', 7, 1],
    ['compacted', null, '2026-12-15T20:35:00Z', 1, 2]
  ] as const)('compacts late rows on a previously %s day (failure at %s)', async (status, failure, recovery, maxDays, seq) => {
    const live = createMemoryArchiveStore(), archive = createMemoryArchiveStore();
    const run = (at: string, autoCompactYesterday = true, compactDate?: string) => runArchiveCycle({
      liveStore: live, archiveStore: archive, environment: 'production', models: ['gfs'], includeLaunches: false,
      autoCompactYesterday, compactDate, maxCompactDaysPerCycle: maxDays, now: () => Date.parse(at)
    });
    const checkpoint = () => readCompactionCheckpoint(archive, 'production', 'gfs');
    const day = '2026-12-14';
    const grid = { lon0: -118, lat0: 34, dx: 1, dy: -1 };
    const initial = '20261214T060000Z-14141414-1111-4111-8111-111111111111';
    const late = '20261215T070000Z-15151515-1111-4111-8111-111111111111';
    const expiresAt = '2026-12-17T06:00:00Z';
    if (status === 'compacted') seedSyntheticLiveModelBuild(live, 'gfs', initial, day + 'T06:00:00Z', expiresAt, grid);
    expect((await run('2026-12-15T06:35:00Z')).failures).toEqual([]);
    expect(await checkpoint()).toMatchObject({ lastCompactedDate: day, status });
    if (failure !== '18:35') expect((await run('2026-12-15T18:35:00Z')).failures).toEqual([]);

    seedSyntheticLiveModelBuild(live, 'gfs', late, day + 'T18:00:00Z', expiresAt, grid, seq);
    if (failure) {
      const key = `builds/gfs/${late}/surfaces/fine/samples/g0-b0.bin`;
      const shard = live.raw.get(key)!;
      live.raw.delete(key);
      const failed = await run(`2026-12-15T${failure}:00Z`, failure === '18:35');
      expect(failed.failures).toEqual([expect.stringContaining(`points(gfs/${late})`)]);
      expect(await checkpoint()).toMatchObject({ lastCompactedDate: day, status, retry: true });
      live.raw.set(key, shard);
    }
    const recovered = await run(recovery, false);
    expect(recovered).toMatchObject({ failures: [], compactions: [] });
    expect(recovered.pointsExtracted).toEqual([expect.objectContaining({ buildId: late, rowCount: 1 })]);
    const pending = await checkpoint();
    expect(pending).toMatchObject({ lastCompactedDate: day, status, retry: true });
    const rawKey = [...archive.raw.keys()].find(k => k.startsWith(`runs/production/gfs/${late}/`) && k.endsWith('/points.json.zst'))!;
    const raw = sha256Hex(archive.raw.get(rawKey)!.bytes);
    expect((await run('2026-12-16T04:35:00Z', false, '2026-12-11')).failures).toEqual([]);
    expect(await checkpoint()).toEqual(pending);

    const tomorrow = await run('2026-12-16T06:35:00Z');
    expect(tomorrow.failures).toEqual([]);
    expect(tomorrow.compactions).toEqual([{ model: 'gfs', partitionKey: day, seq, totalRows: seq }]);
    expect(await checkpoint()).toMatchObject({ lastCompactedDate: maxDays === 1 ? day : '2026-12-15' });
    expect((await checkpoint())?.retry).toBeUndefined();
    const resumed = await run('2026-12-16T18:35:00Z');
    expect(resumed).toMatchObject({ failures: [], compactions: [] });
    const caughtUp = await checkpoint();
    expect(caughtUp).toMatchObject({ lastCompactedDate: '2026-12-15', status: 'empty' });
    expect((await run('2026-12-16T18:40:00Z')).compactions).toEqual([]);
    expect(await checkpoint()).toEqual(caughtUp);
    expect(await resolveLatestCompactionCatalog(archive, 'production', 'gfs', day)).toMatchObject({ seq });
    expect(sha256Hex(archive.raw.get(rawKey)!.bytes)).toBe(raw);
  });

  it('reuses the automatic checkpoint on a late first extraction and skips lookups for ordinary hourly runs', async () => {
    const live = createMemoryArchiveStore(), archive = createMemoryArchiveStore();
    const run = (at: string, autoCompactYesterday = false) => runArchiveCycle({
      liveStore: live, archiveStore: archive, environment: 'production', models: ['gfs'], includeLaunches: false,
      autoCompactYesterday, maxCompactDaysPerCycle: 1, now: () => Date.parse(at)
    });
    await run('2026-12-15T06:35:00Z', true);
    let reads = 0;
    const list = archive.list;
    archive.list = async (prefix, ...args) => {
      if (prefix.startsWith('compacted/v1/production/gfs/checkpoints/')) reads++;
      return list(prefix, ...args);
    };
    const grid = { lon0: -118, lat0: 34, dx: 1, dy: -1 };
    const expiresAt = '2026-12-17T06:00:00Z';
    seedSyntheticLiveModelBuild(live, 'gfs', '20261215T180000Z-15151515-1111-4111-8111-111111111111', '2026-12-15T18:00:00Z', expiresAt, grid);
    expect((await run('2026-12-16T01:35:00Z')).pointsExtracted).toHaveLength(1);
    expect(reads).toBe(0);
    seedSyntheticLiveModelBuild(live, 'gfs', '20261216T050000Z-16161616-1111-4111-8111-111111111111', '2026-12-14T18:00:00Z', expiresAt, grid, 2);
    const next = await run('2026-12-16T06:35:00Z', true);
    expect(next.failures).toEqual([]);
    expect(next.compactions).toEqual([{ model: 'gfs', partitionKey: '2026-12-14', seq: 1, totalRows: 1 }]);
    expect(reads).toBe(1);
    expect((await run('2026-12-16T07:35:00Z')).pointsExtracted).toEqual([]);
    expect(reads).toBe(1);
    expect((await run('2026-12-16T18:35:00Z', true)).compactions).toEqual([
      { model: 'gfs', partitionKey: '2026-12-15', seq: 1, totalRows: 1 }
    ]);
  });

  it('keeps a deferred recheck and rejects an unverified retry before moving the checkpoint', async () => {
    const archive = createMemoryArchiveStore(), live = createMemoryArchiveStore();
    const run = (at: string, maxDurationMs?: number) => runArchiveCycle({
      liveStore: live, archiveStore: archive, environment: 'production', models: ['gfs'], includeLaunches: false,
      autoCompactYesterday: true, maxDurationMs, now: () => Date.parse(at)
    });
    await run('2026-12-15T06:35:00Z');
    await run('2026-12-15T18:35:00Z', 0);
    const pending = await readCompactionCheckpoint(archive, 'production', 'gfs');
    expect(pending).toMatchObject({ lastCompactedDate: '2026-12-14', retry: true });
    const marker = archive.raw.get(`compacted/v1/production/gfs/checkpoints/retry-${pending!.revision}.json`)!;
    const metadata = marker.metadata;
    delete marker.metadata;
    const failed = await run('2026-12-16T06:35:00Z');
    expect(failed.failures).toEqual([expect.stringContaining('Invalid compaction retry')]);
    marker.metadata = metadata;
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toEqual(pending);
  });

  it('keeps every model’s first date when the cycle budget expires before compaction', async () => {
    const archive = createMemoryArchiveStore();
    const options = {
      liveStore: createMemoryArchiveStore(), archiveStore: archive, environment: 'production', models: ['gfs', 'icon-eu'],
      includeLaunches: false, autoCompactYesterday: true, maxCompactDaysPerCycle: 1
    } as const;
    const start = Date.parse('2026-12-15T18:35:00Z'), maxDurationMs = 2_100_000;
    let elapsed = 0;
    const first = await runArchiveCycle({ ...options, maxDurationMs, now: () => start + elapsed++ * maxDurationMs });
    expect(first.failures).toEqual([]);
    for (const model of options.models) expect(await readCompactionCheckpoint(archive, 'production', model)).toBeNull();

    const retry = await runArchiveCycle({ ...options, now: () => Date.parse('2026-12-16T06:35:00Z') });
    expect(retry.failures).toEqual([]);
    for (const model of options.models) {
      expect(await readCompactionCheckpoint(archive, 'production', model)).toMatchObject({
        lastCompactedDate: '2026-12-14', status: 'empty', revision: 1
      });
    }
  });

  it('starts empty history at yesterday even after a manual date override', async () => {
    const archive = createMemoryArchiveStore();
    const options = {
      liveStore: createMemoryArchiveStore(), archiveStore: archive, environment: 'production', models: ['gfs'],
      includeLaunches: false, autoCompactYesterday: true, now: () => Date.parse('2026-12-16T06:35:00Z')
    } as const;
    const manual = await runArchiveCycle({ ...options, compactDate: '2026-12-01' });
    expect(manual.failures).toEqual([]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toBeNull();
    expect((await runArchiveCycle(options)).failures).toEqual([]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toMatchObject({
      lastCompactedDate: '2026-12-15', status: 'empty', revision: 1
    });
  });

  it('does not advance compaction checkpoint when Phase 1, 2, or 3 extraction fails for a model', async () => {
    const live = createMemoryArchiveStore();
    const archive = createMemoryArchiveStore();
    const gfsGrid = { lon0: -1.0, lat0: 6.0, dx: 1.0, dy: -1.0 };

    const validStations = Buffer.from(JSON.stringify([{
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
    }]));
    archive.raw.set('rosters/v1/production/stations-active.json', { bytes: validStations, etag: 'st-ok' });

    const build14 = '20261214T060000Z-14141414-1111-4111-8111-111111111111';
    seedSyntheticLiveModelBuild(live, 'gfs', build14, '2026-12-14T06:00:00.000Z', '2026-12-16T06:00:00.000Z', gfsGrid);

    // Phase 1 ledger failure (corrupt live pointer) must not advance checkpoint.
    const origPtr = live.raw.get('catalog/gfs/latest.json')!;
    live.raw.set('catalog/gfs/latest.json', { bytes: Buffer.from('{bad'), etag: 'ptr-bad' });
    const p1Fail = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-15T06:35:00.000Z')
    });
    expect(p1Fail.failures).toEqual([expect.stringContaining('ledger(gfs)')]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toBeNull();
    live.raw.set('catalog/gfs/latest.json', origPtr);

    // Phase 2 roster failure (invalid stations-active.json) while extractPoints=true must not advance checkpoint.
    archive.raw.set('rosters/v1/production/stations-active.json', { bytes: Buffer.from('{bad'), etag: 'st-bad' });
    const p2Fail = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-15T06:36:00.000Z')
    });
    expect(p2Fail.failures).toEqual([expect.stringContaining('roster:')]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toBeNull();
    archive.raw.set('rosters/v1/production/stations-active.json', { bytes: validStations, etag: 'st-ok' });

    // Phase 3 point extraction failure (missing live sample shard) must not advance checkpoint.
    const fineShardKey = `builds/gfs/${build14}/surfaces/fine/samples/g0-b0.bin`;
    const origShard = live.raw.get(fineShardKey)!;
    live.raw.delete(fineShardKey);
    const p3Fail = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      autoCompactYesterday: true,
      now: () => Date.parse('2026-12-15T18:35:00.000Z')
    });
    expect(p3Fail.failures).toEqual([expect.stringContaining(`points(gfs/${build14})`)]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toBeNull();

    // Extraction recovers between automatic runs. The first pending date must survive midnight.
    live.raw.set(fineShardKey, origShard);
    const recovered = await runArchiveCycle({
      liveStore: live,
      archiveStore: archive,
      environment: 'production',
      models: ['gfs'],
      includeLaunches: false,
      now: () => Date.parse('2026-12-15T19:35:00.000Z')
    });
    expect(recovered.failures).toEqual([]);
    expect(recovered.pointsExtracted).toHaveLength(1);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toBeNull();
    const tomorrow = await runArchiveCycle({
      liveStore: live, archiveStore: archive, environment: 'production', models: ['gfs'], includeLaunches: false,
      autoCompactYesterday: true, maxCompactDaysPerCycle: 1, now: () => Date.parse('2026-12-16T06:35:00Z')
    });
    expect(tomorrow.failures).toEqual([]);
    expect(tomorrow.compactions).toEqual([expect.objectContaining({ model: 'gfs', partitionKey: '2026-12-14', seq: 1 })]);
    expect(await readCompactionCheckpoint(archive, 'production', 'gfs')).toMatchObject({
      lastCompactedDate: '2026-12-14',
      status: 'compacted',
      revision: 1
    });
  });
});
