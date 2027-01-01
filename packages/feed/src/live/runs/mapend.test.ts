import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { buildOf, CYCLE, firstHours, HOUR, NO_STORAGE, NOW, PLACE } from '../../../test/served.ts';
import { rowOf } from '../../../test/runs.ts';
import { until } from '../../../test/until.ts';
import { clockAt } from '../../clock.ts';
import type { Choice } from '../../feed.ts';
import { blank, lackOf, LOADING, unserved, valueOf } from '../../reading.ts';
import { xy } from '@av/pilot';
import { DAY_MS } from '@av/contracts/time';
import { createFrameResolver } from '../mapframe.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from './index.ts';

function server(...builds: PinnedBuild[]) {
  const rows = builds.map(build => rowOf(build));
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

const [X, Y] = xy(PLACE.lat, PLACE.lon);
const BOX = [X, Y, X, Y] as const;
/** A day whose noon is after the first run, 83 h after its cycle. */
const DAY = { date: Math.floor((CYCLE + 83 * HOUR) / DAY_MS), noonMs: CYCLE + 83 * HOUR };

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
    /* an hour after the first run waits for the later ones */
    const { frameAt, dayViewAt } = createFrameResolver({ runs, clockOf: () => clockAt('UTC', CYCLE) });
    expect(frameAt(PLACE, CYCLE + 76 * HOUR, { model: null })).toBe(LOADING);
    expect(valueOf(frameAt(PLACE, CYCLE + 10 * HOUR, { model: null }))?.run.buildId).toBe('hrdps-74');
    /* and the XC day waits for noon of the day rather than show another moment */
    expect(dayViewAt(BOX, CYCLE + 10 * HOUR, { model: null }, DAY)).toBe(LOADING);
    await until(() => {
      expect(best({ model: 'gfs' })).toEqual(['gfs-168']);
    });

    resolveLongest(longest);
    await becomes(['hrdps-74', 'icon-eu-77', 'gfs-168']);
    expect(best({ model: 'gfs' })).toEqual(['gfs-168', 'icon-eu-77']);
    expect(valueOf(frameAt(PLACE, CYCLE + 76 * HOUR, { model: null }))?.run.buildId).toBe('icon-eu-77');
  });

  it('reads the failure of a later run, and the XC day falls back to the other moment', async () => {
    const { api, runs, becomes } = server(runWith('hrdps', 74), runWith('icon-eu', 77));
    const { frameAt, dayViewAt } = createFrameResolver({ runs, clockOf: () => clockAt('UTC', CYCLE) });
    const baseLatest = api.latest.getMockImplementation()!;
    api.latest.mockImplementation(async (model: string) =>
      model === 'icon-eu' ? Promise.reject(new Error('503')) : baseLatest(model)
    );
    await becomes(['hrdps-74']);
    await until(() => {
      expect(frameAt(PLACE, CYCLE + 76 * HOUR, { model: null })).toEqual(blank('failed'));
    });
    expect(valueOf(dayViewAt(BOX, CYCLE + 10 * HOUR, { model: null }, DAY))?.frame.run.buildId).toBe('hrdps-74');
  });

  it('tells of the end of the map once no later run that may show the hour is loading', async () => {
    const at = CYCLE + 60 * HOUR;
    for (const shows of [true, false]) {
      const longer = runWith('icon-eu', 77);
      const { api, runs, becomes } = server(runWith('hrdps', 74, 48), longer);
      const { frameAt } = createFrameResolver({ runs, clockOf: () => clockAt('UTC', CYCLE) });
      const baseLatest = api.latest.getMockImplementation()!;
      let resolve!: () => void;
      const later = new Promise<void>(done => {
        resolve = done;
      });
      api.latest.mockImplementation(async (model: string) =>
        model === 'icon-eu' ? later.then(() => (shows ? longer : Promise.reject(new Error('503')))) : baseLatest(model)
      );
      await becomes(['hrdps-74']);
      expect(frameAt(PLACE, at, { model: null })).toBe(LOADING);
      resolve();
      /* a failed one keeps the gap, so launches read their own forecasts */
      await until(() => {
        const frame = frameAt(PLACE, at, { model: null });
        expect(shows ? valueOf(frame)?.run.buildId : frame).toEqual(shows ? 'icon-eu-77' : unserved('map-days'));
      });
    }
  });
});
