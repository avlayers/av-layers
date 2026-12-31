/** The section along a line for mountain waves: its run, its frame, and its columns. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { step, xy, type Pos } from '@av/pilot';
import { buildOf, CYCLE, firstHours, HOUR, NO_STORAGE, NOW, PLACE } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { ready, unserved, valueOf } from '../reading.ts';
import { sectionBetween } from './cut.ts';
import { RequestCache } from './requests.ts';
import { createRuns } from './runs/index.ts';
import { runFrom } from './runs/run.ts';

const fetchTransect = vi.fn();
const sample = vi.fn(async () => ({ frames: [] }));
vi.mock('@av/client/transect', () => ({ fetchTransect: (...how: unknown[]) => fetchTransect(...how) as unknown }));
beforeEach(() => {
  sample.mockClear();
  fetchTransect.mockReset().mockResolvedValue({ columns: [] });
});

const FROM = xy(PLACE.lat, PLACE.lon);
const TO = step(FROM, 90, 20_000);
const clock = clockAt('Europe/Vienna', NOW);
/** Two fine runs. The finest one starts three hours after the other, and ends at 14:00 on the second day. */
const FINE = [
  buildOf({ model: 'icon-ch1', id: 'ch1', cycle: CYCLE + 3 * HOUR, hours: firstHours(33) }),
  buildOf({ model: 'icon-ch2', id: 'ch2', cycle: CYCLE, hours: firstHours(120), shown: 72 })
];
/** The finer run of the two has no vertical wind. */
const NO_RISE = buildOf({ model: 'hrdps', id: 'hrdps', cycle: CYCLE, hours: firstHours(48) });
const RRFS = buildOf({ model: 'rrfs', id: 'rrfs', cycle: CYCLE, hours: firstHours(84) });
const COARSE = [buildOf({ model: 'icon-eu', id: 'eu', cycle: CYCLE, hours: firstHours(120) })];
/** Reads the section at an hour of the first day. */
function sections(
  builds: readonly PinnedBuild[],
  { model = null, latest }: { readonly model?: string | null; readonly latest?: (id: string) => Promise<unknown> } = {}
) {
  const metres: Readonly<Record<string, number>> = {
    'icon-ch1': 1112,
    'icon-ch2': 2224,
    'icon-eu': 6500,
    hrdps: 2500,
    rrfs: 3000
  };
  const byModel = new Map(builds.map(build => [build.manifest.model as string, build]));
  const api = {
    catalog: async () =>
      [...byModel.keys()].map(id => ({
        ...{ model: id, available: true, bounds: [-180, -90, 180, 90] },
        nominalDxMeters: metres[id]
      })),
    latest: latest ?? (async (id: string) => byModel.get(id)),
    isWithdrawn: () => false,
    sample
  } as unknown as ApiClient;
  const requests = new RequestCache();
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
  const server = {} as Parameters<typeof sectionBetween>[0]['server'];
  return (hour: number, to: Pos = TO) =>
    sectionBetween({ requests, runs, clockOf: () => clock, server }, FROM, to, clock.ms(hour), { model });
}

