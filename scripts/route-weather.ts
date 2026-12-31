import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { renderedFrames, type StoredModelPointer } from '@av/contracts';
import { encodeRouteWeatherIndex, legacyRouteWeatherPrefixes, routeRecordIndex, routeWeatherKey, routeWeatherLayout, routeWeatherPrefix, type RouteWeatherManifest } from '@av/contracts/route-weather';
import { runConcurrent } from '../apps/batch/src/concurrent.js';
import { writeImmutable } from '../apps/batch/src/immutable-upload.js';
import { pruneIndexedCopies } from '../apps/batch/src/indexed-copy-retention.js';
import { sha256 } from '../apps/batch/src/local-file.js';
import type { ObjectStorage } from '../apps/batch/src/storage.js';

/** An XC file written before `v4` keeps its `v3` copy, so the map and the finder follow one airspace rule (#1987). */
export async function needsRouteWeather(store: ObjectStorage, model: string, buildId: string, hasXc: boolean, signal?: AbortSignal): Promise<boolean> {
  const head = await store.head(routeWeatherKey(routeWeatherPrefix(model, buildId)), signal);
  if (!head) {
    const old = hasXc && await store.head(routeWeatherKey(routeWeatherPrefix(model, buildId, 'v3')), signal);
    return !(old && DIGEST.test(old.metadata?.sha256 ?? ''));
  }
  if (!DIGEST.test(head.metadata?.sha256 ?? '')) throw new Error('Missing route weather index digest');
  return false;
}
const DIGEST = /^[a-f0-9]{64}$/;

/** Stage one shard per file in forecast order, then pack its time windows in the reader's range order. */
export async function stageRouteWeather(
  store: ObjectStorage, manifest: RouteWeatherManifest, mapData: { bytes: number; sha256: string }, signal?: AbortSignal
) {
  const layout = routeWeatherLayout(manifest);
  if (!layout) return;
  const { width, height, columns, rows, windows, cellBytes, tile, hours, recordBytes, tilesPerPart } = layout;
  const rowBytes = tile * cellBytes, tileBytes = tile * rowBytes;
  const frames = renderedFrames(manifest).length, prefix = routeWeatherPrefix(manifest.model, manifest.buildId);
  const dir = await mkdtemp(join(tmpdir(), 'route-weather-'));
  const parts = Array.from({ length: layout.parts }, (_, part) => {
    const start = part * tilesPerPart, count = Math.min(tilesPerPart, columns * rows - start);
    return { part, start, count, path: join(dir, String(part)), hash: createHash('sha256') };
  });

  let next = 0, supported = true;
  async function onRouteFrame(frame: number, bytes: Uint8Array | undefined, error?: unknown) {
    if (error !== undefined) throw error;
    if (!supported) return;
    if (!bytes) { supported = false; return; }
    if (frame !== next || bytes.length !== width * height * cellBytes) throw new Error('Invalid route weather frame');
    next++;
    await runConcurrent(parts, 4, async ({ start, count, path, hash }) => {
      signal?.throwIfAborted();
      const packed = Buffer.alloc(count * tileBytes);
      for (let i = 0; i < count; i++) {
        const x = (start + i) % columns * tile, y = Math.floor((start + i) / columns) * tile;
        const length = Math.min(tile, width - x) * cellBytes;
        for (let r = 0; r < tile && y + r < height; r++) {
          const offset = ((y + r) * width + x) * cellBytes;
          packed.set(bytes.subarray(offset, offset + length), i * tileBytes + r * rowBytes);
        }
      }
      hash.update(packed);
      await writeFile(path, packed, { flag: 'a', signal });
    });
  }

  const publish = async () => {
    if (!supported) return;
    if (next !== frames) throw new Error('Incomplete route weather capture');
    const options = { contentType: 'application/octet-stream', signal, requireDigestMetadata: true };
    const written = await runConcurrent(parts, 3, async ({ part, path, count, hash }) => {
      const file = await readFile(path, { signal });
      if (file.length !== frames * count * tileBytes || sha256(file) !== hash.digest('hex')) throw new Error('Bad staged route weather');
      const bodies = new Array<Buffer>(count * windows);
      for (let i = 0; i < count; i++) {
        for (let w = 0; w < windows; w++) {
          const raw = Buffer.alloc(recordBytes), first = w * hours;
          for (let h = 0; h < hours && first + h < frames; h++) {
            const offset = ((first + h) * count + i) * tileBytes;
            file.copy(raw, h * tileBytes, offset, offset + tileBytes);
          }
          bodies[routeRecordIndex(layout, i, w, count)] = gzipSync(raw, { level: 1 });
        }
      }
      const records = bodies.map(body => ({ bytes: body.length, sha256: sha256(body) }));
      const receipt = await writeImmutable(store, routeWeatherKey(prefix, part), Buffer.concat(bodies), options);
      return { records, receipt };
    });
    const index = encodeRouteWeatherIndex(manifest, mapData, written.map(w => w.receipt), written.flatMap(w => w.records));
    await writeImmutable(store, routeWeatherKey(prefix), index, options);
    return { objects: parts.length + 1, bytes: written.reduce((sum, w) => sum + w.receipt.bytes, index.length) };
  };

  return { onRouteFrame, publish, close: () => rm(dir, { recursive: true, force: true }) };
}

/** The XC job is serialized per model. Never retire a directory before removing its top-level index. */
export async function pruneRouteWeather(
  store: ObjectStorage, before: StoredModelPointer, current: StoredModelPointer | null, buildId: string, signal?: AbortSignal
): Promise<number> {
  const indexFile = routeWeatherKey('').slice(1);
  // Transitional v3 + v2 + v1 drain during the route-weather/v4 rollout; remove legacy prefixes once `route-weather/v3/` is empty and `pnpm release:matrix` clears 'route weather v3' (not before 2027-01-08).
  let deleted = 0;
  for (const root of [routeWeatherPrefix(before.model, ''), ...legacyRouteWeatherPrefixes(before.model)]) {
    deleted += await pruneIndexedCopies(store, { root, indexFile, before, after: current, buildId, signal });
  }
  return deleted;
}
