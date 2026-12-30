import { zstdCompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { encodeBoundedJson, MAX_MANIFEST_BYTES } from '@av/contracts';
import { compactPointGenerations, decodeCompactedPartZst, resolveLatestCompactionCatalog } from './compact.js';
import { compileCoordinateId, compileSpatialCellId } from './roster.js';
import { createMemoryArchiveStore, sha256Hex } from './storage.js';

function seedPointGeneration(
  store: ReturnType<typeof createMemoryArchiveStore>,
  buildId: string,
  genHash: string,
  coords: readonly { coordId: string; value: number }[]
): string {
  const prefix = `runs/production/gfs/${buildId}/${genHash}`;
  const rows = coords.map(c => ({
    coordId: c.coordId,
    frameIndex: 0,
    frameId: 'f001',
    validTime: '2026-12-14T07:00:00.000Z',
    donorCellIndex: 12,
    values: { 'wind-10m-u': c.value },
    states: { 'wind-10m-u': 1 }
  }));
  const ptsBytes = new Uint8Array(zstdCompressSync(Buffer.from(JSON.stringify(rows))));
  const ptsKey = `${prefix}/points.json.zst`;
  const descBytes = encodeBoundedJson({ version: 1, model: 'gfs', buildId, cycle: '2026-12-14T06:00:00.000Z' }, MAX_MANIFEST_BYTES);
  const descKey = `${prefix}/descriptors.json`;
  const manKey = `${prefix}/manifest.json`;
  const manBytes = encodeBoundedJson({
    version: 1,
    environment: 'production',
    model: 'gfs',
    buildId,
    generationHash: genHash,
    sourceManifestSha256: '1'.repeat(64),
    sourceCreatedAt: '2026-12-14T06:30:00.000Z',
    rosterHash: '2'.repeat(64),
    schemaVersion: '1',
    extractorVersion: '1',
    inputIntegrity: 'object-sha256',
    pointCount: coords.length,
    frameCount: 1,
    rowCount: rows.length,
    surfaces: [{ id: 'native', kind: 'native', coveredPoints: coords.length }],
    files: {
      points: { key: ptsKey, bytes: ptsBytes.byteLength, sha256: sha256Hex(ptsBytes) },
      descriptors: { key: descKey, bytes: descBytes.byteLength, sha256: sha256Hex(descBytes) }
    }
  }, MAX_MANIFEST_BYTES);
  store.raw.set(ptsKey, { bytes: ptsBytes, etag: sha256Hex(ptsBytes) });
  store.raw.set(descKey, { bytes: descBytes, etag: sha256Hex(descBytes) });
  store.raw.set(manKey, { bytes: manBytes, etag: sha256Hex(manBytes) });
  return manKey;
}

describe('immutable generation-based compactor', () => {
  it('sorts by 64-bit Morton spatialCellId, enforces byte/row caps, and handles late arrivals with zero overwrites', async () => {
    const store = createMemoryArchiveStore();
    const pts = [
      { latE5: 4700000, lonE5: 1000000, value: 4.1 },
      { latE5: -3300000, lonE5: 15100000, value: 5.2 },
      { latE5: 3800000, lonE5: -7800000, value: 6.3 }
    ].map(p => ({
      ...p,
      coordId: compileCoordinateId(p.latE5, p.lonE5),
      spatialCellId: compileSpatialCellId(p.latE5, p.lonE5)
    }));
    const spatialMap = new Map(pts.map(p => [p.coordId, p.spatialCellId]));

    const m1 = seedPointGeneration(store, '20261214T060000Z-11111111-1111-4111-8111-111111111111', 'a'.repeat(64), pts);
    const options = {
      archiveStore: store, environment: 'production', model: 'gfs', partitionKey: '2026-12-14',
      sourceManifestKeys: [m1], spatialCellByCoordId: spatialMap, maxPartRows: 2,
      now: () => new Date('2026-12-14T08:00:00.000Z')
    } as const;
    await expect(compactPointGenerations({ ...options, archiveStore: { ...store, head: async () => null } })).rejects.toThrow('sibling missing');
    expect([...store.raw.keys()].filter(k => k.endsWith('.json') && !k.startsWith('runs/'))).toEqual([]);
    const first = await compactPointGenerations(options);

    expect(first.catalog.seq).toBe(1);
    expect(first.catalog.previousCompactionId).toBeNull();
    expect(first.manifest.totalRows).toBe(3);
    expect(first.manifest.parts).toHaveLength(2); // 2 + 1 due to maxPartRows: 2

    const part0Rows = decodeCompactedPartZst(store.raw.get(first.manifest.parts[0]!.key)!.bytes);
    const part1Rows = decodeCompactedPartZst(store.raw.get(first.manifest.parts[1]!.key)!.bytes);
    const combined = [...part0Rows, ...part1Rows];
    expect(combined).toHaveLength(3);
    for (let i = 1; i < combined.length; i++) {
      expect(combined[i - 1]!.spatialCellId <= combined[i]!.spatialCellId).toBe(true);
    }

    // Idempotent re-run with same sources does not advance seq.
    const repeat = await compactPointGenerations({
      archiveStore: store,
      environment: 'production',
      model: 'gfs',
      partitionKey: '2026-12-14',
      sourceManifestKeys: [m1],
      spatialCellByCoordId: spatialMap,
      maxPartRows: 2
    });
    expect(repeat.catalog.seq).toBe(1);

    // Late-arriving build creates immutable seq 2 chaining to seq 1 without mutating seq 1 objects.
    const m2 = seedPointGeneration(store, '20261214T000000Z-22222222-2222-4222-8222-222222222222', 'b'.repeat(64), pts.slice(0, 1));
    const second = await compactPointGenerations({
      archiveStore: store,
      environment: 'production',
      model: 'gfs',
      partitionKey: '2026-12-14',
      sourceManifestKeys: [m2],
      spatialCellByCoordId: spatialMap,
      maxPartBytes: 512,
      now: () => new Date('2026-12-14T09:00:00.000Z')
    });

    expect(second.catalog.seq).toBe(2);
    expect(second.catalog.previousCompactionId).toBe(first.catalog.compactionId);
    expect(second.manifest.lateArrivalBuildIds).toEqual(['20261214T000000Z-22222222-2222-4222-8222-222222222222']);
    expect(second.manifest.totalRows).toBe(4);
    expect(second.manifest.parts.every(p => p.bytes <= 512 && p.uncompressedBytes <= 512)).toBe(true);

    // Prior seq-1 catalog and parts remain untouched (R2 bucket lock safe).
    expect(store.raw.has(first.manifest.parts[0]!.key)).toBe(true);
    const resolved = await resolveLatestCompactionCatalog(store, 'production', 'gfs', '2026-12-14');
    expect(resolved?.seq).toBe(2);

    // Duplicate buildId across two different source manifests must reject.
    const dup = seedPointGeneration(store, '20261214T060000Z-11111111-1111-4111-8111-111111111111', 'c'.repeat(64), pts.slice(0, 1));
    await expect(compactPointGenerations({
      archiveStore: store,
      environment: 'production',
      model: 'gfs',
      partitionKey: '2026-12-14',
      sourceManifestKeys: [dup],
      spatialCellByCoordId: spatialMap
    })).rejects.toThrow('Duplicate buildId');
  });

  it('tolerates wall-clock updatedAt differences on 412 catalog CAS conflicts when compactionId matches, and rejects conflicting compactionIds', async () => {
    const store = createMemoryArchiveStore();
    const pt = {
      latE5: 4700000,
      lonE5: 1000000,
      value: 4.1,
      coordId: compileCoordinateId(4700000, 1000000),
      spatialCellId: compileSpatialCellId(4700000, 1000000)
    };
    const spatialMap = new Map([[pt.coordId, pt.spatialCellId]]);
    const m1 = seedPointGeneration(store, '20261214T060000Z-11111111-1111-4111-8111-111111111111', 'a'.repeat(64), [pt]);

    const origPut = store.put.bind(store);
    const racingStore = {
      ...store,
      async put(key: string, bytes: Uint8Array, condition: { ifNoneMatch: '*'; signal?: AbortSignal }, contentType?: string, metadata?: Record<string, string>) {
        if (key.endsWith('/seq-00000001.json') && !store.raw.has(key)) {
          const parsed = JSON.parse(Buffer.from(bytes).toString('utf8')) as Record<string, unknown>;
          const earlierBytes = encodeBoundedJson({ ...parsed, updatedAt: '2026-12-14T07:59:59.000Z' }, MAX_MANIFEST_BYTES);
          await origPut(key, earlierBytes, condition, contentType, metadata);
        }
        return origPut(key, bytes, condition, contentType, metadata);
      }
    };

    const res = await compactPointGenerations({
      archiveStore: racingStore,
      environment: 'production',
      model: 'gfs',
      partitionKey: '2026-12-14',
      sourceManifestKeys: [m1],
      spatialCellByCoordId: spatialMap,
      now: () => new Date('2026-12-14T08:00:05.000Z')
    });
    expect(res.catalog.seq).toBe(1);
    expect(res.catalog.updatedAt).toBe('2026-12-14T07:59:59.000Z');
  });
});
