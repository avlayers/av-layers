import { createHash } from 'node:crypto';
import { encodeBoundedJson, parseBoundedJson, type ModelId, type StoredModelPointer } from '@av/contracts';
import { parseWindFrame, windDataSchema, windFrameLayout, windFrameParts } from '@av/contracts/wind-data';
import { SERIES_INDEX_JSON_TOKENS, SERIES_INDEX_LIMIT, seriesPartSlots, seriesPrefix, seriesWindow, windSeriesSchema, type WindSeries } from '@av/contracts/wind-series';
import { runConcurrent } from './concurrent.js';
import { writeImmutable } from './immutable-upload.js';
import { sha256 } from './local-file.js';
import { readPointer } from './publication.js';
import type { ObjectStorage } from './storage.js';

/**
 * Page-and-window jobs in flight: each holds a window of one published page (at most 6 × 21 MiB today) and one part.
 * A run that stops part way leaves its objects. They are a build's bytes under a build's key, so the next run proves
 * each by its hash and carries on: a copy too big for one run still converges.
 */
const JOBS = 3;
const FRAME_READS = 4;

interface WindSeriesOutcome {
  /** `written`: this build's copy is new. `present`: it was whole already. `unavailable`: nothing to copy, for `reason`. */
  status: 'written' | 'present' | 'unavailable';
  buildId?: string;
  reason?: string;
  objects: number;
  bytes: number;
  /** Objects of older builds' copies removed. */
  deleted: number;
}

/** A published object, whole, checked against the reference its parent names. */
async function published(store: ObjectStorage, key: string, ref: { bytes: number; sha256: string }, signal?: AbortSignal): Promise<Uint8Array> {
  const object = await store.get(key, undefined, ref.bytes, signal);
  signal?.throwIfAborted();
  if (!object || object.bytes.byteLength !== ref.bytes || sha256(object.bytes) !== ref.sha256) throw new Error(`Published object missing or changed: ${key}`);
  return object.bytes;
}

type Entry = StoredModelPointer['retained'][number];
async function copy(store: ObjectStorage, model: ModelId, entry: Entry & { mapData: NonNullable<Entry['mapData']> }, signal?: AbortSignal): Promise<Pick<WindSeriesOutcome, 'objects' | 'bytes'> | string> {
  const { buildId } = entry, prefix = seriesPrefix(model, buildId), source = `builds/${model}/${buildId}`;
  const root = windDataSchema.parse(parseBoundedJson(await published(store, `${source}/map-data.json`, entry.mapData, signal)));
  if (root.model !== model || root.buildId !== buildId) throw new Error('Map data identity mismatch');
  if (root.layout === 'heterogeneous') return 'frame layouts differ';
  const frames = await runConcurrent(root.frames, 8, async ref => {
    const frame = parseWindFrame(await published(store, `${source}/map-data/${ref.id}.json`, ref, signal));
    if (frame.frame !== ref.id) throw new Error('Map frame identity mismatch');
    // The layout, masks included, says which tile a chunk is: the API serves one layout a build on the same test.
    return { layout: JSON.stringify(windFrameLayout(frame)), parts: windFrameParts(frame).filter(part => part.kind !== 'wind') };
  }).then(all => all.some(frame => frame.layout !== all[0]!.layout) ? null : all.map(frame => frame.parts));
  if (!frames) return 'frame layouts differ';
  const kinds: WindSeries['kinds'] = frames[0]!.map(part => {
    const chunkBytes = part.shards[0]!.bytes / part.shards[0]!.count;
    if (!Number.isInteger(chunkBytes) || part.shards.some(shard => shard.bytes !== shard.count * chunkBytes)) throw new Error(`Uneven chunks: ${part.kind}`);
    const window = seriesWindow(chunkBytes);
    return { kind: part.kind, chunkBytes, window, slots: seriesPartSlots(chunkBytes), pages: part.shards.map(shard => ({ count: shard.count,
      windows: new Array<WindSeries['kinds'][number]['pages'][number]['windows'][number]>(Math.ceil(root.frames.length / window)) })) };
  });
  const jobs = kinds.flatMap((kind, k) => kind.pages.flatMap((stored, page) => Array.from(stored.windows, (_, window) => ({ k, page, window }))));
  let objects = 0, bytes = 0;
  await runConcurrent(jobs, JOBS, async ({ k, page, window }) => {
    const { kind, chunkBytes, slots, pages, window: size } = kinds[k]!, { count } = pages[page]!, first = window * size, held = Math.min(size, root.frames.length - first);
    const sources = await runConcurrent(Array.from({ length: held }, (_, i) => first + i), FRAME_READS, frame =>
      published(store, `${source}/map-data/${root.frames[frame]!.id}/${kind}-${page}.bin`, frames[frame]![k]!.shards[page]!, signal));
    const digests = new Uint8Array(count * 32), parts: Array<{ sha256: string; bytes: number }> = [];
    for (let from = 0; from < count; from += slots) {
      const part = new Uint8Array(Math.min(slots, count - from) * held * chunkBytes);
      for (let slot = from, offset = 0; offset < part.length; slot++) {
        const start = offset;
        for (const frame of sources) { part.set(frame.subarray(slot * chunkBytes, (slot + 1) * chunkBytes), offset); offset += chunkBytes; }
        digests.set(createHash('sha256').update(part.subarray(start, offset)).digest(), slot * 32);
      }
      const receipt = await writeImmutable(store, `${prefix}/${kind}/${window}/${page}-${parts.length}.bin`, part, { contentType: 'application/octet-stream', signal, requireDigestMetadata: true });
      parts.push({ sha256: receipt.sha256, bytes: receipt.bytes });
      objects++; bytes += part.length;
    }
    const index = await writeImmutable(store, `${prefix}/${kind}/${window}/${page}.idx`, digests, { contentType: 'application/octet-stream', signal, requireDigestMetadata: true });
    objects++; bytes += digests.length;
    pages[page]!.windows[window] = { indexSha256: index.sha256, parts };
  });
  const index = encodeBoundedJson(windSeriesSchema.parse({ version: 1, model, buildId, mapData: entry.mapData, frames: root.frames.map(frame => frame.id), kinds } satisfies WindSeries), SERIES_INDEX_LIMIT, SERIES_INDEX_JSON_TOKENS);
  await writeImmutable(store, `${prefix}/index.json`, index, { contentType: 'application/json', signal });
  return { objects: objects + 1, bytes: bytes + index.length };
}

