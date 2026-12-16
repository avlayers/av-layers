import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { buildIdSchema, encodeBoundedJson, modelIdSchema, parseBoundedJson, ResourceLimitError, type ModelId } from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import * as z from 'zod';
import { putImmutableVerified, sha256Hex, type ArchiveWriteStore } from './storage.js';

// A build ID appears once even across rollbacks. The public drain report enumerates every build.
const MAX_BYTES = 4 * 1024 * 1024, MAX_ROWS = 65_536, MAX_TOKENS = MAX_ROWS * 10;
const seq = z.number().int().positive();
const checkpointSchema = z.strictObject({
  version: z.literal(1), revision: seq, environment: z.enum(['staging', 'production']), model: modelIdSchema,
  builds: z.array(z.tuple([buildIdSchema, z.enum(['archived', 'permanently_lost', 'recoverable'])])),
  epochs: z.array(z.strictObject({
    epoch: seq, highestContiguousSeq: z.number().int().nonnegative(), lastSegmentKey: z.string().nullable(),
    // Grouped legacy segments that span a hole without filling it.
    sparse: z.array(z.string()),
    // [sequence, index in builds, receipt copied]
    entries: z.array(z.tuple([seq, z.number().int().nonnegative(), z.boolean()]))
  })).min(1)
});
export type Checkpoint = z.infer<typeof checkpointSchema>;
export type Epoch = Checkpoint['epochs'][number];

// An immutable revision can advance for a receipt or a build transition alone. Reverse order gives LIST MaxKeys=1.
const prefix = (environment: Environment, model: ModelId) => `ledger/v1/${environment}/${model}/checkpoints/seq-`;
const keyFor = ({ environment, model, revision }: Checkpoint) =>
  `${prefix(environment, model)}${String(Number.MAX_SAFE_INTEGER - revision).padStart(16, '0')}.json.zst`;

export const segmentPrefix = (environment: Environment, model: ModelId) => `ledger/v1/${environment}/${model}/segments/`;
export const segmentKey = (environment: Environment, model: ModelId, epoch: number, firstSeq: number, lastSeq: number) =>
  `${segmentPrefix(environment, model)}${epoch}-${String(firstSeq).padStart(10, '0')}-${String(lastSeq).padStart(10, '0')}.json`;

export function segmentRange(key: string) {
  const match = key.match(/-(\d+)-(\d+)\.json$/);
  if (!match) throw new Error(`Invalid ledger segment key: ${key}`);
  return { first: Number(match[1]), last: Number(match[2]) };
}

function validCursor({ epoch, entries, lastSegmentKey, sparse }: Epoch, environment: Environment, model: ModelId) {
  if (!entries.length) return lastSegmentKey === null && !sparse.length;
  if (!lastSegmentKey) return false;
  const seen = new Set(entries.map(([seq]) => seq));
  return [lastSegmentKey, ...sparse].every(key => {
    const { first, last } = segmentRange(key);
    return first <= last && seen.has(first) && seen.has(last) && key === segmentKey(environment, model, epoch, first, last);
  });
}

export function coverage({ epoch, entries }: Epoch, nextSeq = 1) {
  const gaps = [];
  let expected = 1;
  for (const [seq] of entries) {
    if (seq < expected) throw new Error('Unordered ledger activation');
    if (seq > expected) gaps.push({ epoch, firstMissingSeq: expected, lastMissingSeq: seq - 1 });
    expected = seq + 1;
  }
  if (nextSeq > expected) gaps.push({ epoch, firstMissingSeq: expected, lastMissingSeq: nextSeq - 1 });
  return { gaps, highestContiguousSeq: (gaps[0]?.firstMissingSeq ?? expected) - 1 };
}

export async function readCheckpoint(store: ArchiveWriteStore, environment: Environment, model: ModelId, signal?: AbortSignal): Promise<Checkpoint> {
  const [latest] = await store.list(prefix(environment, model), signal, { limit: 1 });
  if (!latest) return { version: 1, revision: 0, environment, model, builds: [], epochs: [] };
  const { key } = latest;
  const object = await store.get(key, undefined, MAX_BYTES, signal);
  if (!object || (await store.head(key, signal))?.metadata?.sha256 !== sha256Hex(object.bytes)) throw new Error(`Unverified ledger checkpoint: ${key}`);
  const bytes = zstdDecompressSync(object.bytes, { maxOutputLength: MAX_BYTES });
  const state = checkpointSchema.parse(parseBoundedJson(bytes, MAX_TOKENS, MAX_ROWS));
  const valid = state.environment === environment && state.model === model && keyFor(state) === key
    && new Set(state.builds.map(([id]) => id)).size === state.builds.length
    && state.epochs.every((entry, i) => entry.epoch > (state.epochs[i - 1]?.epoch ?? 0)
      && entry.highestContiguousSeq === coverage(entry).highestContiguousSeq
      && entry.entries.every(([, index]) => index < state.builds.length)
      && validCursor(entry, environment, model));
  if (!valid) throw new Error(`Invalid ledger checkpoint: ${key}`);
  return state;
}

/** Returns 'conflict' when another writer took this revision with a different snapshot. Rebase on its verified state. */
export async function appendCheckpoint(store: ArchiveWriteStore, state: Checkpoint, signal?: AbortSignal): Promise<'written' | 'conflict' | 'skipped-limit'> {
  state.revision = seq.parse(state.revision + 1);
  const key = keyFor(state);
  let bytes: Uint8Array;
  try {
    bytes = zstdCompressSync(encodeBoundedJson(state, MAX_BYTES, MAX_TOKENS, MAX_ROWS));
    if (bytes.byteLength > MAX_BYTES) return 'skipped-limit';
  } catch (error) {
    // Segments and markers are authoritative. Keep replaying the tail from the last snapshot that fit.
    if (error instanceof ResourceLimitError) return 'skipped-limit';
    throw error;
  }
  try {
    await putImmutableVerified(store, key, bytes, 'application/zstd', signal);
    return 'written';
  } catch (error) {
    signal?.throwIfAborted();
    if (await store.head(key, signal)) return 'conflict';
    throw error;
  }
}
