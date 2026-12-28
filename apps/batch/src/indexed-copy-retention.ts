import type { StoredModelPointer } from '@av/contracts';
import type { ObjectStorage } from './storage.js';

/**
 * Build IDs an indexed weather copy protects under a single pointer for `buildId`:
 * the requested build, the pointer's latest build, and the newest retained build ID other than `buildId`
 * (build IDs begin with their UTC timestamp so lexicographic order is chronological).
 */
export function retainedIndexedCopies(pointer: StoredModelPointer, buildId: string): Set<string> {
  return new Set([
    buildId,
    pointer.latestBuildId,
    ...pointer.retained
      .map(item => item.buildId)
      .filter(id => id !== buildId)
      .sort()
      .slice(-1)
  ]);
}

/**
 * Pure retention decision across the starting and ending pointer reads of an indexed weather copy writer.
 * - If the pointer disappears (`after === null`), returns `null` so the caller deletes nothing.
 * - On stable `latestBuildId`, keeps `requestedBuildId`, ending `latestBuildId`, and the newest ending retained ID
 *   other than `requestedBuildId`.
 * - On changed `latestBuildId`, unions the starting set for `requestedBuildId` with the ending set for
 *   `after.latestBuildId`.
 */
export function indexedCopySurvivors(
  before: StoredModelPointer,
  after: StoredModelPointer | null,
  requestedBuildId: string
): Set<string> | null {
  if (!after) return null;
  if (before.latestBuildId === after.latestBuildId) return retainedIndexedCopies(after, requestedBuildId);
  return new Set([
    ...retainedIndexedCopies(before, requestedBuildId),
    ...retainedIndexedCopies(after, after.latestBuildId)
  ]);
}

/** True only for a copy's top-level index (`<root><buildId>/<indexFile>`), never a nested file with the same name. */
export function isTopLevelIndexedCopyIndex(root: string, key: string, indexFile: string): boolean {
  if (!root.endsWith('/') || !indexFile || indexFile.includes('/') || !key.startsWith(root)) return false;
  const rest = key.slice(root.length);
  const slash = rest.indexOf('/');
  return slash > 0 && rest.slice(slash + 1) === indexFile;
}

/**
 * Removes retired indexed copy objects in two phases: published top-level indexes first, then remaining payload parts.
 * A failed or aborted index deletion leaves payload objects intact.
 */
export async function deleteIndexedCopyObjects(
  store: ObjectStorage,
  root: string,
  indexFile: string,
  keys: readonly string[],
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted();
  if (!keys.length) return;
  const indexes: string[] = [];
  const parts: string[] = [];
  for (const key of keys) {
    if (isTopLevelIndexedCopyIndex(root, key, indexFile)) indexes.push(key);
    else parts.push(key);
  }
  if (indexes.length) await store.delete(indexes, signal);
  signal?.throwIfAborted();
  if (parts.length) await store.delete(parts, signal);
}

/**
 * Prunes unkept indexed weather copies under `root` using `indexedCopySurvivors` and index-first deletion.
 * Returns the number of deleted objects, or `0` when the ending pointer is missing.
 */
export async function pruneIndexedCopies(
  store: ObjectStorage,
  options: {
    root: string;
    indexFile: string;
    before: StoredModelPointer;
    after: StoredModelPointer | null;
    buildId: string;
    signal?: AbortSignal;
  }
): Promise<number> {
  const { root, indexFile, before, after, buildId, signal } = options;
  if (!root.endsWith('/')) throw new Error(`Indexed copy root must end with '/': ${root}`);
  if (!indexFile || indexFile.includes('/')) throw new Error(`Invalid indexed copy index filename: ${indexFile}`);
  signal?.throwIfAborted();
  const keep = indexedCopySurvivors(before, after, buildId);
  if (!keep) return 0;
  const listed = await store.list(root, signal);
  signal?.throwIfAborted();
  const old = listed
    .map(object => object.key)
    .filter(key => key.startsWith(root) && !keep.has(key.slice(root.length).split('/')[0]!));
  if (old.length) await deleteIndexedCopyObjects(store, root, indexFile, old, signal);
  return old.length;
}