/** The series copies a copy of `buildId` keeps: its own, the pointer's latest build, and the retained build before it (build ids begin with their time). */
export function seriesKept(pointer: StoredModelPointer, buildId: string): Set<string> {
  return new Set([buildId, pointer.latestBuildId, ...pointer.retained.map(item => item.buildId).filter(id => id !== buildId).sort().slice(-1)]);
}

/** Default object-age grace window for reconciling `series/v1/<model>/`: exceeds the 45-minute series workflow timeout. */
export const SERIES_SWEEP_GRACE_MS = 2 * 60 * 60 * 1000;

interface WindSeriesSweepOutcome {
  model: string;
  dryRun: boolean;
  observedAt: string;
  graceMs: number;
  latestBuildId: string | null;
  kept: string[];
  /** Unreferenced build prefixes skipped because at least one object is younger than `graceMs`. */
  skippedActive: string[];
  eligible: { builds: string[]; objects: number; bytes: number };
  deleted: number;
}

const MODEL_SLUG = /^[a-z0-9-]+$/;

async function deleteSeriesObjects(store: ObjectStorage, keys: readonly string[], signal?: AbortSignal): Promise<void> {
  // The index goes first: a copy without one is not served.
  const indexes = keys.filter(key => key.endsWith('/index.json'));
  if (indexes.length) await store.delete(indexes, signal);
  signal?.throwIfAborted();
  if (keys.length > indexes.length) await store.delete(keys.filter(key => !key.endsWith('/index.json')), signal);
}

/**
 * Reconciles `series/v1/<model>/` against live pointers, removing orphaned or retired prefixes whose objects are all
 * older than `graceMs`. Re-reads the pointer after listing so concurrent publication or rollback preserves active
 * copies; skips deletion if a live pointer disappears mid-sweep. Deletes `index.json` before data chunks.
 */
