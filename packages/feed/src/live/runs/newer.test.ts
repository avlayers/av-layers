import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import type { CatalogModelEntry } from '@av/contracts/publication';
import { buildOf, CYCLE, firstHours, NOW, PLACE } from '../../../test/served.ts';
import { until } from '../../../test/until.ts';
import { lackOf, valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from './index.ts';
import { isUnread } from './newer.ts';

describe('isUnread', () => {
  it('marks only storage-unavailable catalog rows as unread', () => {
    const row = (error?: CatalogModelEntry['error']): CatalogModelEntry => ({
      model: 'gfs',
      available: false,
      ...(error ? { error } : {})
    });
    expect(isUnread(row('storage-unavailable'))).toBe(true);
    for (const error of [
      'publication-unavailable',
      'publication-invalid',
      'publication-incomplete',
      'not-retained',
      undefined
    ] as const) {
      expect(isUnread(row(error))).toBe(false);
    }
  });

  it('treats publication-unavailable as unpublished rather than a transient storage failure', async () => {
    const gfs = buildOf({ model: 'gfs', id: 'gfs-100', cycle: CYCLE, hours: firstHours(48) });
    const rows: CatalogModelEntry[] = [
      {
        model: 'icon-eu',
        available: false,
        error: 'publication-unavailable',
        bounds: [-180, -90, 180, 90],
        nominalDxMeters: 7000
      },
      {
        model: 'gfs',
        cycle: gfs.manifest.cycle,
        latestBuildId: gfs.manifest.buildId,
        expiresAt: gfs.manifest.expiresAt,
        available: true,
        bounds: [-180, -90, 180, 90],
        nominalDxMeters: 25_000
      }
    ];
    const api = {
      catalog: vi.fn(async () => rows),
      latest: vi.fn(async (): Promise<PinnedBuild> => gfs),
      isWithdrawn: () => false,
      sample: vi.fn()
    };
    const runs = createRuns(api as unknown as ApiClient, new RequestCache(), () => NOW, {
      setStored: vi.fn(),
      isListStored: () => false
    });
    await until(() => {
      expect(valueOf(runs.chain(PLACE, { model: null }))?.map(({ build }) => build.manifest.buildId)).toEqual([
        'gfs-100'
      ]);
    });
    expect(lackOf(runs.chain(PLACE, { model: null }))).toBeNull();
    expect(await runs.renew()).toBe(true);
  });
});
