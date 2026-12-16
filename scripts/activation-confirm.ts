import { activationConfirmationKey, activationConfirmationSchema, encodeBoundedJson, type ActivationConfirmation, type ModelId } from '@av/contracts';
import type { Environment } from '@av/contracts/models';
import { readPointer, type RecordedActivation } from '../apps/batch/src/publication.js';
import type { ObjectStorage } from '../apps/batch/src/storage.js';
import { ServingSlow } from './smoke-api.js';

const CONFIRMATION_LIMIT = 8 * 1024;

function activeSeq(pointer: Awaited<ReturnType<typeof readPointer>>['pointer']): { epoch: number; seq: number; buildId: string } | null {
  if (!pointer) return null;
  const top = pointer.activations?.[0];
  if (!top || top.buildId !== pointer.latestBuildId) return null;
  return { epoch: pointer.epoch ?? 1, seq: top.seq, buildId: pointer.latestBuildId };
}

function isPreconditionConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
  return value.$metadata?.httpStatusCode === 412 || value.name === 'PreconditionFailed' || value.Code === 'PreconditionFailed';
}

interface ConfirmActivationOutcome {
  readonly status: 'verified' | 'slow' | 'superseded' | 'failed';
  readonly confirmation?: ActivationConfirmation;
  readonly receiptWritten: boolean;
  readonly receiptError?: string;
  readonly probeError?: unknown;
}

/**
 * Verifies a committed `(environment, model, epoch, seq, buildId)` serving period by checking the authoritative
 * pointer before and after `probe()`. Writes an immutable first-write-wins confirmation receipt only when the same
 * `(epoch, seq, buildId)` remains active across the probe, preventing late probes or rollbacks from confirming a
 * different activation.
 */
export async function confirmActivation(options: {
  store: ObjectStorage;
  environment: Environment;
  model: ModelId;
  recorded: RecordedActivation;
  apiBaseUrl: string;
  probe: () => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<ConfirmActivationOutcome> {
  const { store, environment, model, recorded, apiBaseUrl, probe, signal } = options;
  const now = options.now ?? Date.now;
  const { epoch, activation } = recorded;
  const pre = activeSeq((await readPointer(store, model, signal)).pointer);
  if (!pre || pre.epoch !== epoch || pre.seq !== activation.seq || pre.buildId !== activation.buildId) {
    return { status: 'superseded', receiptWritten: false };
  }
  const started = now();
  let status: 'verified' | 'slow' | 'superseded' | 'failed' = 'verified';
  let probeError: unknown;
  try {
    await probe();
  } catch (error) {
    probeError = error;
    status = !signal?.aborted && error instanceof ServingSlow ? 'slow' : 'failed';
  }
  const confirmedAtMs = now();
  if (signal?.aborted) return { status: 'failed', receiptWritten: false, probeError };
  const post = activeSeq((await readPointer(store, model, signal)).pointer);
  if (!post || post.epoch !== epoch || post.seq !== activation.seq || post.buildId !== activation.buildId) {
    return { status: 'superseded', receiptWritten: false, probeError };
  }
  if (status !== 'verified') return { status, receiptWritten: false, probeError };
  const confirmation: ActivationConfirmation = activationConfirmationSchema.parse({
    version: 1,
    environment,
    model,
    epoch,
    seq: activation.seq,
    buildId: activation.buildId,
    cycle: activation.cycle,
    kind: activation.kind,
    intentAt: activation.intentAt,
    confirmedAt: new Date(confirmedAtMs).toISOString(),
    preSeq: pre.seq,
    postSeq: post.seq,
    status: 'verified',
    smokeVerifyWallMs: Math.max(0, Math.round(confirmedAtMs - started)),
    apiBaseUrl
  });
  const key = activationConfirmationKey(environment, model, epoch, activation.seq, activation.buildId);
  try {
    await store.put(key, encodeBoundedJson(confirmation, CONFIRMATION_LIMIT), { ifNoneMatch: '*', signal }, 'application/json');
    return { status: 'verified', confirmation, receiptWritten: true };
  } catch (error) {
    if (isPreconditionConflict(error)) return { status: 'verified', confirmation, receiptWritten: false };
    return { status: 'verified', confirmation, receiptWritten: false, receiptError: String(error).slice(0, 2048) };
  }
}
