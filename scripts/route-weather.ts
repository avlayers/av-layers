import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { renderedFrames, type ManifestV5, type StoredModelPointer } from '@av/contracts';
import {
  encodeRouteWeatherIndex, routeWeatherKey, routeWeatherLayout, routeWeatherPrefix,
  ROUTE_CELL_BYTES, ROUTE_HOURS, ROUTE_RECORD_BYTES, ROUTE_TILE, ROUTE_TILES_PER_PART
} from '@av/contracts/route-weather';
import { runConcurrent } from '../apps/batch/src/concurrent.js';
import { writeImmutable } from '../apps/batch/src/immutable-upload.js';
import { sha256 } from '../apps/batch/src/local-file.js';
import type { ObjectStorage } from '../apps/batch/src/storage.js';
import { seriesKept } from '../apps/batch/src/wind-series.js';

const TILE_ROW = ROUTE_TILE * ROUTE_CELL_BYTES, TILE_BYTES = ROUTE_TILE * TILE_ROW;

export async function needsRouteWeather(store: ObjectStorage, model: string, buildId: string, signal?: AbortSignal): Promise<boolean> {
  const head = await store.head(routeWeatherKey(routeWeatherPrefix(model, buildId)), signal);
  if (!head) return true;
  if (!/^[a-f0-9]{64}$/.test(head.metadata?.sha256 ?? '')) throw new Error('Missing route weather index digest');
  return false;
}

/** Stage one file per shard, in forecast order. Later, transpose one shard at a time into adjacent hours per tile. */
export async function stageRouteWeather(
  store: ObjectStorage, manifest: ManifestV5, mapData: { bytes: number; sha256: string }, signal?: AbortSignal
) {
  const layout = routeWeatherLayout(manifest);
  if (!layout) return;
  const { width, height, columns, rows, windows } = layout;
  const frames = renderedFrames(manifest).length, prefix = routeWeatherPrefix(manifest.model, manifest.buildId);
  const dir = await mkdtemp(join(tmpdir(), 'route-weather-'));
  const parts = Array.from({ length: layout.parts }, (_, part) => {
    const start = part * ROUTE_TILES_PER_PART, count = Math.min(ROUTE_TILES_PER_PART, columns * rows - start);
    return { part, start, count, path: join(dir, String(part)), hash: createHash('sha256') };
  });

  let next = 0, supported = true;
  async function onRouteFrame(frame: number, bytes: Uint8Array | undefined) {
    if (!supported) return;
    if (!bytes) { supported = false; return; }
    if (frame !== next++ || bytes.length !== width * height * ROUTE_CELL_BYTES) throw new Error('Invalid route weather frame');
    await runConcurrent(parts, 4, async ({ start, count, path, hash }) => {
      signal?.throwIfAborted();
      const packed = Buffer.alloc(count * TILE_BYTES);
      for (let i = 0; i < count; i++) {
        const x = (start + i) % columns * ROUTE_TILE, y = Math.floor((start + i) / columns) * ROUTE_TILE;
        const length = Math.min(ROUTE_TILE, width - x) * ROUTE_CELL_BYTES;
        for (let r = 0; r < ROUTE_TILE && y + r < height; r++) {
          const offset = ((y + r) * width + x) * ROUTE_CELL_BYTES;
          packed.set(bytes.subarray(offset, offset + length), i * TILE_BYTES + r * TILE_ROW);
        }
      }
      hash.update(packed);
      await writeFile(path, packed, { flag: 'a', signal });
    });
  }

  async function publish() {
    if (!supported) return;
    if (next !== frames) throw new Error('Incomplete route weather capture');
    const options = { contentType: 'application/octet-stream', signal, requireDigestMetadata: true };
    const written = await runConcurrent(parts, 3, async ({ part, path, count, hash }) => {
      const file = await readFile(path, { signal });
      if (file.length !== frames * count * TILE_BYTES || sha256(file) !== hash.digest('hex')) throw new Error('Bad staged route weather');
      const bodies: Buffer[] = [];
      for (let i = 0; i < count; i++) {
        for (let w = 0; w < windows; w++) {
          const raw = Buffer.alloc(ROUTE_RECORD_BYTES), first = w * ROUTE_HOURS;
          for (let h = 0; h < ROUTE_HOURS && first + h < frames; h++) {
            const offset = ((first + h) * count + i) * TILE_BYTES;
            file.copy(raw, h * TILE_BYTES, offset, offset + TILE_BYTES);
          }
          bodies.push(gzipSync(raw, { level: 1 }));
        }
      }
      const records = bodies.map(body => ({ bytes: body.length, sha256: sha256(body) }));
      const receipt = await writeImmutable(store, routeWeatherKey(prefix, part), Buffer.concat(bodies), options);
      return { records, receipt };
    });
    const index = encodeRouteWeatherIndex(manifest, mapData, written.map(w => w.receipt), written.flatMap(w => w.records));
    await writeImmutable(store, routeWeatherKey(prefix), index, options);
    return { objects: parts.length + 1, bytes: written.reduce((sum, w) => sum + w.receipt.bytes, index.length) };
  }

  return { onRouteFrame, publish, close: () => rm(dir, { recursive: true, force: true }) };
}

/** The XC job is serialized per model. Never retire a directory before removing its index. */
export async function pruneRouteWeather(
  store: ObjectStorage, before: StoredModelPointer, current: StoredModelPointer, buildId: string, signal?: AbortSignal
) {
  const root = routeWeatherPrefix(current.model, '');
  const keep = new Set([...seriesKept(before, buildId), ...seriesKept(current, buildId)]);
  const old = (await store.list(root, signal)).map(o => o.key).filter(key => !keep.has(key.slice(root.length).split('/')[0]!));
  for (const index of [true, false]) {
    const keys = old.filter(key => key.endsWith(routeWeatherKey('')) === index);
    if (keys.length) await store.delete(keys, signal);
  }
  return old.length;
}
