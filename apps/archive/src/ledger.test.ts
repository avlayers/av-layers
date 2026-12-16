import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import * as contracts from '@av/contracts';
import {
  activationConfirmationKey, activationConfirmationSchema, encodeBoundedJson, MAX_POINTER_ACTIVATIONS,
  MAX_POINTER_BYTES, parseBoundedJson, storedModelPointerSchema, type ActivationConfirmation, type StoredModelPointer
} from '@av/contracts';
import { workflowAuthority } from '../../batch/src/authority.js';
import type { ObjectStorage } from '../../batch/src/storage.js';
import { cleanup } from '../../batch/src/publication.js';
import { confirmActivation } from '../../../scripts/activation-confirm.js';
import { ServingSlow } from '../../../scripts/smoke-api.js';
import { drainLedger, ledgerSegmentSchema, resolveAsOf, type LedgerSegment } from './ledger.js';
import { createMemoryArchiveStore, putImmutableVerified, sha256Hex, type ArchiveWriteStore } from './storage.js';

function createMemoryStore(): ObjectStorage & ArchiveWriteStore & { raw: Map<string, { bytes: Uint8Array; etag: string; lastModified: Date }> } {
  const raw = new Map<string, { bytes: Uint8Array; etag: string; lastModified: Date }>();
  let version = 1;
  return {
    raw,
    async get(key, range) {
      const entry = raw.get(key);
      if (!entry) return null;
      const bytes = range ? entry.bytes.subarray(range.offset, range.offset + range.length) : entry.bytes;
      return { bytes: new Uint8Array(bytes), etag: entry.etag };
    },
    async head(key) {
      const entry = raw.get(key);
      return entry ? { size: entry.bytes.byteLength, etag: entry.etag, metadata: { sha256: sha256Hex(entry.bytes) } } : null;
    },
    async put(key: string, bytes: Uint8Array, condition: { ifMatch?: string; ifNoneMatch?: '*'; signal?: AbortSignal }) {
      const existing = raw.get(key);
      if (condition.ifNoneMatch === '*' && existing) {
        const err = Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
        throw err;
      }
      if (condition.ifMatch && (!existing || existing.etag !== condition.ifMatch)) {
        const err = Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed', $metadata: { httpStatusCode: 412 } });
        throw err;
      }
      raw.set(key, { bytes: new Uint8Array(bytes), etag: `etag-${version++}`, lastModified: new Date('2026-12-14T10:00:00.000Z') });
    },
    async list(prefix) {
      return [...raw.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({ key, size: v.bytes.byteLength, lastModified: v.lastModified }));
    },
    async delete(keys) {
      for (const k of keys) raw.delete(k);
    }
  };
}

const BUILD_A = '20261214T060000Z-11111111-1111-1111-1111-111111111111';
const BUILD_B = '20261214T080000Z-22222222-2222-2222-2222-222222222222';
const CYCLE_A = '2026-12-14T06:00:00.000Z';
const CYCLE_B = '2026-12-14T08:00:00.000Z';
const EXPIRES_FUTURE = '2026-12-16T06:00:00.000Z';

