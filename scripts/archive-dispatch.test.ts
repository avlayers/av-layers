import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isArchiveTriggerArtifact, readDispatchReceipts } from './dispatch-receipts.js';
import {
  archiveDispatchMatrix,
  archiveTargetsFromArtifacts,
  listArchiveTriggerArtifacts
} from './archive-dispatch.js';

describe('archive-dispatch', () => {
  it('routes staging and production published builds and confirmed/unconfirmed rollbacks to their own environment', () => {
    const matrix = archiveTargetsFromArtifacts([
      { name: 'forecast-published-gfs', body: { model: 'gfs', environment: 'staging', buildId: '20261214T060000Z-00000000-0000-4000-8000-000000000001' } },
      { name: 'forecast-published-rrfs', body: { model: 'rrfs', environment: 'production', buildId: '20261214T060000Z-00000000-0000-4000-8000-000000000002' } },
      { name: 'maintenance-rollback-12345', body: { action: 'rollback', model: 'icon-eu', authority: { environment: 'production', model: 'icon-eu', runId: '12345' }, activation: { epoch: 1 } } },
      { name: 'maintenance-rollback-55555', body: { action: 'rollback', model: 'av-wrf', authority: { environment: 'staging', model: 'av-wrf', runId: '55555' }, rollbackOutcome: 'unconfirmed' } },
      { name: 'maintenance-rollback-99999', body: { action: 'rollback', model: 'hrdps', authority: { environment: 'staging', model: 'hrdps', runId: '99999' }, rollbackOutcome: 'not-attempted' } }
    ]);
    expect(matrix).toEqual({
      include: [
        { environment: 'staging', models: 'av-wrf,gfs' },
        { environment: 'production', models: 'icon-eu,rrfs' }
      ]
    });
  });

  it('rejects a rollback from another workflow run or model', () => {
    for (const authority of [{ model: 'gfs', runId: '78' }, { model: 'icon', runId: '77' }]) {
      const body = { action: 'rollback', model: 'gfs', authority: { ...authority, environment: 'staging' }, rollbackOutcome: 'unconfirmed' };
      expect(() => archiveTargetsFromArtifacts([{ name: 'maintenance-rollback-77', body }])).toThrow('Rollback artifact');
    }
  });

  it('validates dispatch inputs and filters trigger artifacts across pagination', async () => {
    expect(archiveDispatchMatrix({ environment: 'staging', models: 'gfs, rrfs ,gfs' })).toEqual({
      include: [{ environment: 'staging', models: 'gfs,rrfs' }]
    });
    expect(() => archiveDispatchMatrix({ environment: 'staging', models: 'not-a-model' })).toThrow(/Unknown forecast model/);
    expect(isArchiveTriggerArtifact('forecast-published-gfs')).toBe(true);
    expect(isArchiveTriggerArtifact('maintenance-rollback-42')).toBe(true);
    expect(isArchiveTriggerArtifact('maintenance-report-42')).toBe(false);

    const listed = await listArchiveTriggerArtifacts('12345', 'avlayers/av-layers', 'tok', async url => ({
      ok: true,
      status: 200,
      headers: { get: () => (url.includes('page=2') ? null : '<https://api.github.com/next?page=2>; rel="next"') },
      json: async () => ({
        artifacts: url.includes('page=2')
          ? [{ name: 'maintenance-rollback-12345', expired: false }, { name: 'maintenance-cleanup-12345', expired: false }]
          : [{ name: 'forecast-published-gfs', expired: false }, { name: 'forecast-published-rrfs', expired: true }]
      })
    }));
    expect(listed).toEqual(['forecast-published-gfs', 'maintenance-rollback-12345']);
  });

  it('reads single publication and rollback receipts in the same download directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archive-dispatch-'));
    try {
      await writeFile(join(dir, 'published.json'), JSON.stringify({ model: 'gfs', environment: 'staging' }));
      await writeFile(join(dir, 'maintenance.json'), JSON.stringify({
        action: 'rollback', model: 'rrfs', authority: { environment: 'staging', model: 'rrfs', runId: '77' }, activation: { epoch: 2 }
      }));
      const read = (...names: string[]) => readDispatchReceipts(dir, JSON.stringify(names), 16 * 1024);
      const rollback = 'maintenance-rollback-77';
      expect(archiveTargetsFromArtifacts(await read(rollback)).include).toEqual([{ environment: 'staging', models: 'rrfs' }]);
      const entries = await read('forecast-published-gfs', rollback);
      expect(archiveTargetsFromArtifacts(entries)).toEqual({
        include: [{ environment: 'staging', models: 'gfs,rrfs' }]
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
