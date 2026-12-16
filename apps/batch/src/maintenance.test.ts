import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { workflowAuthority } from './authority.js';
import type { ObjectStorage } from './storage.js';
const fake = vi.hoisted(() => ({ rollback: vi.fn(), cleanup: vi.fn(), report: vi.fn() }));
vi.mock('./publication.js', () => ({ rollback: fake.rollback, cleanup: fake.cleanup }));
vi.mock('./storage-report.js', () => ({ storageReport: fake.report }));
import { maintenanceWorkflow, type MaintenanceReceipt } from './maintenance.js';
const authority = workflowAuthority({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'a'.repeat(40), GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/maintenance.yml@refs/heads/main', GITHUB_RUN_ID: '123', TARGET_ENV: 'staging', MODEL: 'gfs' });
let dir: string, receiptPath: string, listeners: number;
const receipt = (): MaintenanceReceipt => JSON.parse(readFileSync(receiptPath, 'utf8'));
const run = (
  action: MaintenanceReceipt['action'],
  confirmServing?: Parameters<typeof maintenanceWorkflow>[0]['confirmServing'],
  preflight?: Parameters<typeof maintenanceWorkflow>[0]['preflight']
) =>
  maintenanceWorkflow({ action, model: 'gfs', buildId: action === 'rollback' ? 'retained-build' : undefined, authority, store: {} as ObjectStorage, receiptPath, preflight, confirmServing });
beforeEach(() => {
  vi.resetAllMocks(); fake.rollback.mockResolvedValue(undefined); fake.cleanup.mockResolvedValue(0); fake.report.mockResolvedValue({ model: 'gfs', observedAt: '2026-12-06T12:00:00.000Z', latestBuildId: null });
  dir = mkdtempSync(join(tmpdir(), 'av-maintenance-journal-')); receiptPath = join(dir, 'maintenance.json'); listeners = process.listenerCount('SIGTERM');
});
afterEach(() => { expect(process.listenerCount('SIGTERM')).toBe(listeners); rmSync(dir, { recursive: true, force: true }); });
it('writes an initial observation before remote work and keeps verification failures not-attempted', async () => {
  fake.rollback.mockImplementationOnce(async () => { expect(receipt()).toMatchObject({ status: 'running', rollbackOutcome: 'not-attempted' }); throw new Error('invalid receipt'); });
  const check = vi.fn();
  await expect(run('rollback', check)).rejects.toThrow('invalid receipt');
  expect(check).not.toHaveBeenCalled();
  expect(receipt()).toMatchObject({ status: 'failed', rollbackOutcome: 'not-attempted', servingOutcome: 'skipped', cancellationRequested: false });
});
it.each([
  ['verified', 'complete', 'verified'],
  ['slow', 'complete', 'slow'],
  ['superseded', 'complete', 'superseded'],
  ['failed', 'failed', 'failed'],
  ['cancelled', 'cancelled', 'skipped'],
  ['cancelled-on-write', 'cancelled', 'verified']
] as const)('keeps the confirmed pointer through a %s serving check', async (outcome, status, servingOutcome) => {
  const recorded = { epoch: 1, activation: { seq: 2, kind: 'rollback', buildId: 'retained-build' } };
  fake.rollback.mockImplementationOnce(async (_store, _model, _target, _authority, _now, options) => {
    options.onPointerOutcome('confirmed');
    options.onActivation(recorded);
  });
  const pending = run('rollback', async (activation, signal) => {
    expect(receipt()).toMatchObject({ status: 'running', activation: recorded, rollbackOutcome: 'confirmed' });
    expect(activation).toEqual(recorded);
    if (outcome === 'failed') throw new Error('decode failure' + '\0'.repeat(100_000));
    if (outcome === 'cancelled') { process.emit('SIGTERM'); throw signal.reason; }
    if (outcome === 'cancelled-on-write') { process.emit('SIGTERM'); return 'verified'; }
    return outcome;
  });
  if (status === 'complete') await pending;
  else await expect(pending).rejects.toThrow(status === 'failed' ? 'decode failure' : 'interrupted');
  expect(receipt()).toMatchObject({ status, rollbackOutcome: 'confirmed', servingOutcome });
  expect(readFileSync(receiptPath).length).toBeLessThan(16 * 1024);
});
it('durably records cancellation immediately and keeps an ambiguous CAS outcome unconfirmed', async () => {
  fake.rollback.mockImplementationOnce(async (_store, _model, _target, _authority, _now, options) => {
    options.onPointerOutcome('unconfirmed'); process.emit('SIGTERM');
    expect(options.signal.aborted).toBe(true);
    expect(receipt()).toMatchObject({ status: 'cancelled', rollbackOutcome: 'unconfirmed', cancellationRequested: true });
    throw new Error('authoritative reconciliation unavailable');
  });
  await expect(run('rollback')).rejects.toThrow('reconciliation unavailable');
  expect(receipt()).toMatchObject({ status: 'cancelled', rollbackOutcome: 'unconfirmed' });
});
it.each(['rollback', 'cleanup'] as const)('preserves completed %s outcome when cancellation races with completion', async action => {
  if (action === 'rollback') fake.rollback.mockImplementationOnce(async (_store, _model, _target, _authority, _now, options) => { options.onPointerOutcome('unconfirmed'); options.onPointerOutcome('confirmed'); process.emit('SIGTERM'); });
  else fake.cleanup.mockImplementationOnce(async () => { process.emit('SIGTERM'); return 3; });
  await expect(run(action)).rejects.toThrow('interrupted');
  expect(receipt()).toMatchObject({ status: 'complete', cancellationRequested: true, rollbackOutcome: action === 'rollback' ? 'confirmed' : 'not-applicable', ...(action === 'cleanup' ? { deletedObjects: 3 } : {}) });
});
it('bounds provider errors in the durable failure receipt', async () => {
  fake.cleanup.mockRejectedValueOnce(new Error('x'.repeat(100_000)));
  await expect(run('cleanup')).rejects.toThrow('xxx');
  expect(receipt().error).toHaveLength(2048);
  expect(readFileSync(receiptPath).length).toBeLessThan(16 * 1024);
});
it('records the storage report in the durable receipt without touching rollback or cleanup', async () => {
  const report = { model: 'gfs', observedAt: '2026-12-06T12:00:00.000Z', latestBuildId: 'b1' };
  fake.report.mockResolvedValueOnce(report);
  const result = await run('report');
  expect(fake.report).toHaveBeenCalledWith({}, 'gfs', undefined, expect.any(AbortSignal));
  expect(fake.rollback).not.toHaveBeenCalled();
  expect(fake.cleanup).not.toHaveBeenCalled();
  expect(result).toMatchObject({ action: 'report', status: 'complete', rollbackOutcome: 'not-applicable', report });
  expect(receipt()).toMatchObject({ action: 'report', status: 'complete', rollbackOutcome: 'not-applicable', servingOutcome: 'not-applicable', report });
});
it('threads optional preflight with the workflow abort signal and keeps pointer not-attempted on preflight failure', async () => {
  const preflight = vi.fn(async (_manifest, _entry, _digest, signal: AbortSignal) => {
    expect(signal).toBeInstanceOf(AbortSignal);
    throw new Error('probe failed');
  });
  fake.rollback.mockImplementationOnce(async (_store, _model, _target, _authority, _now, options) => {
    await options.preflight({ buildId: 'retained-build' }, { buildId: 'retained-build' }, 'digest');
    options.onPointerOutcome('confirmed');
  });
  const check = vi.fn();
  await expect(run('rollback', check, preflight)).rejects.toThrow('probe failed');
  expect(preflight).toHaveBeenCalledOnce();
  expect(check).not.toHaveBeenCalled();
  expect(receipt()).toMatchObject({ status: 'failed', rollbackOutcome: 'not-attempted', servingOutcome: 'skipped' });
});
