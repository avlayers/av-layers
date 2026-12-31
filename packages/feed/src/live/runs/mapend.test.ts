import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import type { CatalogModelEntry } from '@av/contracts/publication';
import { buildOf, CYCLE, firstHours, HOUR, NO_STORAGE, NOW, PLACE } from '../../../test/served.ts';
import { until } from '../../../test/until.ts';
import { clockAt } from '../../clock.ts';
import type { Choice } from '../../feed.ts';
import { lackOf, LOADING, valueOf } from '../../reading.ts';
import { createFrameResolver } from '../mapframe.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from './index.ts';

const SPACING: Readonly<Record<string, number>> = { hrdps: 2500, rrfs: 3000, 'icon-eu': 7000, gfs: 25_000 };
const rowOf = (build: PinnedBuild): CatalogModelEntry => {
  const { model, cycle, buildId, expiresAt } = build.manifest;
  return {
    model,
    cycle,
    latestBuildId: buildId,
    expiresAt,
    available: true,
    bounds: [-180, -90, 180, 90],
    nominalDxMeters: SPACING[model]!
  };
};

function server(...builds: PinnedBuild[]) {
  const rows = builds.map(rowOf);
  const api = {
    catalog: vi.fn(async () => rows),
    latest: vi.fn(async (model: string) => {
      const build = builds.find(({ manifest }) => manifest.model === model);
      if (!build) throw new Error('404');
      return build;
    }),
    isWithdrawn: () => false,
    sample: vi.fn()
  };
  const runs = createRuns(api as unknown as ApiClient, new RequestCache(), () => NOW, NO_STORAGE);
  const best = (choice: Choice = { model: null }) =>
    valueOf(runs.chain(PLACE, choice))?.map(({ build }) => build.manifest.buildId);
  const becomes = (ids: readonly string[], choice: Choice = { model: null }): Promise<void> =>
    until(() => {
      expect(best(choice)).toEqual(ids);
    });
  return { api, runs, best, becomes };
}

describe('the run whose map ends last', () => {
  const gfs = buildOf({ model: 'gfs', id: 'gfs-168', cycle: CYCLE, hours: firstHours(168), shown: 72 });
  const runWith = (model: string, hours: number, shown = hours): PinnedBuild =>
    buildOf({ model, id: `${model}-${hours}`, cycle: CYCLE, hours: firstHours(hours), shown });

  it('adds its extra hours to the map when it ends 3 h after the others', async () => {
    const { runs, becomes, best } = server(runWith('hrdps', 72), runWith('rrfs', 75), gfs);
    await becomes(['hrdps-72', 'rrfs-75', 'gfs-168']);
    expect(best({ model: 'hrdps' })).toEqual(['hrdps-72', 'rrfs-75', 'gfs-168']);
    expect(best({ model: 'gfs' })).toEqual(['gfs-168', 'rrfs-75']);
    expect(best({ model: 'hrdps', before: 0 })).toEqual(['hrdps-72']);

    const { frameAt } = createFrameResolver({ runs, clockOf: () => clockAt('UTC', CYCLE) });
    for (const h of [73, 74, 75]) {
      const frame = valueOf(frameAt(PLACE, CYCLE + h * HOUR, { model: null }));
      expect(frame?.run.buildId).toBe('rrfs-75');
    }
    expect(valueOf(frameAt(PLACE, CYCLE + 75 * HOUR, { model: 'gfs' }))?.run.buildId).toBe('rrfs-75');
  });

  it('adds only the last of two runs whose maps end 2 h and 5 h later', async () => {
    const { becomes, best } = server(runWith('hrdps', 72), runWith('rrfs', 74), runWith('icon-eu', 77), gfs);
    await becomes(['hrdps-72', 'icon-eu-77', 'gfs-168']);
    expect(best({ model: 'hrdps' })).toEqual(['hrdps-72', 'icon-eu-77', 'gfs-168']);
    expect(best({ model: 'gfs' })).toEqual(['gfs-168', 'icon-eu-77']);
  });

  it('adds nothing when map ends are equal', async () => {
    const { becomes, best } = server(runWith('hrdps', 72), runWith('rrfs', 72), gfs);
    await becomes(['hrdps-72', 'gfs-168']);
    expect(best({ model: 'hrdps' })).toEqual(['hrdps-72', 'gfs-168']);
    expect(best({ model: 'gfs' })).toEqual(['gfs-168']);
  });

  it('adds nothing while the longest run is still loading', async () => {
    const longest = runWith('icon-eu', 77);
    const { api, runs, best, becomes } = server(runWith('hrdps', 74), runWith('rrfs', 75), longest, gfs);
    let resolveLongest!: (build: PinnedBuild) => void;
    const baseLatest = api.latest.getMockImplementation()!;
    api.latest.mockImplementation((model: string) =>
      model === 'icon-eu'
        ? new Promise<PinnedBuild>(resolve => {
            resolveLongest = resolve;
          })
        : baseLatest(model)
    );

    await until(() => {
      expect(best()).toEqual(['hrdps-74']);
      expect(lackOf(runs.chain(PLACE, { model: null }))).toBe(LOADING);
    });
    expect(best({ model: 'hrdps' })).toEqual(['hrdps-74']);
    await until(() => {
      expect(best({ model: 'gfs' })).toEqual(['gfs-168']);
    });

    resolveLongest(longest);
    await becomes(['hrdps-74', 'icon-eu-77', 'gfs-168']);
    expect(best({ model: 'gfs' })).toEqual(['gfs-168', 'icon-eu-77']);
  });
});