export async function sweepWindSeries(
  store: ObjectStorage,
  model: string,
  options: { dryRun?: boolean; graceMs?: number; now?: number; signal?: AbortSignal } = {}
): Promise<WindSeriesSweepOutcome> {
  if (!MODEL_SLUG.test(model)) throw new Error(`Invalid model ID: ${model}`);
  const graceMs = options.graceMs ?? SERIES_SWEEP_GRACE_MS;
  if (!Number.isFinite(graceMs) || graceMs < 0) throw new Error('Invalid grace window');
  const now = options.now ?? Date.now();
  const dryRun = options.dryRun ?? false;
  const { signal } = options;
  signal?.throwIfAborted();

  const { pointer: before } = await readPointer(store, model as ModelId, signal);
  signal?.throwIfAborted();
  const root = `series/v1/${model}/`;
  const objects = await store.list(root, signal);
  signal?.throwIfAborted();
  const { pointer: after } = await readPointer(store, model as ModelId, signal);
  signal?.throwIfAborted();

  const byBuild = new Map<string, typeof objects>();
  for (const object of objects) {
    const id = object.key.slice(root.length).split('/')[0]!;
    if (!id) continue;
    const group = byBuild.get(id) ?? [];
    group.push(object);
    byBuild.set(id, group);
  }

  // A pointer vanishing mid-sweep is ambiguous; preserve existing copies instead of deleting blindly.
  if (before && !after) {
    const kept = [...byBuild.keys()].filter(id => seriesKept(before, before.latestBuildId).has(id)).sort();
    return { model, dryRun, observedAt: new Date(now).toISOString(), graceMs, latestBuildId: null, kept, skippedActive: [], eligible: { builds: [], objects: 0, bytes: 0 }, deleted: 0 };
  }

  const keep = !after
    ? new Set<string>()
    : !before || before.latestBuildId === after.latestBuildId
      ? seriesKept(after, after.latestBuildId)
      : new Set([...seriesKept(before, before.latestBuildId), ...seriesKept(after, after.latestBuildId)]);

  const cutoff = now - graceMs;
  const kept: string[] = [], skippedActive: string[] = [], eligibleBuilds: string[] = [], toDelete: string[] = [];
  let eligibleBytes = 0;
  for (const [id, group] of byBuild) {
    if (keep.has(id)) { kept.push(id); continue; }
    if (group.some(object => object.lastModified.getTime() > cutoff)) { skippedActive.push(id); continue; }
    eligibleBuilds.push(id);
    for (const object of group) { toDelete.push(object.key); eligibleBytes += object.size ?? 0; }
  }
  kept.sort(); skippedActive.sort(); eligibleBuilds.sort();

  if (!dryRun && toDelete.length) await deleteSeriesObjects(store, toDelete, signal);
  return {
    model,
    dryRun,
    observedAt: new Date(now).toISOString(),
    graceMs,
    latestBuildId: after?.latestBuildId ?? null,
    kept,
    skippedActive,
    eligible: { builds: eligibleBuilds, objects: toDelete.length, bytes: eligibleBytes },
    deleted: dryRun ? 0 : toDelete.length
  };
}

/**
 * Writes the series copy (`@av/contracts/wind-series`) of `options.buildId` when the pointer retains it, otherwise the
 * model's latest published build, unless that copy is there. Then re-reads the pointer and removes the copies of every
 * build outside the union of what the starting and current pointers keep. Reads the pointer and the build's published
 * map data; writes only under `series/`.
 */
export async function writeWindSeries(store: ObjectStorage, model: ModelId, options: { buildId?: string; signal?: AbortSignal } = {}): Promise<WindSeriesOutcome> {
  const { signal } = options;
  const { pointer } = await readPointer(store, model, signal);
  if (!pointer) return { status: 'unavailable', reason: 'no published build', objects: 0, bytes: 0, deleted: 0 };
  if (options.buildId !== undefined && !pointer.retained.some(item => item.buildId === options.buildId)) throw new Error(`Series build is not retained: ${options.buildId}`);
  const buildId = options.buildId ?? pointer.latestBuildId, entry = pointer.retained.find(item => item.buildId === buildId);
  let outcome: Omit<WindSeriesOutcome, 'deleted'>;
  if (!entry?.mapData) outcome = { status: 'unavailable', buildId, reason: 'build has no map data', objects: 0, bytes: 0 };
  else if (await store.head(`${seriesPrefix(model, buildId)}/index.json`, signal)) outcome = { status: 'present', buildId, objects: 0, bytes: 0 };
  else {
    const written = await copy(store, model, { ...entry, mapData: entry.mapData }, signal);
    outcome = typeof written === 'string' ? { status: 'unavailable', buildId, reason: written, objects: 0, bytes: 0 } : { status: 'written', buildId, ...written };
  }
  const { pointer: current } = await readPointer(store, model, signal);
  if (!current) return { ...outcome, deleted: 0 };
  const keep = current.latestBuildId === pointer.latestBuildId
    ? seriesKept(current, buildId)
    : new Set([...seriesKept(pointer, buildId), ...seriesKept(current, current.latestBuildId)]);
  const root = `series/v1/${model}/`, old = (await store.list(root, signal)).map(object => object.key).filter(key => !keep.has(key.slice(root.length).split('/')[0]!));
  if (old.length) await deleteSeriesObjects(store, old, signal);
  return { ...outcome, deleted: old.length };
}
