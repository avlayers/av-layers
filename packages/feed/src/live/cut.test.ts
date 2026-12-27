/** The section along a line for mountain waves: its run, its frame, and its columns. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { step, xy, type Pos } from '@av/pilot';
import { buildOf, CYCLE, firstHours, HOUR, NO_STORAGE, NOW, PLACE } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { valueOf } from '../reading.ts';
import { sectionBetween } from './cut.ts';
import { RequestCache } from './requests.ts';
import { createRuns } from './runs/index.ts';

const fetchTransect = vi.fn();
vi.mock('@av/client/transect', () => ({ fetchTransect: (...how: unknown[]) => fetchTransect(...how) as unknown }));
beforeEach(() => {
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
const COARSE = [buildOf({ model: 'icon-eu', id: 'eu', cycle: CYCLE, hours: firstHours(120) })];
/** Reads the section at an hour of the first day. */
function sections(builds: readonly PinnedBuild[]) {
  const metres: Readonly<Record<string, number>> = { 'icon-ch1': 1112, 'icon-ch2': 2224, 'icon-eu': 6500 };
  const byModel = new Map(builds.map(build => [build.manifest.model as string, build]));
  const api = {
    catalog: async () =>
      [...byModel.keys()].map(model => ({
        ...{ model, available: true, bounds: [-180, -90, 180, 90] },
        nominalDxMeters: metres[model]
      })),
    latest: async (model: string) => byModel.get(model),
    isWithdrawn: () => false
  } as unknown as ApiClient;
  const requests = new RequestCache();
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
  const server = {} as Parameters<typeof sectionBetween>[0]['server'];
  return (hour: number, to: Pos = TO) =>
    sectionBetween({ requests, runs, clockOf: () => clock, server }, FROM, to, clock.ms(hour), { model: null });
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
  expect(columns).toEqual([
    { metres: 0, ground: 600, z: [900, 3000], rise: [-0.5, 1.5], along: [5, 20], humidity: [70, 40] }
  ]);
});
it('needs a fine grid and a line of at least 1 km', async () => {
  const [coarse, fine] = [sections(COARSE), sections(FINE)];
  await until(() => {
    expect([coarse(14).state, fine(14, step(FROM, 90, 400)).state]).toEqual(['blank', 'blank']);
  });
});
