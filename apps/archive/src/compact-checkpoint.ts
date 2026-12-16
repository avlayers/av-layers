import { encodeBoundedJson, MAX_MANIFEST_BYTES, modelIdSchema, parseBoundedJson, type ModelId } from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import * as z from 'zod';
import { putImmutableVerified, sha256Hex, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

export const DEFAULT_MAX_COMPACT_DAYS_PER_CYCLE = 7;

const DAY_MS = 86_400_000;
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

type CompactionCheckpoint = z.infer<typeof compactionCheckpointSchema>;

// Reverse-ordered revisions give a single-key `LIST limit=1` lookup for the latest checkpoint.
const prefix = (environment: Environment, model: ModelId) =>
  `compacted/v1/${environment}/${model}/checkpoints/seq-`;

const keyFor = (environment: Environment, model: ModelId, revision: number) =>
  `${prefix(environment, model)}${String(Number.MAX_SAFE_INTEGER - revision).padStart(16, '0')}.json`;

function addUtcDays(utcDate: string, days: number): string {
  return new Date(Date.parse(`${utcDate}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Plan ordered UTC dates to compact up through `yesterdayUtcDate`.
 * - No checkpoint yet: compact `[yesterdayUtcDate]`.
 * - Checkpoint behind `yesterdayUtcDate`: iterate missed dates strictly after the checkpoint up through `yesterdayUtcDate`, bounded to `maxDays`.
 * - Checkpoint at `yesterdayUtcDate`: re-check `[yesterdayUtcDate]` so same-day late arrivals self-heal idempotently.
 * - Checkpoint ahead of `yesterdayUtcDate`: nothing to compact.
 */
export function planCompactionDates(
  lastCompactedDate: string | null,
  yesterdayUtcDate: string,
  maxDays: number = DEFAULT_MAX_COMPACT_DAYS_PER_CYCLE
): string[] {
  if (!isValidUtcDateString(yesterdayUtcDate)) {
    throw new Error(`Invalid yesterdayUtcDate (expected valid UTC YYYY-MM-DD): ${yesterdayUtcDate}`);
  }
  if (!Number.isSafeInteger(maxDays) || maxDays < 1) {
    throw new RangeError(`Invalid maxCompactDaysPerCycle (expected positive safe integer): ${maxDays}`);
  }
  if (lastCompactedDate === null || lastCompactedDate === yesterdayUtcDate) {
    return [yesterdayUtcDate];
  }
  if (!isValidUtcDateString(lastCompactedDate)) {
    throw new Error(`Invalid lastCompactedDate (expected valid UTC YYYY-MM-DD): ${lastCompactedDate}`);
  }
  if (lastCompactedDate > yesterdayUtcDate) {
    return [];
  }
  const dates: string[] = [];
  let cursor = addUtcDays(lastCompactedDate, 1);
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
  const [latest] = await store.list(prefix(environment, model), signal, { limit: 1 });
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
  return state;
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
    if (
      base
      && (base.lastCompactedDate > lastCompactedDate
        || (base.lastCompactedDate === lastCompactedDate && (base.status === status || base.status === 'compacted')))
    ) {
      return base;
    }
    const next: CompactionCheckpoint = {
      version: 1,
      revision: (base?.revision ?? 0) + 1,
      environment,
      model,
      lastCompactedDate,
      status,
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
