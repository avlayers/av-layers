import { DAY_MS } from '@av/contracts/time';
import { encodeBoundedJson, MAX_MANIFEST_BYTES, modelIdSchema, parseBoundedJson, type ModelId } from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import * as z from 'zod';
import { putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

export const DEFAULT_MAX_COMPACT_DAYS_PER_CYCLE = 7;

const MAX_CHECKPOINT_RETRIES = 4;

export function isValidUtcDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

const utcDateSchema = z.string().refine(isValidUtcDateString, 'Expected valid UTC YYYY-MM-DD');
const environmentSchema = z.enum(['staging', 'production']);
const revisionSchema = z.number().int().positive();

const compactionCheckpointSchema = z.strictObject({
  version: z.literal(1),
  revision: revisionSchema,
  environment: environmentSchema,
  model: modelIdSchema,
  lastCompactedDate: utcDateSchema,
  status: z.enum(['compacted', 'empty']),
  updatedAt: z.string().datetime()
});

type CompactionCheckpoint = z.infer<typeof compactionCheckpointSchema> & { retry?: true };

// Reverse-ordered revisions give a single-key `LIST limit=1` lookup for the latest checkpoint.
const prefix = (environment: Environment, model: ModelId) =>
  `compacted/v1/${environment}/${model}/checkpoints/`;

const keyFor = (environment: Environment, model: ModelId, revision: number) =>
  `${prefix(environment, model)}seq-${String(Number.MAX_SAFE_INTEGER - revision).padStart(16, '0')}.json`;

// The next successful revision retires this retry even when the partition was already compacted.
const retryKey = ({ environment, model, revision }: CompactionCheckpoint) =>
  `${prefix(environment, model)}retry-${revision}.json`;

export async function deferCompactionRecheck(store: ArchiveWriteStore, checkpoint: CompactionCheckpoint, signal?: AbortSignal) {
  const bytes = encodeBoundedJson(checkpoint.lastCompactedDate, MAX_MANIFEST_BYTES);
  await putImmutableVerified(store, retryKey(checkpoint), bytes, 'application/json', signal);
}

function addUtcDays(utcDate: string, days: number): string {
  return new Date(Date.parse(`${utcDate}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

// Only consulted until the first successful checkpoint. Keep this date distinct from any completed day.
export async function initialCompactionDate(store: ArchiveWriteStore, environment: Environment, model: ModelId, yesterday: string, signal?: AbortSignal) {
  const key = `${prefix(environment, model)}first.json`;
  const first = await store.get(key, undefined, MAX_MANIFEST_BYTES, signal);
  if (!first) {
    await putImmutableVerified(store, key, encodeBoundedJson(yesterday, MAX_MANIFEST_BYTES), 'application/json', signal);
    return yesterday;
  }
  if ((await store.head(key, signal))?.metadata?.sha256 !== sha256Hex(first.bytes)) {
    throw new Error(`Unverified initial compaction date: ${key}`);
  }
  return utcDateSchema.parse(parseBoundedJson(first.bytes));
}

/** Retry the first pending day or catch up from a completed day. Recheck yesterday for late arrivals. */
export function planCompactionDates(
  lastCompactedDate: string | null,
  yesterdayUtcDate: string,
  maxDays: number = DEFAULT_MAX_COMPACT_DAYS_PER_CYCLE,
  firstPending = yesterdayUtcDate
): string[] {
  utcDateSchema.parse(yesterdayUtcDate);
  if (!Number.isSafeInteger(maxDays) || maxDays < 1) {
    throw new RangeError(`Invalid maxCompactDaysPerCycle (expected positive safe integer): ${maxDays}`);
  }
  if (lastCompactedDate === yesterdayUtcDate) return [yesterdayUtcDate];
  let cursor = lastCompactedDate === null ? utcDateSchema.parse(firstPending) : addUtcDays(utcDateSchema.parse(lastCompactedDate), 1);
  const dates: string[] = [];
  while (cursor <= yesterdayUtcDate && dates.length < maxDays) {
    dates.push(cursor);
    cursor = addUtcDays(cursor, 1);
  }
  return dates;
}

export async function readCompactionCheckpoint(
  store: ArchiveReadStore,
  environment: Environment,
  model: ModelId,
  signal?: AbortSignal
): Promise<CompactionCheckpoint | null> {
  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  const [latest] = await store.list(`${prefix(environment, model)}seq-`, signal, { limit: 1 });
  if (!latest) return null;
  const { key } = latest;
  const object = await store.get(key, undefined, MAX_MANIFEST_BYTES, signal);
  if (!object || (await store.head(key, signal))?.metadata?.sha256 !== sha256Hex(object.bytes)) {
    throw new Error(`Unverified compaction checkpoint: ${key}`);
  }
  const state = compactionCheckpointSchema.parse(parseBoundedJson(object.bytes));
  if (state.environment !== environment || state.model !== model || keyFor(environment, model, state.revision) !== key) {
    throw new Error(`Invalid compaction checkpoint: ${key}`);
  }
  const marker = retryKey(state);
  const retry = await store.get(marker, undefined, MAX_MANIFEST_BYTES, signal);
  if (!retry) return state;
  if (parseBoundedJson(retry.bytes) !== state.lastCompactedDate
    || (await store.head(marker, signal))?.metadata?.sha256 !== sha256Hex(retry.bytes)) {
    throw new Error(`Invalid compaction retry: ${marker}`);
  }
  return { ...state, retry: true };
}

export async function advanceCompactionCheckpoint(
  store: ArchiveWriteStore,
  environment: Environment,
  model: ModelId,
  lastCompactedDate: string,
  status: CompactionCheckpoint['status'],
  updatedAt: string,
  current?: CompactionCheckpoint | null,
  signal?: AbortSignal
): Promise<CompactionCheckpoint> {
  environmentSchema.parse(environment);
  modelIdSchema.parse(model);
  utcDateSchema.parse(lastCompactedDate);

  let base = current === undefined ? await readCompactionCheckpoint(store, environment, model, signal) : current;
  for (let attempt = 0; attempt < MAX_CHECKPOINT_RETRIES; attempt++) {
    if (base && base.lastCompactedDate > lastCompactedDate) return base;
    const sameDay = base?.lastCompactedDate === lastCompactedDate ? base : null;
    const nextStatus = sameDay?.status === 'compacted' ? sameDay.status : status;
    if (sameDay && !sameDay.retry && sameDay.status === nextStatus) return sameDay;
    const next: CompactionCheckpoint = {
      version: 1,
      revision: (base?.revision ?? 0) + 1,
      environment,
      model,
      lastCompactedDate,
      status: nextStatus,
      updatedAt
    };
    const key = keyFor(environment, model, next.revision);
    const bytes = encodeBoundedJson(next, MAX_MANIFEST_BYTES);
    try {
      await putImmutableVerified(store, key, bytes, 'application/json', signal);
      return next;
    } catch (error) {
      signal?.throwIfAborted();
      if (await store.head(key, signal)) {
        base = await readCompactionCheckpoint(store, environment, model, signal);
        continue;
      }
      throw error;
    }
  }
  throw new Error(
    `Failed to advance compaction checkpoint for ${environment}/${model} to ${lastCompactedDate} after ${MAX_CHECKPOINT_RETRIES} conflicts`
  );
}
