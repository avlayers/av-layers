import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { MAX_MANIFEST_BYTES, type ModelId } from '@av/contracts';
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
  /** Bytes added to the launch history. */
  history?: number;
}

/**
 * The launch history: a build's launch file and its gzipped manifest, which outlive the build. The manifest has the frame times, map
 * hours, units and methods the file is read with. It is written last, so a build with one has both.
 */
export const launchHistoryKeys = (model: ModelId, buildId: string) =>
  ({ file: `history/v1/${model}/${buildId}.bin`, manifest: `history/v1/${model}/${buildId}.json.gz` });

/** The named launches the app ships, by source. */
export async function siteLaunches() {
  const bytes = await readFile(new URL(`../apps/preview/public/sites/${SITE_TILES.version}/index.json`, import.meta.url));
  if (sha256(bytes) !== SITE_INDEX_SHA256) throw new Error('Site index differs from its published digest');
  return { sites: SITE_TILES.version, ...loadLaunchCoordinates(JSON.parse(bytes.toString('utf8'))).bySource };
}

/**
 * Writes the launch file (`@av/contracts/launch-file`) of `options.buildId`, or of the model's latest build without one,
 * unless it is there, then removes the files of builds the pointer no longer retains. Throws for a build it does not retain.
 * With `history`, first copies every retained build's file that the launch history lacks, so a later run makes up for one that failed.
 */
export async function writeLaunchFile(store: ObjectStorage, model: ModelId, options: { buildId?: string; history?: boolean; signal?: AbortSignal } = {}): Promise<LaunchFileOutcome> {
  const { signal } = options, { pointer } = await readPointer(store, model, signal);
  if (!pointer) return { status: 'unavailable' };
  const buildId = options.buildId ?? pointer.latestBuildId;
  if (!pointer.retained.some(item => item.buildId === buildId)) throw new Error(`Launch file build is not retained: ${buildId}`);
  const key = launchFileKey(model, buildId), written = await store.head(key, signal) ? null : await write();
  // Read again: a build published since is retained too, and only this job, one at a time a model, writes these files.
  const retained = (await readPointer(store, model, signal)).pointer?.retained.map(item => item.buildId);
  const files = retained ? (await store.list(`launches/v1/${model}/`, signal)).map(object => object.key) : [];
  let history = 0;
  if (options.history) for (const id of retained ?? []) if (files.includes(launchFileKey(model, id))) history += await keep(id);
  const kept = retained?.map(id => launchFileKey(model, id)), old = kept ? files.filter(item => item !== key && !kept.includes(item)) : [];
  if (old.length) await store.delete(old, signal);
  return { status: written ? 'written' : 'present', buildId, ...written, deleted: old.length, ...options.history && { history } };

  /** Copies a build's file and manifest to the launch history unless they are there; returns the bytes added. */
  async function keep(id: string): Promise<number> {
    const to = launchHistoryKeys(model, id), from = launchFileKey(model, id);
    if (await store.head(to.manifest, signal)) return 0;
    const file = await store.get(from, undefined, undefined, signal), manifest = await store.get(`builds/${model}/${id}/manifest.json`, undefined, MAX_MANIFEST_BYTES, signal);
    // The pointer can still name a build whose objects cleanup removed.
    if (!file || !manifest) { console.error(`Launch history source missing: ${model}/${id}`); return 0; }
    const packed = gzipSync(manifest.bytes, { level: 9 });
    await writeImmutable(store, to.file, file.bytes, { contentType: 'application/octet-stream', signal, requireDigestMetadata: true });
    await writeImmutable(store, to.manifest, packed, { contentType: 'application/gzip', signal, requireDigestMetadata: true });
    return file.bytes.length + packed.length;
  }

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
