import { HOUR_MS } from '@av/contracts/time';
import {
  activationConfirmationKey, activationConfirmationSchema, encodeBoundedJson, MAX_POINTER_ACTIVATIONS, MAX_POINTER_BYTES,
  modelIdSchema, parseBoundedJson, pointerActivationSchema, storedModelPointerSchema,
  type ActivationConfirmation, type ModelId, type PointerActivation, type StoredModelPointer
} from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import * as z from 'zod';
import { appendCheckpoint, coverage, readCheckpoint, segmentKey, segmentPrefix, segmentRange, type Checkpoint, type Epoch } from './ledger-checkpoint.js';
import { putImmutableVerified, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const SEGMENT_LIMIT = 256 * 1024;
const CONFIRMATION_LIMIT = 8 * 1024;
export const expiresSoon = (expiresAt: string | undefined, now: number): boolean =>
  !!expiresAt && Date.parse(expiresAt) - now < 12 * HOUR_MS;

export const ledgerSegmentSchema = z.strictObject({
  version: z.literal(1),
  environment: z.enum(['staging', 'production']),
  model: modelIdSchema,
  epoch: z.number().int().positive(),
  firstSeq: z.number().int().positive(),
  lastSeq: z.number().int().positive(),
  entries: z.array(pointerActivationSchema).min(1)
});
export type LedgerSegment = z.infer<typeof ledgerSegmentSchema>;

interface SequenceGap {
  readonly epoch: number;
  readonly firstMissingSeq: number;
  readonly lastMissingSeq: number;
}

interface BuildArchiveStatus {
  readonly buildId: string;
  readonly status: 'archived' | 'recoverable' | 'permanently_lost';
  readonly expiresAt?: string;
  readonly expiringSoon: boolean;
  readonly newlyPermanentlyLost?: boolean;
}

export interface DrainLedgerResult {
  readonly model: ModelId;
  readonly epoch: number | null;
  readonly highestContiguousSeq: number;
  readonly segmentsWritten: number;
  readonly confirmationsCopied: number;
  readonly gaps: readonly SequenceGap[];
  readonly builds: readonly BuildArchiveStatus[];
  readonly checkpointSkipped?: 'size-limit';
}

const lostPrefix = (environment: Environment, model: ModelId) => `ledger/v1/${environment}/${model}/lost/`;
const lostKey = (environment: Environment, model: ModelId, buildId: string): string => {
  if (!buildId || buildId.includes('/') || buildId.includes('\\') || buildId === '.' || buildId === '..') {
    throw new RangeError(`Invalid buildId for lost marker: ${buildId}`);
  }
  return `${lostPrefix(environment, model)}${buildId}.json`;
};

async function readLivePointer(store: ArchiveReadStore, model: ModelId, signal?: AbortSignal): Promise<StoredModelPointer | null> {
  const object = await store.get(`catalog/${model}/latest.json`, undefined, MAX_POINTER_BYTES, signal);
  if (!object) return null;
  const pointer = storedModelPointerSchema.parse(parseBoundedJson(object.bytes));
  if (pointer.model !== model) throw new Error('Pointer model mismatch');
  return pointer;
}

interface DrainOptions {
  liveStore: ArchiveReadStore;
  archiveStore: ArchiveWriteStore;
  environment: Environment;
  model: ModelId;
  now?: number;
  signal?: AbortSignal;
}

const emptyEpoch = (epoch: number): Epoch => ({ epoch, highestContiguousSeq: 0, lastSegmentKey: null, sparse: [], entries: [] });

/** Old grouped segments can fill a gap even when their first activation predates it. */
async function segmentTail({ archiveStore, environment, model, signal }: DrainOptions, cursor: Epoch) {
  const prefix = `${segmentPrefix(environment, model)}${cursor.epoch}-`;
  const listed = await archiveStore.list(prefix, signal, { startAfter: cursor.lastSegmentKey ?? undefined });
  const keys = new Set(listed.map(item => item.key));
  const sparse = new Set(cursor.sparse);
  for (const gap of coverage(cursor).gaps) {
    const lower = Math.max(1, gap.firstMissingSeq - MAX_POINTER_ACTIVATIONS + 1);
    let startAfter = prefix + String(lower).padStart(10, '0');
    const end = prefix + String(gap.lastMissingSeq + 1).padStart(10, '0');
    for (;;) {
      const page = await archiveStore.list(prefix, signal, { startAfter, limit: MAX_POINTER_ACTIVATIONS });
      for (const { key } of page) {
        if (key >= end) break;
        if (key <= startAfter) throw new Error('Ledger listing did not advance');
        if (segmentRange(key).last >= gap.firstMissingSeq && !sparse.has(key)) keys.add(key);
        startAfter = key;
      }
      if (page.length < MAX_POINTER_ACTIVATIONS || page.at(-1)!.key >= end) break;
    }
  }
  return keys;
}

async function readSegment({ archiveStore, signal, environment, model }: DrainOptions, key: string, epoch: number) {
  const object = await archiveStore.get(key, undefined, SEGMENT_LIMIT, signal);
  if (!object) throw new Error(`Missing ledger segment: ${key}`);
  const segment = ledgerSegmentSchema.parse(parseBoundedJson(object.bytes));
  const { entries, firstSeq, lastSeq } = segment;
  if (segment.environment !== environment || segment.model !== model || segment.epoch !== epoch
    || key !== segmentKey(environment, model, epoch, firstSeq, lastSeq)
    || entries[0]!.seq !== firstSeq || entries.at(-1)!.seq !== lastSeq
    || entries.some((entry, i) => i && entry.seq <= entries[i - 1]!.seq)) {
    throw new Error(`Invalid ledger segment identity or sequence: ${key}`);
  }
  return entries;
}

/** A failed smoke check can leave long stretches without receipts. Skip those stretches in one seek. */
async function confirmPending(options: DrainOptions, cursor: Epoch, state: Checkpoint) {
  const { environment, model, archiveStore, liveStore, signal } = options;
  const pending = new Map<string, Epoch['entries'][number]>();
  for (const entry of cursor.entries) {
    if (entry[2]) continue;
    const [seq, index] = entry;
    pending.set(activationConfirmationKey(environment, model, cursor.epoch, seq, state.builds[index]![0]), entry);
  }
  let copied = 0, changed = false, next = '';
  for (const key of [...pending.keys()].sort()) {
    if (key < next) continue;
    const receipt = await liveStore.get(key, undefined, CONFIRMATION_LIMIT, signal);
    if (!receipt) {
      if (pending.size > MAX_POINTER_ACTIVATIONS) {
        const [candidate] = await liveStore.list(key.slice(0, key.lastIndexOf('/') + 1), signal, { startAfter: key, limit: 1 });
        if (!candidate) break;
        next = candidate.key;
      }
      continue;
    }
    const parsed = activationConfirmationSchema.parse(parseBoundedJson(receipt.bytes));
    if (activationConfirmationKey(parsed.environment, parsed.model, parsed.epoch, parsed.seq, parsed.buildId) !== key) {
      throw new Error(`Confirmation receipt identity mismatch: ${key}`);
    }
    const result = await putImmutableVerified(archiveStore, key, receipt.bytes, 'application/json', signal);
    if (result.written) copied++;
    pending.get(key)![2] = true;
    changed = true;
  }
  return { copied, changed };
}

async function drainEpoch(options: DrainOptions, cursor: Epoch, builds: Checkpoint['builds'], observe: (id: string) => number,
  activations: StoredModelPointer['activations'], now: number) {
  const { environment, model, archiveStore, signal } = options;
  const { epoch, entries } = cursor;
  const seen = new Map(entries.map(([seq, index]) => [seq, builds[index]![0]]));
  const fresh = (entry: PointerActivation) => {
    const id = seen.get(entry.seq);
    if (id && id !== entry.buildId) throw new Error(`Conflicting activation: ${epoch}-${entry.seq}`);
    return !id;
  };
  const add = async (key: string, rows: PointerActivation[]) => {
    if (!cursor.lastSegmentKey || key > cursor.lastSegmentKey) cursor.lastSegmentKey = key;
    for (const entry of rows.filter(fresh)) {
      const receipt = activationConfirmationKey(environment, model, epoch, entry.seq, entry.buildId);
      entries.push([entry.seq, observe(entry.buildId), !!await archiveStore.head(receipt, signal)]);
      seen.set(entry.seq, entry.buildId);
    }
  };
  const tail = await segmentTail(options, cursor);
  for (const key of tail) {
    const rows = await readSegment(options, key, epoch);
    if (rows.at(-1)!.seq - rows[0]!.seq + 1 > rows.length) cursor.sparse.push(key);
    await add(key, rows);
  }
  // One key per activation keeps concurrent writers' ranges disjoint during a catch-up.
  let written = 0;
  const pending = activations?.filter(fresh).reverse() ?? [];
  for (const entry of pending) {
    const firstSeq = entry.seq, lastSeq = entry.seq;
    const segment: LedgerSegment = { version: 1, environment, model, epoch, firstSeq, lastSeq, entries: [entry] };
    const key = segmentKey(environment, model, epoch, firstSeq, lastSeq);
    const result = await putImmutableVerified(archiveStore, key, encodeBoundedJson(segment, SEGMENT_LIMIT),
      'application/json', signal, { drainedAt: new Date(now).toISOString() });
    if (result.written) written++;
    await add(key, segment.entries);
  }
  const changed = tail.size > 0 || pending.length > 0;
  if (changed) {
    entries.sort(([a], [b]) => a - b);
    cursor.highestContiguousSeq = coverage(cursor).highestContiguousSeq;
  }
  return { changed, written };
}

async function classify({ liveStore, archiveStore, environment, model, signal }: DrainOptions, buildId: string, now: number, losses: Set<string>) {
  const live = await liveStore.head(`builds/${model}/${buildId}/manifest.json`, signal);
  const prefix = `runs/${environment}/${model}/${buildId}/`;
  for (const { key } of await archiveStore.list(prefix, signal, { delimiter: '/' })) {
    if (key.endsWith('/') && await archiveStore.head(`${key}manifest.json`, signal)) return 'archived';
  }
  if (live) return 'recoverable';
  const key = lostKey(environment, model, buildId);
  if (!await archiveStore.head(key, signal)) {
    const bytes = encodeBoundedJson({ version: 1, environment, model, buildId, status: 'permanently_lost' }, CONFIRMATION_LIMIT);
    const marker = await putImmutableVerified(archiveStore, key, bytes, 'application/json', signal, { observedAt: new Date(now).toISOString() });
    if (marker.written) losses.add(buildId);
  }
  return 'permanently_lost';
}

/** Resume immutable activation history, separately retrying open builds and late confirmation receipts. */
export async function drainLedger(options: DrainOptions): Promise<DrainLedgerResult> {
  const { liveStore, archiveStore, environment, model, signal } = options;
  if (environment !== 'staging' && environment !== 'production') throw new RangeError('Invalid environment');
  modelIdSchema.parse(model);
  const now = options.now ?? Date.now(), losses = new Set<string>(), archived = new Set<string>();
  let segmentsWritten = 0, confirmationsCopied = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    signal?.throwIfAborted();
    const state = await readCheckpoint(archiveStore, environment, model, signal);
    const checkpointedMaxEpoch = state.epochs.at(-1)?.epoch ?? 0;
    const pointer = await readLivePointer(liveStore, model, signal);
    const epochs = new Map(state.epochs.map(cursor => [cursor.epoch, cursor]));
    const prefix = segmentPrefix(environment, model);
    for (const { key } of await archiveStore.list(prefix, signal, { delimiter: '-' })) {
      const epoch = Number(key.slice(prefix.length, -1));
      if (!Number.isSafeInteger(epoch) || epoch < 1 || key !== `${prefix}${epoch}-`) throw new Error(`Invalid ledger epoch: ${key}`);
      if (!epochs.has(epoch)) epochs.set(epoch, emptyEpoch(epoch));
    }
    if (pointer) {
      const epoch = pointer.epoch ?? 1;
      if (!epochs.has(epoch)) epochs.set(epoch, emptyEpoch(epoch));
    }
    let changed = epochs.size !== state.epochs.length;
    state.epochs = [...epochs.values()].sort((a, b) => a.epoch - b.epoch);
    const active = state.epochs.at(-1);
    if (pointer && active?.epoch !== (pointer.epoch ?? 1)) throw new Error('Ledger epoch moved backwards');
    const ids = new Map(state.builds.map(([id], index) => [id, index]));
    const observe = (id: string) => {
      if (!ids.has(id)) {
        ids.set(id, state.builds.push([id, 'recoverable']) - 1);
        changed = true;
      }
      return ids.get(id)!;
    };
    for (const cursor of state.epochs) {
      if (cursor !== active && cursor.epoch < checkpointedMaxEpoch && cursor.entries.length > 0
        && coverage(cursor).gaps.length === 0 && cursor.entries.every(([, , confirmed]) => confirmed)) {
        continue;
      }
      const segment = await drainEpoch(options, cursor, state.builds, observe, cursor === active ? pointer?.activations : undefined, now);
      const receipts = await confirmPending(options, cursor, state);
      segmentsWritten += segment.written;
      confirmationsCopied += receipts.copied;
      changed ||= segment.changed || receipts.changed;
    }
    const retained = new Map(pointer?.retained.map(item => [item.buildId, item.expiresAt]));
    for (const id of retained.keys()) observe(id);
    const builds: BuildArchiveStatus[] = [];
    for (const build of state.builds) {
      const [buildId, previous] = build;
      const status = archived.has(buildId) ? 'archived'
        : previous === 'recoverable' ? await classify(options, buildId, now, losses) : previous;
      if (previous === 'recoverable' && status === 'archived') archived.add(buildId);
      if (previous !== status) { build[1] = status; changed = true; }
      const expiresAt = retained.get(buildId);
      builds.push({ buildId, status, ...(expiresAt && { expiresAt }),
        expiringSoon: status === 'recoverable' && expiresSoon(expiresAt, now),
        ...(status === 'permanently_lost' && { newlyPermanentlyLost: losses.has(buildId) }) });
    }
    let checkpointSkipped: 'size-limit' | undefined;
    if (changed) {
      const outcome = await appendCheckpoint(archiveStore, state, signal);
      if (outcome === 'conflict') continue;
      if (outcome === 'skipped-limit') checkpointSkipped = 'size-limit';
    }
    builds.sort((a, b) => a.buildId < b.buildId ? -1 : Number(a.buildId > b.buildId));
    return {
      model, epoch: active?.epoch ?? null, highestContiguousSeq: active?.highestContiguousSeq ?? 0, segmentsWritten, confirmationsCopied,
      gaps: active ? coverage(active, pointer?.nextSeq).gaps : [], builds,
      ...(checkpointSkipped && { checkpointSkipped })
    };
  }
  throw new Error('Concurrent ledger writers exhausted checkpoint retries');
}

