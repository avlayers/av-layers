import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelId } from '@av/contracts';
import { xcFileKey } from '@av/contracts/xc-file';
import { AIRSPACE_TILE_ZOOM, createXcAirspaceIndex, decodeAirspaceMvtTile, type DecodedAirspaceTile, type XcAirspaceIndex } from '../packages/xc/src/index.js';
import { readBuildManifest } from '../apps/archive/src/build-reader.js';
import { buildXcFile } from '../apps/archive/src/xc-file.js';
import { writeImmutable } from '../apps/batch/src/immutable-upload.js';
import { readPointer } from '../apps/batch/src/publication.js';
import type { ObjectStorage } from '../apps/batch/src/storage.js';

interface XcFileOutcome {
  /** `present`: the build has its XC file already. `unavailable`: no pointer or no map data. */
  status: 'written' | 'present' | 'unavailable';
  buildId?: string;
  reason?: string;
  tiles?: number;
  detailTiles?: number;
  frames?: number;
  bytes?: number;
  largestTile?: number;
  reads?: number;
  readBytes?: number;
  deleted?: number;
}

/**
 * Writes `xc/v1/{model}/{buildId}.bin` (`@av/contracts/xc-file`) of `options.buildId`, or of the model's latest build,
 * unless it is already present, then removes files of builds the pointer no longer retains.
 */
async function loadLocalAirspace(dir: string | undefined): Promise<XcAirspaceIndex | undefined> {
  if (!dir) return undefined;
  try {
    const keys: unknown = JSON.parse(await readFile(join(dir, 'tiles.json'), 'utf8'));
    if (!Array.isArray(keys)) return undefined;
    const T = 1 << AIRSPACE_TILE_ZOOM;
    const map = new Map<number, DecodedAirspaceTile>();
    for (const key of keys) {
      if (typeof key !== 'number' || !Number.isInteger(key) || key < 0) continue;
      const x = Math.floor(key / T), y = key % T;
      try {
        const bytes = await readFile(join(dir, String(AIRSPACE_TILE_ZOOM), String(x), `${y}.pbf`));
        map.set(key, decodeAirspaceMvtTile(bytes));
      } catch { /* tile omitted */ }
    }
    return map.size ? createXcAirspaceIndex(map) : undefined;
  } catch {
    return undefined;
  }
}

export async function writeXcFile(
  store: ObjectStorage,
  model: ModelId,
  options: { buildId?: string; airspaceDir?: string; signal?: AbortSignal } = {}
): Promise<XcFileOutcome> {
  const { signal } = options, { pointer } = await readPointer(store, model, signal);
  if (!pointer) return { status: 'unavailable', reason: 'no pointer' };
  const buildId = options.buildId ?? pointer.latestBuildId;
  const row = pointer.retained.find(item => item.buildId === buildId);
  if (!row) throw new Error(`XC file build is not retained: ${buildId}`);
  if (!row.mapData) return { status: 'unavailable', buildId, reason: 'no map data' };

  const key = xcFileKey(model, buildId);
  const written = await store.head(key, signal) ? null : await write(row.mapData);
  const retained = (await readPointer(store, model, signal)).pointer?.retained.map(item => xcFileKey(model, item.buildId));
  const old = retained ? (await store.list(`xc/v1/${model}/`, signal)).map(obj => obj.key).filter(item => item !== key && !retained.includes(item)) : [];
  if (old.length) await store.delete(old, signal);
  return { status: written ? 'written' : 'present', buildId, ...written, deleted: old.length };

  async function write(mapData: NonNullable<typeof row>['mapData'] & {}) {
    const [{ manifest }, airspace] = await Promise.all([
      readBuildManifest(store, model, buildId, signal),
      loadLocalAirspace(options.airspaceDir ?? (process.env.VITE_AIRSPACE ? join('output/airspace', process.env.VITE_AIRSPACE) : undefined))
    ]);
    let reads = 0, readBytes = 0;
    const { bytes, ...outcome } = await buildXcFile({
      head: (...args) => store.head(...args),
      async get(...args) {
        const read = await store.get(...args);
        reads++; readBytes += read?.bytes.byteLength ?? 0;
        return read;
      }
    }, manifest, mapData, signal, airspace);
    await writeImmutable(store, key, bytes, { contentType: 'application/octet-stream', signal, requireDigestMetadata: true });
    return { ...outcome, bytes: bytes.length, reads, readBytes };
  }
}
