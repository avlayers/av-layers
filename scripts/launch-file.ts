import { readFile } from 'node:fs/promises';
import type { ModelId } from '@av/contracts';
import { launchFileKey } from '@av/contracts/launch-file';
import { SITE_INDEX_SHA256, SITE_TILES } from '@av/client/site-version';
import { readBuildManifest } from '../apps/archive/src/build-reader.js';
import { buildLaunchFile } from '../apps/archive/src/launch-file.js';
import { loadLaunchCoordinates } from '../apps/archive/src/launches.js';
import { writeImmutable } from '../apps/batch/src/immutable-upload.js';
import { sha256 } from '../apps/batch/src/local-file.js';
import { readPointer } from '../apps/batch/src/publication.js';
import type { ObjectStorage } from '../apps/batch/src/storage.js';

interface LaunchFileOutcome {
  /** `present`: the build has its file already. `unavailable`: the pointer names no build. */
  status: 'written' | 'present' | 'unavailable';
  buildId?: string;
  launches?: number; tiles?: number; bytes?: number; largestTile?: number;
  /** What the shards cost to read. */
  reads?: number; readBytes?: number;
  /** Files of builds no longer retained, removed. */
  deleted?: number;
}

/** The named launches the app ships, by source. */
export async function siteLaunches() {
  const bytes = await readFile(new URL(`../apps/preview/public/sites/${SITE_TILES.version}/index.json`, import.meta.url));
  if (sha256(bytes) !== SITE_INDEX_SHA256) throw new Error('Site index differs from its published digest');
  return { sites: SITE_TILES.version, ...loadLaunchCoordinates(JSON.parse(bytes.toString('utf8'))).bySource };
}

/**
 * Writes the launch file (`@av/contracts/launch-file`) of `options.buildId`, or of the model's latest build without one,
 * unless it is there, then removes the files of builds the pointer no longer retains. Throws for a build it does not retain.
 */
export async function writeLaunchFile(store: ObjectStorage, model: ModelId, options: { buildId?: string; signal?: AbortSignal } = {}): Promise<LaunchFileOutcome> {
  const { signal } = options, { pointer } = await readPointer(store, model, signal);
  if (!pointer) return { status: 'unavailable' };
  const buildId = options.buildId ?? pointer.latestBuildId;
  if (!pointer.retained.some(item => item.buildId === buildId)) throw new Error(`Launch file build is not retained: ${buildId}`);
  const key = launchFileKey(model, buildId), written = await store.head(key, signal) ? null : await write();
  // Read again: a build published since is retained too, and only this job, one at a time a model, writes these files.
  const kept = (await readPointer(store, model, signal)).pointer?.retained.map(item => launchFileKey(model, item.buildId));
  const old = kept ? (await store.list(`launches/v1/${model}/`, signal)).map(object => object.key).filter(item => item !== key && !kept.includes(item)) : [];
  if (old.length) await store.delete(old, signal);
  return { status: written ? 'written' : 'present', buildId, ...written, deleted: old.length };

  async function write() {
    const { manifest } = await readBuildManifest(store, model, buildId, signal);
    let reads = 0, readBytes = 0;
    const { bytes, ...outcome } = await buildLaunchFile({ head: (...args) => store.head(...args), async get(...args) {
      const read = await store.get(...args);
      reads++; readBytes += read?.bytes.byteLength ?? 0;
      return read;
    } }, manifest, await siteLaunches(), signal);
    await writeImmutable(store, key, bytes, { contentType: 'application/octet-stream', signal, requireDigestMetadata: true });
    return { ...outcome, bytes: bytes.length, reads, readBytes };
  }
}
