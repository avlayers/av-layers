import { zstdCompressSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { forEachGenerationPointsPart, parseArchiveGenerationManifest } from './extract.js';
import { forEachArchivedProfilesPart, parseProfileArchiveManifest } from './profiles.js';
import { createMemoryArchiveStore, sha256Hex } from './storage.js';

it.each(['points', 'profiles'])('checks %s part integrity in order with consumer backpressure', async kind => {
  const store = createMemoryArchiveStore(), get = vi.spyOn(store, 'get');
  const buildId = '20261214T060000Z-11111111-1111-4111-8111-111111111111', generationHash = 'a'.repeat(64);
  const base = {
    version: 1, environment: 'production', model: 'gfs', buildId, generationHash, rosterHash: 'b'.repeat(64),
    sourceManifestSha256: 'c'.repeat(64), schemaVersion: '1', extractorVersion: '1'
  };
  const time = '2026-12-14T06:00:00.000Z', points = kind === 'points';
  const prefix = points ? `runs/production/gfs/${buildId}/${generationHash}` : `profiles/v1/production/gfs/${buildId}/gen-${generationHash}`;
  const bytes = zstdCompressSync(Buffer.from(points ? '[{}]' : '{"rows":[{}]}'));
  const part = { key: `${prefix}/${kind}.json.zst`, bytes: bytes.length, sha256: sha256Hex(bytes) };
  const next = { ...part, key: `${prefix}/${kind}-part-0001.json.zst` };
  const read = (first = part, rowCount = 2, consume = () => Promise.resolve(), signal?: AbortSignal) => points
    ? forEachGenerationPointsPart(store, parseArchiveGenerationManifest(Buffer.from(JSON.stringify({
        ...base, rowCount, sourceCreatedAt: time, inputIntegrity: 'object-sha256', pointCount: 2, frameCount: 1, surfaces: [],
        files: { points: first, additionalPoints: [next], descriptors: { ...part, key: `${prefix}/descriptors.json` } }
      }))), consume, signal)
    : forEachArchivedProfilesPart(store, parseProfileArchiveManifest(Buffer.from(JSON.stringify({
        ...base, rowCount, cycle: time, extractedAt: time, integrity: 'object-sha256', readMode: 'whole', donorCount: 2, rosterCount: 2,
        files: { profiles: first, additionalProfiles: [next] }
      }))), consume, signal);
  await expect(read(next)).rejects.toThrow('key outside prefix');
  await expect(read({ ...part, bytes: (points ? 64 : 128) * 1024 * 1024 + 1 })).rejects.toThrow('size budget');
  expect(get).not.toHaveBeenCalled();
  await expect(read()).rejects.toThrow('missing or corrupt');
  for (const corrupt of [bytes.subarray(1), Buffer.alloc(bytes.length)]) {
    store.raw.set(part.key, { bytes: corrupt, etag: 'corrupt' });
    await expect(read()).rejects.toThrow('missing or corrupt');
  }
  for (const { key } of [part, next]) store.raw.set(key, { bytes, etag: 'ok' });
  await expect(read(part, 1)).rejects.toThrow('rowCount mismatch');
  get.mockClear();
  const controller = new AbortController();
  await expect(read(part, 2, async () => controller.abort(new Error('stop')), controller.signal)).rejects.toThrow('stop');
  expect(get.mock.calls).toEqual([[part.key, undefined, bytes.length, controller.signal]]);
  get.mockClear();
  await expect(read(part, 2, async () => {
    await new Promise(resolve => setImmediate(resolve));
    expect(get).toHaveBeenCalledTimes(1);
    throw new Error('consumer failed');
  })).rejects.toThrow('consumer failed');
  expect(get).toHaveBeenCalledTimes(1);
});
