import {
  activationConfirmationKey, activationConfirmationSchema, encodeBoundedJson, MAX_POINTER_BYTES,
  modelIdSchema, parseBoundedJson, pointerActivationSchema, storedModelPointerSchema,
  type ActivationConfirmation, type ModelId, type PointerActivation, type StoredModelPointer
} from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import * as z from 'zod';
import { putImmutableVerified, type ArchiveReadStore, type ArchiveWriteStore } from './storage.js';

const SEGMENT_LIMIT = 256 * 1024;
const CONFIRMATION_LIMIT = 8 * 1024;
const EXPIRY_WARN_MS = 12 * 3_600_000;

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
}

const segmentPrefix = (environment: Environment, model: ModelId) => `ledger/v1/${environment}/${model}/segments/`;
const segmentKey = (environment: Environment, model: ModelId, epoch: number, firstSeq: number, lastSeq: number) =>
  `${segmentPrefix(environment, model)}${epoch}-${String(firstSeq).padStart(10, '0')}-${String(lastSeq).padStart(10, '0')}.json`;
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

/**
 * Drains new pointer activations and confirmation receipts from `liveStore` into deterministic immutable segments in
 * `archiveStore`, computes contiguous sequence coverage and ring-wrap gaps, and classifies every observed build as
 * `archived`, `recoverable`, or `permanently_lost`.
 */