it('is from the finest run that has the hour, with the frame of this run', async () => {
  const at = sections(FINE);
  const asked = async (hour: number) => {
    fetchTransect.mockClear();
    await until(() => {
      at(hour);
      expect(fetchTransect).toHaveBeenCalled();
    });
    const [, { manifest }, { frame }] = fetchTransect.mock.calls[0] as [unknown, PinnedBuild, { frame: string }];
    const { validTime } = manifest.frames.find(({ id }) => id === frame)!;
    return [manifest.buildId, Date.parse(validTime) - clock.ms(hour)];
  };
  expect([await asked(14), await asked(24 + 10), await asked(24 + 16)]).toEqual([
    ['ch1', 0],
    ['ch1', 0],
    ['ch2', 0]
  ]);
});
it('has the air of every column from the ground up', async () => {
  fetchTransect.mockResolvedValue({
    columns: [
      { distanceM: 0, terrainM: 600, z: [3000, null, 900], w: [1.5, 9, -0.5], uAlong: [20, 9, 5], rh: [40, 9, 70] }
    ]
  });
  const at = sections(FINE);
  const columns = await until(() => valueOf(at(14)) ?? Promise.reject(new Error('loading')));
  expect(columns).toMatchObject({ run: { model: 'icon-ch1' } });
  expect(columns.columns).toEqual([
    { metres: 0, ground: 600, z: [900, 3000], rise: [-0.5, 1.5], along: [5, 20], humidity: [70, 40] }
  ]);
});
it('is from the next fine run where the finest one has no vertical wind', async () => {
  const at = sections([NO_RISE, RRFS]);
  await until(() => {
    at(14);
    expect(fetchTransect).toHaveBeenCalled();
  });
  expect(fetchTransect.mock.calls.map(([, build]) => (build as PinnedBuild).manifest.buildId)).toEqual(['rrfs']);
  /* the manifests decide */
  expect(sample).not.toHaveBeenCalled();
});
it('is also from a run that ends with the finest one', async () => {
  const at = sections([NO_RISE, buildOf({ model: 'rrfs', id: 'short', cycle: CYCLE, hours: firstHours(48) })]);
  await until(() => {
    at(14);
    expect(fetchTransect).toHaveBeenCalled();
  });
  expect((fetchTransect.mock.calls[0] as [unknown, PinnedBuild])[1].manifest.buildId).toBe('short');
});
it('is blank without vertical wind, and does not replace a model the pilot chose', async () => {
  const [alone, chosen] = [sections([NO_RISE]), sections([NO_RISE, RRFS], { model: 'hrdps' })];
  await until(() => {
    expect([alone(14), chosen(14)]).toEqual([unserved('wave'), unserved('wave')]);
  });
  expect(fetchTransect).not.toHaveBeenCalled();
});
it('does not replace a past run by a newer one', () => {
  const runOf = (build: PinnedBuild) => runFrom(build, () => NOW);
  const over = vi.fn(() => ready([runOf(RRFS)]));
  const runs = { chain: () => ready([runOf(NO_RISE)]), over } as unknown as ReturnType<typeof createRuns>;
  const options = { requests: new RequestCache(), runs, clockOf: () => clock, server: { baseUrl: '' } };
  /* the past run ends before this hour */
  const cut = sectionBetween(options, FROM, TO, CYCLE + 60 * HOUR, { model: 'rrfs', before: 1 });
  expect([cut, over.mock.calls.length]).toEqual([unserved('wave'), 0]);
});
it('waits for a finer answer while another run is loading, and says when it did not load', async () => {
  const only = async (id: string): Promise<unknown> => (id === 'hrdps' ? NO_RISE : new Promise(() => {}));
  const waiting = sections([NO_RISE, RRFS], { latest: only });
  const failing = sections([NO_RISE, RRFS], {
    latest: async id => (id === 'hrdps' ? NO_RISE : Promise.reject(new Error('503')))
  });
  await until(() => {
    failing(14);
    expect(failing(14)).toMatchObject({ state: 'blank', why: 'failed' });
  });
  expect(waiting(14).state).toBe('loading');
});
it('is blank where no column has a vertical wind', async () => {
  const column = { distanceM: 0, terrainM: 600, z: [900, 3000], w: [null, null], uAlong: [5, 20], rh: [70, 40] };
  fetchTransect.mockResolvedValue({ columns: [column, { ...column, z: [], w: [], uAlong: [], rh: [] }] });
  const at = sections(FINE);
  await until(() => {
    expect(at(14)).toEqual(unserved('wave'));
  });
});
it('needs a fine grid and a line of at least 1 km', async () => {
  const [coarse, fine] = [sections(COARSE), sections(FINE)];
  await until(() => {
    expect([coarse(14).state, fine(14, step(FROM, 90, 400)).state]).toEqual(['blank', 'blank']);
  });
});
