import { expect, it } from 'vitest';
import { activationConfirmationKey, encodeBoundedJson, MAX_POINTER_BYTES } from '@av/contracts';
import { MemoryStorage } from '../tests/memory-storage.js';
import { confirmActivation } from './activation-confirm.js';
import { ServingSlow } from './smoke-api.js';

const BUILD_A = '20261214T060000Z-11111111-1111-1111-1111-111111111111';
const BUILD_B = '20261214T080000Z-22222222-2222-2222-2222-222222222222';
const CYCLE_A = '2026-12-14T06:00:00.000Z';
const CYCLE_B = '2026-12-14T08:00:00.000Z';
const EXPIRES_FUTURE = '2026-12-16T06:00:00.000Z';

it('rejects mid-probe supersession and handles ServingSlow without writing a verified receipt', async () => {
  const live = new MemoryStorage();
  const act1 = { seq: 1, kind: 'publish' as const, buildId: BUILD_A, cycle: CYCLE_A, intentAt: '2026-12-14T07:00:00.000Z' };
  const act2 = { seq: 2, kind: 'publish' as const, buildId: BUILD_B, cycle: CYCLE_B, intentAt: '2026-12-14T07:00:10.000Z', previousBuildId: BUILD_A };
  live.objects.set('catalog/gfs/latest.json', {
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
      live.objects.set('catalog/gfs/latest.json', {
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
  expect(live.objects.has(activationConfirmationKey('production', 'gfs', 1, 1, BUILD_A))).toBe(false);
});