describe('activation ledger & rollback confirmation', () => {
  it('A(seq=1) -> B(seq=2) -> A(seq=3) with failed second A probe stays unconfirmed and rejects late B probe', async () => {
    const live = createMemoryStore();
    const archive = createMemoryArchiveStore();

    const writePointer = async (pointer: StoredModelPointer) => {
      live.raw.set('catalog/gfs/latest.json', { bytes: encodeBoundedJson(pointer, MAX_POINTER_BYTES), etag: `e-${pointer.nextSeq}`, lastModified: new Date() });
    };

    const act1 = { seq: 1, kind: 'publish' as const, buildId: BUILD_A, cycle: CYCLE_A, intentAt: '2026-12-14T07:00:00.000Z' };
    await writePointer({
      version: 1, model: 'gfs', latestBuildId: BUILD_A, epoch: 1, nextSeq: 2, activations: [act1],
      retained: [{ buildId: BUILD_A, manifestKey: `builds/gfs/${BUILD_A}/manifest.json`, cycle: CYCLE_A, expiresAt: EXPIRES_FUTURE }]
    });
    const c1 = await confirmActivation({
      store: live, environment: 'production', model: 'gfs', recorded: { epoch: 1, activation: act1 },
      apiBaseUrl: 'https://api.example.com', probe: async () => {}, now: () => Date.parse('2026-12-14T07:01:00.000Z')
    });
    expect(c1.status).toBe('verified');
    expect(c1.receiptWritten).toBe(true);

    // Duplicate retry preserves earliest confirmedAt via 412 idempotency
    const c1Retry = await confirmActivation({
      store: live, environment: 'production', model: 'gfs', recorded: { epoch: 1, activation: act1 },
      apiBaseUrl: 'https://api.example.com', probe: async () => {}, now: () => Date.parse('2026-12-14T07:05:00.000Z')
    });
    expect(c1Retry.status).toBe('verified');
    expect(c1Retry.receiptWritten).toBe(false);
    const storedC1 = activationConfirmationSchema.parse(parseBoundedJson(live.raw.get(activationConfirmationKey('production', 'gfs', 1, 1, BUILD_A))!.bytes));
    expect(storedC1.confirmedAt).toBe('2026-12-14T07:01:00.000Z');

    const act2 = { seq: 2, kind: 'publish' as const, buildId: BUILD_B, cycle: CYCLE_B, intentAt: '2026-12-14T09:00:00.000Z', previousBuildId: BUILD_A };
    await writePointer({
      version: 1, model: 'gfs', latestBuildId: BUILD_B, epoch: 1, nextSeq: 3, activations: [act2, act1],
      retained: [
        { buildId: BUILD_B, manifestKey: `builds/gfs/${BUILD_B}/manifest.json`, cycle: CYCLE_B, expiresAt: EXPIRES_FUTURE },
        { buildId: BUILD_A, manifestKey: `builds/gfs/${BUILD_A}/manifest.json`, cycle: CYCLE_A, expiresAt: EXPIRES_FUTURE }
      ]
    });
    const c2 = await confirmActivation({
      store: live, environment: 'production', model: 'gfs', recorded: { epoch: 1, activation: act2 },
      apiBaseUrl: 'https://api.example.com', probe: async () => {}, now: () => Date.parse('2026-12-14T09:01:00.000Z')
    });
    expect(c2.status).toBe('verified');

    const act3 = { seq: 3, kind: 'rollback' as const, buildId: BUILD_A, cycle: CYCLE_A, intentAt: '2026-12-14T10:00:00.000Z', previousBuildId: BUILD_B };
    await writePointer({
      version: 1, model: 'gfs', latestBuildId: BUILD_A, epoch: 1, nextSeq: 4, activations: [act3, act2, act1],
      retained: [
        { buildId: BUILD_B, manifestKey: `builds/gfs/${BUILD_B}/manifest.json`, cycle: CYCLE_B, expiresAt: EXPIRES_FUTURE },
        { buildId: BUILD_A, manifestKey: `builds/gfs/${BUILD_A}/manifest.json`, cycle: CYCLE_A, expiresAt: EXPIRES_FUTURE }
      ]
    });
    const c3 = await confirmActivation({
      store: live, environment: 'production', model: 'gfs', recorded: { epoch: 1, activation: act3 },
      apiBaseUrl: 'https://api.example.com', probe: async () => { throw new Error('503 smoke failed'); },
      now: () => Date.parse('2026-12-14T10:00:30.000Z')
    });
    expect(c3.status).toBe('failed');
    expect(c3.receiptWritten).toBe(false);

    const lateB = await confirmActivation({
      store: live, environment: 'production', model: 'gfs', recorded: { epoch: 1, activation: act2 },
      apiBaseUrl: 'https://api.example.com', probe: async () => {}, now: () => Date.parse('2026-12-14T10:00:45.000Z')
    });
    expect(lateB.status).toBe('superseded');
    expect(live.raw.has(activationConfirmationKey('production', 'gfs', 1, 3, BUILD_A))).toBe(false);

    live.raw.set(`builds/gfs/${BUILD_A}/manifest.json`, { bytes: Buffer.from('{}'), etag: 'ma', lastModified: new Date() });
    const drained = await drainLedger({ liveStore: live, archiveStore: archive, environment: 'production', model: 'gfs', now: Date.parse('2026-12-14T10:05:00.000Z') });
    expect(drained.highestContiguousSeq).toBe(3);
    expect(drained.gaps).toEqual([]);
    expect(drained.builds.find(b => b.buildId === BUILD_A)?.status).toBe('recoverable');
    expect(drained.builds.find(b => b.buildId === BUILD_B)).toMatchObject({
      status: 'permanently_lost',
      newlyPermanentlyLost: true
    });

    // Second drain at a later timestamp is idempotent (no conflict on deterministic segment bytes or lost markers)
    const drainedAgain = await drainLedger({ liveStore: live, archiveStore: archive, environment: 'production', model: 'gfs', now: Date.parse('2026-12-14T10:15:00.000Z') });
    expect(drainedAgain.segmentsWritten).toBe(0);
    expect(drainedAgain.confirmationsCopied).toBe(0);
    expect(drainedAgain.builds.find(b => b.buildId === BUILD_B)).toMatchObject({
      status: 'permanently_lost',
      newlyPermanentlyLost: false
    });

    const segments: LedgerSegment[] = [];
    const confirmations: ActivationConfirmation[] = [];
    for (const [k, v] of archive.raw.entries()) {
      if (k.includes('/segments/')) segments.push(ledgerSegmentSchema.parse(parseBoundedJson(v.bytes)));
      if (k.includes('/confirmed/')) confirmations.push(activationConfirmationSchema.parse(parseBoundedJson(v.bytes)));
    }
    expect(resolveAsOf(segments, confirmations, 1, '2026-12-14T07:05:00.000Z')).toMatchObject({ status: 'confirmed', seq: 1, buildId: BUILD_A });
    expect(resolveAsOf(segments, confirmations, 1, '2026-12-14T09:05:00.000Z')).toMatchObject({ status: 'confirmed', seq: 2, buildId: BUILD_B });
    expect(resolveAsOf(segments, confirmations, 1, '2026-12-14T10:01:00.000Z')).toMatchObject({ status: 'unconfirmed', seq: 3, buildId: BUILD_A });
  });

  it('rejects mid-probe supersession and handles ServingSlow without writing a verified receipt', async () => {
    const live = createMemoryStore();
    const act1 = { seq: 1, kind: 'publish' as const, buildId: BUILD_A, cycle: CYCLE_A, intentAt: '2026-12-14T07:00:00.000Z' };
    const act2 = { seq: 2, kind: 'publish' as const, buildId: BUILD_B, cycle: CYCLE_B, intentAt: '2026-12-14T07:00:10.000Z', previousBuildId: BUILD_A };
    live.raw.set('catalog/gfs/latest.json', {
      bytes: encodeBoundedJson({
        version: 1, model: 'gfs', latestBuildId: BUILD_A, epoch: 1, nextSeq: 2, activations: [act1],
        retained: [{ buildId: BUILD_A, manifestKey: `builds/gfs/${BUILD_A}/manifest.json`, cycle: CYCLE_A, expiresAt: EXPIRES_FUTURE }]
      }, MAX_POINTER_BYTES),
      etag: 'e1', lastModified: new Date()
    });

    // ServingSlow returns status: 'slow' without writing receipt
    const slowOutcome = await confirmActivation({
      store: live, environment: 'production', model: 'gfs', recorded: { epoch: 1, activation: act1 },
      apiBaseUrl: 'https://api.example.com', probe: async () => { throw new ServingSlow('timed out'); },
      now: () => Date.parse('2026-12-14T07:00:05.000Z')
    });
    expect(slowOutcome.status).toBe('slow');
    expect(slowOutcome.receiptWritten).toBe(false);

    // Mid-probe supersession: pointer advances to seq=2 while probe is running
    const midSuperseded = await confirmActivation({
      store: live, environment: 'production', model: 'gfs', recorded: { epoch: 1, activation: act1 },
      apiBaseUrl: 'https://api.example.com',
      probe: async () => {
        live.raw.set('catalog/gfs/latest.json', {
          bytes: encodeBoundedJson({
            version: 1, model: 'gfs', latestBuildId: BUILD_B, epoch: 1, nextSeq: 3, activations: [act2, act1],
            retained: [
              { buildId: BUILD_B, manifestKey: `builds/gfs/${BUILD_B}/manifest.json`, cycle: CYCLE_B, expiresAt: EXPIRES_FUTURE },
              { buildId: BUILD_A, manifestKey: `builds/gfs/${BUILD_A}/manifest.json`, cycle: CYCLE_A, expiresAt: EXPIRES_FUTURE }
            ]
          }, MAX_POINTER_BYTES),
          etag: 'e2', lastModified: new Date()
        });
      },
      now: () => Date.parse('2026-12-14T07:00:15.000Z')
    });
    expect(midSuperseded.status).toBe('superseded');
    expect(midSuperseded.receiptWritten).toBe(false);
    expect(live.raw.has(activationConfirmationKey('production', 'gfs', 1, 1, BUILD_A))).toBe(false);
  });

  it('surfaces interior sequence gaps and clamps runner clock skew in resolveAsOf', () => {
    const segs: LedgerSegment[] = [{
      version: 1, environment: 'production', model: 'gfs', epoch: 1, firstSeq: 1, lastSeq: 3,
      entries: [
        { seq: 1, kind: 'publish', buildId: BUILD_A, cycle: CYCLE_A, intentAt: '2026-12-14T07:00:00.000Z' },
        { seq: 3, kind: 'publish', buildId: BUILD_B, cycle: CYCLE_B, intentAt: '2026-12-14T09:00:00.000Z' }
      ]
    }];
    const confs: ActivationConfirmation[] = [{
      version: 1, environment: 'production', model: 'gfs', epoch: 1, seq: 1, buildId: BUILD_A, cycle: CYCLE_A,
      kind: 'publish', intentAt: '2026-12-14T07:00:00.000Z', confirmedAt: '2026-12-14T07:01:00.000Z',
      preSeq: 1, postSeq: 1, status: 'verified'
    }];
    // Interior missing seq=2 must return gap at 08:30 (never invent confirmed seq=1 across a gap)
    expect(resolveAsOf(segs, confs, 1, '2026-12-14T08:30:00.000Z')).toEqual({ status: 'gap', epoch: 1, firstMissingSeq: 2, lastMissingSeq: 2 });

    // Clock skew: seq=2 intentAt is 2s behind seq=1; querying between them must NOT skip seq=1
    const skewed: LedgerSegment[] = [{
      version: 1, environment: 'production', model: 'gfs', epoch: 1, firstSeq: 1, lastSeq: 2,
      entries: [
        { seq: 1, kind: 'publish', buildId: BUILD_A, cycle: CYCLE_A, intentAt: '2026-12-14T09:00:02.000Z' },
        { seq: 2, kind: 'publish', buildId: BUILD_B, cycle: CYCLE_B, intentAt: '2026-12-14T09:00:00.000Z' }
      ]
    }];
    expect(resolveAsOf(skewed, [], 1, '2026-12-14T09:00:01.000Z')).toEqual({ status: 'none' });
  });

  it('detects sequence ring wrap after 33 rapid transitions and classifies expired-but-present live builds as recoverable', async () => {
    const live = createMemoryStore();
    const archive = createMemoryArchiveStore();
    const activations = Array.from({ length: MAX_POINTER_ACTIVATIONS }, (_, i) => ({
      seq: 33 - i, kind: 'publish' as const, buildId: BUILD_A, cycle: CYCLE_A,
      intentAt: new Date(Date.parse('2026-12-14T00:00:00.000Z') + (33 - i) * 60_000).toISOString()
    }));
    const pointer: StoredModelPointer = {
      version: 1, model: 'gfs', latestBuildId: BUILD_A, epoch: 1, nextSeq: 34, activations,
      retained: [{ buildId: BUILD_A, manifestKey: `builds/gfs/${BUILD_A}/manifest.json`, cycle: CYCLE_A, expiresAt: '2026-12-14T00:30:00.000Z' }]
    };
    live.raw.set('catalog/gfs/latest.json', { bytes: encodeBoundedJson(pointer, MAX_POINTER_BYTES), etag: 'e34', lastModified: new Date() });
    live.raw.set(`builds/gfs/${BUILD_A}/manifest.json`, { bytes: Buffer.from('{}'), etag: 'm1', lastModified: new Date() });

    const drained = await drainLedger({ liveStore: live, archiveStore: archive, environment: 'production', model: 'gfs', now: Date.parse('2026-12-14T01:00:00.000Z') });
    expect(drained.gaps).toEqual([{ epoch: 1, firstMissingSeq: 1, lastMissingSeq: 1 }]);
    expect(drained.highestContiguousSeq).toBe(0);
    expect(drained.builds.find(b => b.buildId === BUILD_A)?.status).toBe('recoverable');

    const segments = [...archive.raw].filter(([key]) => key.includes('/segments/')).map(([, v]) => ledgerSegmentSchema.parse(parseBoundedJson(v.bytes)));
    // Querying before seq=2 (00:02:00Z) hits the leading missing seq=1 gap; querying at 00:10:00Z resolves seq=10 cleanly
    expect(resolveAsOf(segments, [], 1, '2026-12-14T00:01:00.000Z')).toEqual({ status: 'gap', epoch: 1, firstMissingSeq: 1, lastMissingSeq: 1 });
    expect(resolveAsOf(segments, [], 1, '2026-12-14T00:10:00.000Z')).toMatchObject({ status: 'unconfirmed', epoch: 1, seq: 10, buildId: BUILD_A });
  });

  it('putImmutableVerified handles identical 412 idempotently and rejects differing 412 payloads; key builder rejects path traversal', async () => {
    const store = createMemoryStore();
    const first = await putImmutableVerified(store, 'ledger/test.json', Buffer.from('{"a":1}'), 'application/json');
    expect(first.written).toBe(true);
    const same = await putImmutableVerified(store, 'ledger/test.json', Buffer.from('{"a":1}'), 'application/json');
    expect(same.written).toBe(false);
    await expect(putImmutableVerified(store, 'ledger/test.json', Buffer.from('{"a":2}'), 'application/json'))
      .rejects.toThrow('Immutable archive conflict with different payload');
    expect(() => activationConfirmationKey('production', 'gfs', 1, 1, '../evil')).toThrow();
  });

  it('cleanup() preserves epoch, nextSeq, and activations when pruning expired retained builds', async () => {
    const store = createMemoryStore();
    const expiredId = '20261210T060000Z-33333333-3333-3333-3333-333333333333';
    const act = { seq: 5, kind: 'publish' as const, buildId: BUILD_A, cycle: CYCLE_A, intentAt: '2026-12-14T07:00:00.000Z' };
    const pointer: StoredModelPointer = {
      version: 1, model: 'gfs', latestBuildId: BUILD_A, epoch: 2, nextSeq: 6, activations: [act],
      retained: [
        { buildId: BUILD_A, manifestKey: `builds/gfs/${BUILD_A}/manifest.json`, cycle: CYCLE_A, expiresAt: EXPIRES_FUTURE },
        { buildId: expiredId, manifestKey: `builds/gfs/${expiredId}/manifest.json`, cycle: '2026-12-10T06:00:00.000Z', expiresAt: '2026-12-12T06:00:00.000Z' }
      ]
    };
    store.raw.set('catalog/gfs/latest.json', { bytes: encodeBoundedJson(pointer, MAX_POINTER_BYTES), etag: 'e1', lastModified: new Date() });
    store.raw.set(`builds/gfs/${BUILD_A}/manifest.json`, { bytes: Buffer.from('{}'), etag: 'm1', lastModified: new Date() });

    const authority = workflowAuthority({
      GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'avlayers/av-layers',
      GITHUB_SHA: 'a'.repeat(40), GITHUB_WORKFLOW_REF: 'avlayers/av-layers/.github/workflows/maintenance.yml@refs/heads/main',
      GITHUB_RUN_ID: '1', TARGET_ENV: 'production', MODEL: 'gfs'
    });
    await cleanup(store, 'gfs', authority, Date.parse('2026-12-14T12:00:00.000Z'));
    const after = storedModelPointerSchema.parse(parseBoundedJson(store.raw.get('catalog/gfs/latest.json')!.bytes));
    expect(after.retained).toHaveLength(1);
    expect(after.epoch).toBe(2);
    expect(after.nextSeq).toBe(6);
    expect(after.activations).toEqual([act]);
  });
});