export async function drainLedger(options: {
  liveStore: ArchiveReadStore;
  archiveStore: ArchiveWriteStore;
  environment: Environment;
  model: ModelId;
  now?: number;
  signal?: AbortSignal;
}): Promise<DrainLedgerResult> {
  const { liveStore, archiveStore, environment, model, signal } = options;
  if (environment !== 'staging' && environment !== 'production') throw new RangeError('Invalid environment');
  modelIdSchema.parse(model);
  const now = options.now ?? Date.now();
  const pointer = await readLivePointer(liveStore, model, signal);

  const existingSegments: LedgerSegment[] = [];
  for (const listed of await archiveStore.list(segmentPrefix(environment, model), signal)) {
    if (!listed.key.endsWith('.json')) continue;
    const object = await archiveStore.get(listed.key, undefined, SEGMENT_LIMIT, signal);
    if (object) existingSegments.push(ledgerSegmentSchema.parse(parseBoundedJson(object.bytes)));
  }

  const seenByEpoch = new Map<number, Map<number, PointerActivation>>();
  const recordEntry = (epoch: number, entry: PointerActivation): void => {
    let bySeq = seenByEpoch.get(epoch);
    if (!bySeq) { bySeq = new Map(); seenByEpoch.set(epoch, bySeq); }
    if (!bySeq.has(entry.seq)) bySeq.set(entry.seq, entry);
  };
  for (const segment of existingSegments) for (const entry of segment.entries) recordEntry(segment.epoch, entry);

  let segmentsWritten = 0;
  let confirmationsCopied = 0;
  const epoch = pointer ? (pointer.epoch ?? 1) : existingSegments.length ? Math.max(...existingSegments.map(s => s.epoch)) : null;

  if (pointer?.activations?.length && epoch !== null) {
    const existingForEpoch = seenByEpoch.get(epoch) ?? new Map<number, PointerActivation>();
    const fresh = pointer.activations.filter(entry => !existingForEpoch.has(entry.seq)).sort((a, b) => a.seq - b.seq);
    if (fresh.length) {
      const segment: LedgerSegment = ledgerSegmentSchema.parse({
        version: 1,
        environment,
        model,
        epoch,
        firstSeq: fresh[0]!.seq,
        lastSeq: fresh.at(-1)!.seq,
        entries: fresh
      });
      const res = await putImmutableVerified(
        archiveStore,
        segmentKey(environment, model, epoch, segment.firstSeq, segment.lastSeq),
        encodeBoundedJson(segment, SEGMENT_LIMIT),
        'application/json',
        signal,
        { drainedAt: new Date(now).toISOString() }
      );
      if (res.written) segmentsWritten++;
      for (const entry of fresh) recordEntry(epoch, entry);
    }
  }

  // Copy any newly observed confirmation receipts across all known epochs, verifying all five identity fields.
  for (const [ep, bySeq] of seenByEpoch.entries()) {
    for (const entry of bySeq.values()) {
      const key = activationConfirmationKey(environment, model, ep, entry.seq, entry.buildId);
      if (await archiveStore.head(key, signal)) continue;
      const liveReceipt = await liveStore.get(key, undefined, CONFIRMATION_LIMIT, signal);
      if (!liveReceipt) continue;
      const parsed = activationConfirmationSchema.parse(parseBoundedJson(liveReceipt.bytes));
      if (parsed.environment !== environment || parsed.model !== model || parsed.epoch !== ep
          || parsed.seq !== entry.seq || parsed.buildId !== entry.buildId) {
        throw new Error(`Confirmation receipt identity mismatch: ${key}`);
      }
      const res = await putImmutableVerified(archiveStore, key, liveReceipt.bytes, 'application/json', signal);
      if (res.written) confirmationsCopied++;
    }
  }

  // Compute contiguous sequence coverage and ring-wrap gaps for the active epoch.
  const gaps: SequenceGap[] = [];
  let highestContiguousSeq = 0;
  if (epoch !== null) {
    const seqs = [...(seenByEpoch.get(epoch)?.keys() ?? [])].sort((a, b) => a - b);
    let expected = 1;
    for (const seq of seqs) {
      if (seq > expected) gaps.push({ epoch, firstMissingSeq: expected, lastMissingSeq: seq - 1 });
      if (gaps.length === 0 && seq === expected) highestContiguousSeq = seq;
      expected = Math.max(expected, seq + 1);
    }
    const maxPointerSeq = pointer && (pointer.epoch ?? 1) === epoch && pointer.nextSeq !== undefined ? pointer.nextSeq - 1 : 0;
    if (maxPointerSeq >= expected) gaps.push({ epoch, firstMissingSeq: expected, lastMissingSeq: maxPointerSeq });
  }

  // Classify observed builds as archived, recoverable (manifest present in liveStore), or permanently_lost.
  const buildIds = new Set<string>();
  for (const bySeq of seenByEpoch.values()) for (const entry of bySeq.values()) buildIds.add(entry.buildId);
  for (const item of pointer?.retained ?? []) buildIds.add(item.buildId);

  const archivedRuns = await archiveStore.list(`runs/${environment}/${model}/`, signal);
  const archivedBuilds = new Set<string>();
  for (const item of archivedRuns) {
    if (!item.key.endsWith('/manifest.json')) continue;
    const parts = item.key.slice(`runs/${environment}/${model}/`.length).split('/');
    if (parts.length === 3 && parts[0]) archivedBuilds.add(parts[0]);
  }

  const retainedById = new Map((pointer?.retained ?? []).map(item => [item.buildId, item]));
  const builds: BuildArchiveStatus[] = [];
  for (const buildId of [...buildIds].sort()) {
    if (archivedBuilds.has(buildId)) {
      builds.push({ buildId, status: 'archived', expiresAt: retainedById.get(buildId)?.expiresAt, expiringSoon: false });
      continue;
    }
    const retained = retainedById.get(buildId);
    const liveManifest = await liveStore.head(`builds/${model}/${buildId}/manifest.json`, signal);
    const expiresMs = retained ? Date.parse(retained.expiresAt) : NaN;
    const live = liveManifest !== null;
    if (live) {
      builds.push({
        buildId,
        status: 'recoverable',
        ...(retained ? { expiresAt: retained.expiresAt } : {}),
        expiringSoon: Number.isFinite(expiresMs) && expiresMs - now < EXPIRY_WARN_MS
      });
    } else {
      const markerKey = lostKey(environment, model, buildId);
      let newlyPermanentlyLost = false;
      if (!(await archiveStore.head(markerKey, signal))) {
        const res = await putImmutableVerified(
          archiveStore,
          markerKey,
          encodeBoundedJson({ version: 1, environment, model, buildId, status: 'permanently_lost' }, CONFIRMATION_LIMIT),
          'application/json',
          signal,
          { observedAt: new Date(now).toISOString() }
        );
        newlyPermanentlyLost = res.written;
      }
      builds.push({
        buildId,
        status: 'permanently_lost',
        ...(retained ? { expiresAt: retained.expiresAt } : {}),
        expiringSoon: false,
        newlyPermanentlyLost
      });
    }
  }

  return { model, epoch, highestContiguousSeq, segmentsWritten, confirmationsCopied, gaps, builds };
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