type AsOfResolution =
  | { readonly status: 'confirmed'; readonly epoch: number; readonly seq: number; readonly buildId: string; readonly confirmedAt: string }
  | { readonly status: 'unconfirmed'; readonly epoch: number; readonly seq: number; readonly buildId: string; readonly intentAt: string }
  | { readonly status: 'gap'; readonly epoch: number; readonly firstMissingSeq: number; readonly lastMissingSeq: number }
  | { readonly status: 'none' };

/**
 * Resolves the authoritative server selection at `asOfUtc` within `epoch` using monotonic `seq` ordering and
 * period-scoped confirmations. Any interior or leading sequence gap that could have activated at or before `asOfUtc`
 * returns `{ status: 'gap' }`, and `A(seq=1) -> B(seq=2) -> A(seq=3)` never inherits `seq=1`'s confirmation.
 */
export function resolveAsOf(
  segments: readonly LedgerSegment[],
  confirmations: readonly ActivationConfirmation[],
  epoch: number,
  asOfUtc: string
): AsOfResolution {
  const targetMs = Date.parse(asOfUtc);
  if (!Number.isFinite(targetMs)) throw new RangeError('Invalid asOfUtc timestamp');
  const bySeq = new Map<number, PointerActivation>();
  for (const segment of segments) {
    if (segment.epoch !== epoch) continue;
    for (const entry of segment.entries) bySeq.set(entry.seq, entry);
  }
  const seqs = [...bySeq.keys()].sort((a, b) => a - b);
  if (!seqs.length) return { status: 'none' };

  const confBySeq = new Map<number, ActivationConfirmation>();
  for (const receipt of confirmations) {
    if (receipt.epoch !== epoch || receipt.status !== 'verified') continue;
    if (receipt.preSeq !== receipt.seq || receipt.postSeq !== receipt.seq) continue;
    const prior = confBySeq.get(receipt.seq);
    if (!prior || Date.parse(receipt.confirmedAt) < Date.parse(prior.confirmedAt)) confBySeq.set(receipt.seq, receipt);
  }

  let active: PointerActivation | undefined;
  let expected = 1;
  let prevEffectiveMs = Number.NEGATIVE_INFINITY;
  for (const seq of seqs) {
    const entry = bySeq.get(seq)!;
    const effectiveMs = Math.max(prevEffectiveMs, Date.parse(entry.intentAt));
    prevEffectiveMs = effectiveMs;
    if (effectiveMs > targetMs) {
      if (seq > expected) return { status: 'gap', epoch, firstMissingSeq: expected, lastMissingSeq: seq - 1 };
      break;
    }
    active = entry;
    expected = seq + 1;
  }
  if (!active) return { status: 'none' };
  const receipt = confBySeq.get(active.seq);
  if (!receipt || receipt.buildId !== active.buildId || Date.parse(receipt.confirmedAt) > targetMs) {
    return { status: 'unconfirmed', epoch, seq: active.seq, buildId: active.buildId, intentAt: active.intentAt };
  }
  return { status: 'confirmed', epoch, seq: active.seq, buildId: active.buildId, confirmedAt: receipt.confirmedAt };
}