describe('immutable ledger checkpoints', () => {
  const root = 'ledger/v1/production/gfs/';
  const pointerKey = 'catalog/gfs/latest.json';
  const activation = (seq: number, buildId = BUILD_A) => ({ seq, buildId, kind: 'publish' as const, cycle: CYCLE_A, intentAt: CYCLE_A });
  const manifest = (id: string) => `builds/gfs/${id}/manifest.json`;
  const fixture = () => {
    const live = createMemoryArchiveStore(), archive = createMemoryArchiveStore();
    const drain = (archiveStore: ArchiveWriteStore = archive) => drainLedger({
      liveStore: live, archiveStore, environment: 'production', model: 'gfs', now: Date.parse(CYCLE_B)
    });
    const pointer = (epoch: number, entries: LedgerSegment['entries'], nextSeq = entries[0]!.seq + 1) => {
      const buildId = entries[0]!.buildId;
      const bytes = encodeBoundedJson({ version: 1, model: 'gfs', latestBuildId: buildId, epoch, nextSeq, activations: entries,
        retained: [{ buildId, manifestKey: manifest(buildId), cycle: CYCLE_A, expiresAt: EXPIRES_FUTURE }] }, MAX_POINTER_BYTES);
      live.raw.set(pointerKey, { bytes, etag: sha256Hex(bytes) });
    };
    const segment = async (epoch: number, seq: number, ...rest: number[]) => {
      const lastSeq = rest.at(-1) ?? seq;
      const key = `${root}segments/${epoch}-${String(seq).padStart(10, '0')}-${String(lastSeq).padStart(10, '0')}.json`;
      await putImmutableVerified(archive, key, encodeBoundedJson({ version: 1, environment: 'production', model: 'gfs', epoch,
        firstSeq: seq, lastSeq, entries: [seq, ...rest].map(i => activation(i)) }, MAX_POINTER_BYTES), 'application/json');
      return key;
    };
    const receipt = (epoch: number, seq: number, id = BUILD_A) => putImmutableVerified(live,
      activationConfirmationKey('production', 'gfs', epoch, seq, id),
      encodeBoundedJson({ ...activation(seq, id), version: 1, environment: 'production', model: 'gfs', epoch,
        status: 'verified', preSeq: seq, postSeq: seq, confirmedAt: CYCLE_B }, 8192), 'application/json');
    const cold = async () => {
      const copy = createMemoryArchiveStore();
      for (const [key, data] of archive.raw) if (!key.includes('/checkpoints/')) copy.raw.set(key, data);
      return drain(copy);
    };
    return { live, archive, pointer, segment, receipt, drain, cold };
  };

  it('resumes a legacy archive with one checkpoint and only the new segment, then performs no idle writes', async () => {
    const { archive, live, segment, receipt, drain } = fixture();
    for (let i = 1; i <= 300; i++) { await segment(1, i); await receipt(1, i); }
    expect(await drain()).toMatchObject({ highestContiguousSeq: 300, confirmationsCopied: 300 });
    const next = await segment(1, 301);
    await receipt(1, 301);
    const get = vi.spyOn(archive, 'get'), head = vi.spyOn(archive, 'head'), list = vi.spyOn(archive, 'list');
    const liveGet = vi.spyOn(live, 'get'), liveHead = vi.spyOn(live, 'head');
    expect(await drain()).toMatchObject({ highestContiguousSeq: 301, confirmationsCopied: 1 });
    expect(get.mock.calls.map(([key]) => key)).toEqual([expect.stringContaining('/checkpoints/seq-'), next]);
    expect(head.mock.calls.map(([key]) => key)).toEqual([expect.stringContaining('/checkpoints/seq-'), activationConfirmationKey('production', 'gfs', 1, 301, BUILD_A)]);
    expect(list.mock.calls.map(([prefix, , options]) => [prefix, options])).toEqual([
      [`${root}checkpoints/seq-`, { limit: 1 }], [`${root}segments/`, { delimiter: '-' }],
      [`${root}segments/1-`, { startAfter: `${root}segments/1-0000000300-0000000300.json` }]
    ]);
    expect(liveGet).toHaveBeenCalledTimes(2);
    expect(liveHead).not.toHaveBeenCalled();
    const put = vi.spyOn(archive, 'put');
    await drain();
    expect(put).not.toHaveBeenCalled();
  });

  it('restores old holes, epoch rollover and late receipts independently of terminal build state', async () => {
    const { live, archive, pointer, segment, receipt, drain, cold } = fixture();
    await live.put(manifest(BUILD_A), new Uint8Array(), { ifNoneMatch: '*' });
    await live.put(manifest(BUILD_B), new Uint8Array(), { ifNoneMatch: '*' });
    await segment(9, 3);
    pointer(9, [activation(3), activation(1, BUILD_B)], 5);
    expect((await drain()).gaps).toEqual([
      { epoch: 9, firstMissingSeq: 2, lastMissingSeq: 2 }, { epoch: 9, firstMissingSeq: 4, lastMissingSeq: 4 }
    ]);
    await segment(9, 2);
    await archive.put(`runs/production/gfs/${BUILD_A}/gen/manifest.json`, new Uint8Array(), { ifNoneMatch: '*' });
    live.raw.delete(manifest(BUILD_B));
    const settled = await drain();
    expect(settled.highestContiguousSeq).toBe(3);
    expect(settled.builds).toMatchObject([{ status: 'archived' }, { status: 'permanently_lost', newlyPermanentlyLost: true }]);
    expect(await drain()).toEqual(await cold());
    pointer(10, [activation(2)]);
    await receipt(9, 2);
    const changed = await drain();
    expect(changed).toMatchObject({ epoch: 10, highestContiguousSeq: 0, confirmationsCopied: 1, gaps: [{ firstMissingSeq: 1 }] });
    await segment(10, 1);
    live.raw.delete(pointerKey);
    expect(await drain()).toEqual(await cold());
    expect(await drain()).toMatchObject({ epoch: 10, highestContiguousSeq: 2, gaps: [] });
  });

  it.each([2, 3])('fills a hole behind the cursor from a late overlapping 1-%i segment', async end => {
    const { segment, drain, cold } = fixture();
    await segment(1, 1);
    await segment(1, 3);
    expect((await drain()).highestContiguousSeq).toBe(1);
    await segment(1, 1, ...(end === 2 ? [2] : [2, 3]));
    expect(await drain()).toEqual(await cold());
    expect((await drain()).highestContiguousSeq).toBe(3);
  });

  it('does not reread a sparse segment that spans an open hole', async () => {
    const { archive, segment, drain } = fixture();
    await segment(1, 1, 3);
    await segment(1, 4);
    await drain();
    const get = vi.spyOn(archive, 'get');
    expect((await drain()).gaps).toEqual([{ epoch: 1, firstMissingSeq: 2, lastMissingSeq: 2 }]);
    expect(get.mock.calls.map(([key]) => key)).toEqual([expect.stringContaining('/checkpoints/')]);
  });

  it('prefers an observed archive over a racing loss checkpoint', async () => {
    const { archive, live, pointer, drain, cold } = fixture();
    pointer(1, [activation(1)]);
    vi.spyOn(live, 'head').mockImplementationOnce(async () => {
      await archive.put(`runs/production/gfs/${BUILD_A}/gen/manifest.json`, new Uint8Array(), { ifNoneMatch: '*' });
      return null;
    });
    let raced = false;
    const result = await drain({ ...archive, async put(key, bytes, condition, ...rest) {
      if (!raced && key.includes('/checkpoints/')) {
        raced = true;
        const stale = await drain({ ...archive, list: (prefix, ...args) =>
          prefix.startsWith('runs/') ? Promise.resolve([]) : archive.list(prefix, ...args) });
        expect(stale.builds[0]?.status).toBe('permanently_lost');
      }
      return archive.put(key, bytes, condition, ...rest);
    } });
    expect(result.builds[0]?.status).toBe('archived');
    expect(await drain()).toEqual(await cold());
  });

  it('persists terminal transitions after a build falls out of the pointer ring', async () => {
    const { live, archive, pointer, drain, cold } = fixture();
    await live.put(manifest(BUILD_A), new Uint8Array(), { ifNoneMatch: '*' });
    pointer(1, [activation(1)]);
    await drain();
    pointer(2, [activation(1, BUILD_B)]);
    expect((await drain()).builds[0]).toMatchObject({ status: 'recoverable' });
    await archive.put(`runs/production/gfs/${BUILD_A}/gen/manifest.json`, new Uint8Array(), { ifNoneMatch: '*' });
    expect(await drain()).toEqual(await cold());
    const head = vi.spyOn(live, 'head');
    expect((await drain()).builds[0]).toMatchObject({ status: 'archived' });
    expect(head).not.toHaveBeenCalled();
  });

  it.each([false, true])('recovers a checkpoint 412 with a concurrent pointer advance = %s', async advance => {
    const { archive, pointer, drain, cold } = fixture();
    pointer(1, [activation(1)]);
    let collided = false;
    const result = await drain({ ...archive, async put(key, bytes, condition, ...rest) {
      expect(condition.ifNoneMatch).toBe('*');
      if (!collided && key.includes('/checkpoints/')) {
        collided = true;
        if (advance) pointer(1, [activation(2, BUILD_B), activation(1)]);
        await drain();
      }
      return archive.put(key, bytes, condition, ...rest);
    } });
    expect(collided).toBe(true);
    expect(result.highestContiguousSeq).toBe(advance ? 2 : 1);
    expect(result.builds[0]?.newlyPermanentlyLost).toBe(true);
    expect(await drain()).toEqual(await cold());
  });

  it('seeks over long stretches of absent receipts and still picks up a late one', async () => {
    const { live, receipt, drain, segment } = fixture();
    for (let i = 1; i <= 64; i++) await segment(1, i);
    await drain();
    const get = vi.spyOn(live, 'get');
    await receipt(1, 34);
    expect((await drain()).confirmationsCopied).toBe(1);
    expect(get.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('keeps draining from the previous checkpoint and surfaces size-limit when the next snapshot exceeds its budget', async () => {
    const { archive, pointer, drain } = fixture();
    pointer(1, [activation(1)]);
    await drain();
    const original = contracts.encodeBoundedJson;
    const encode = vi.spyOn(contracts, 'encodeBoundedJson').mockImplementation((value, limit, ...rest) =>
      original(value, value && typeof value === 'object' && 'revision' in value ? 1 : limit, ...rest));
    pointer(1, [activation(2, BUILD_B)]);
    expect(await drain()).toMatchObject({ highestContiguousSeq: 2, segmentsWritten: 1, checkpointSkipped: 'size-limit' });
    expect((await archive.list(`${root}checkpoints/`))).toHaveLength(1);
    encode.mockRestore();
    const recovered = await drain();
    expect(recovered).toMatchObject({ highestContiguousSeq: 2, segmentsWritten: 0 });
    expect(recovered.checkpointSkipped).toBeUndefined();
    expect((await archive.list(`${root}checkpoints/`))).toHaveLength(2);
  });

  it('drains trailing segments written before epoch rollover and then skips closed gapless confirmed historical epochs', async () => {
    const { archive, pointer, segment, receipt, drain, cold } = fixture();
    await segment(1, 1);
    await segment(1, 2);
    await receipt(1, 1);
    await receipt(1, 2);
    await drain();
    // Write a trailing epoch-1 segment after the epoch-1 checkpoint and roll over to epoch 2.
    await segment(1, 3);
    await receipt(1, 3);
    pointer(2, [activation(1, BUILD_B)]);
    const rolled = await drain();
    expect(rolled).toMatchObject({ epoch: 2, highestContiguousSeq: 1, confirmationsCopied: 1, gaps: [] });
    const [latest] = await archive.list(`${root}checkpoints/seq-`, undefined, { limit: 1 });
    const snapshot = JSON.parse(zstdDecompressSync(archive.raw.get(latest!.key)!.bytes).toString());
    expect(snapshot.epochs[0]).toMatchObject({ epoch: 1, highestContiguousSeq: 3 });
    expect(await drain()).toEqual(await cold());
    // Now that epoch 2 is checkpointed, closed gapless confirmed epoch 1 requires zero segment list calls.
    const list = vi.spyOn(archive, 'list');
    expect(await drain()).toMatchObject({ epoch: 2, highestContiguousSeq: 1, gaps: [] });
    expect(list.mock.calls.map(([prefix]) => prefix)).not.toContain(`${root}segments/1-`);
    expect(list.mock.calls.map(([prefix]) => prefix)).toContain(`${root}segments/2-`);
    list.mockRestore();
  });

  it('rejects a checkpoint with a valid digest but an unrelated cursor', async () => {
    const { archive, pointer, drain } = fixture();
    pointer(1, [activation(1)]);
    await drain();
    const [checkpoint] = await archive.list(`${root}checkpoints/`);
    const data = archive.raw.get(checkpoint!.key)!;
    const state = JSON.parse(zstdDecompressSync(data.bytes).toString());
    state.epochs[0].lastSegmentKey = `${root}segments/1-0000000002-0000000002.json`;
    data.bytes = zstdCompressSync(JSON.stringify(state));
    data.metadata = { sha256: sha256Hex(data.bytes) };
    await expect(drain()).rejects.toThrow('Invalid ledger checkpoint');
  });

  it('rejects conflicting sequence identities and checkpoints with a changed digest', async () => {
    const { archive, pointer, drain } = fixture();
    pointer(1, [activation(1)]);
    await drain();
    pointer(1, [activation(1, BUILD_B)]);
    await expect(drain()).rejects.toThrow('Conflicting activation');
    const [checkpoint] = await archive.list(`${root}checkpoints/`);
    archive.raw.get(checkpoint!.key)!.bytes.fill(0);
    await expect(drain()).rejects.toThrow('Unverified ledger checkpoint');
  });
});
