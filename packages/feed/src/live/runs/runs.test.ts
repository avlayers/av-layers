import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { PRODUCTS } from '@av/contracts/models';
import type { CatalogModelEntry } from '@av/contracts/publication';
import type { LatLon } from '@av/pilot';
import { until } from '../../../test/until.ts';
import { buildOf, CYCLE, firstHours, HOUR, NOW, PLACE } from '../../../test/served.ts';
import { clockAt } from '../../clock.ts';
import type { Choice } from '../../feed.ts';
import { blank, lackOf, LOADING, valueOf, type Reading } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from './index.ts';
import { isNewer, isOlderList } from './newer.ts';
import { runFrom, runsWith, type LiveRun } from './run.ts';

const SPACING: Readonly<Record<string, number>> = { hrdps: 2500, rrfs: 3000, 'icon-eu': 7000, gfs: 25_000 };
const rowOf = (build: PinnedBuild, more: Partial<CatalogModelEntry> = {}): CatalogModelEntry => {
  const { model, cycle, buildId, expiresAt } = build.manifest;
  const bounds: CatalogModelEntry['bounds'] = [-180, -90, 180, 90];
  const spacing = { nominalDxMeters: SPACING[model]! };
  return { ...{ model, cycle, latestBuildId: buildId, expiresAt, available: true, bounds, ...spacing }, ...more };
};
/** The entry of a model that the server could not read. */
const unreadRow = ({ manifest: { model } }: PinnedBuild): CatalogModelEntry => ({
  ...{ model, available: false, error: 'storage-unavailable', bounds: [-180, -90, 180, 90] },
  nominalDxMeters: SPACING[model]!
});
const buildAt = (model: string, hours = 0, id = `${model}-${100 + hours}`): PinnedBuild =>
  buildOf({ model, id, cycle: CYCLE + hours * HOUR, hours: firstHours(48) });

/** A server with a changing list of runs, and places without data. */
function server(...builds: PinnedBuild[]) {
  const state = {
    builds,
    rows: builds.map(build => rowOf(build)),
    isOut: (_model: string, _place: LatLon): boolean => false,
    /** The list is from the storage of the phone. */
    isListStored: false,
    now: NOW
  };
  const api = {
    catalog: vi.fn(async () => state.rows),
    latest: vi.fn(async (model: string) => {
      const build = state.builds.find(({ manifest }) => manifest.model === model);
      if (!build) throw new Error('404');
      return build;
    }),
    isWithdrawn: vi.fn((_model: string, _id: string) => false),
    sample: vi.fn(async ({ manifest }: PinnedBuild, { layers, ...place }: LatLon & { layers: readonly string[] }) => {
      const status = state.isOut(manifest.model, place) ? 'outside-domain' : 'valid';
      return { frames: [{ layers: Object.fromEntries(layers.map(id => [id, { status, value: null }])) }] };
    })
  };
  const requests = new RequestCache();
  const storage = { setStored: vi.fn(), isListStored: () => state.isListStored };
  const runs = createRuns(api as unknown as ApiClient, requests, () => state.now, storage);
  const best = (place = PLACE, choice: Choice = { model: null }, isSure = false) =>
    valueOf(runs.chain(place, choice, isSure))?.map(({ build }) => build.manifest.buildId);
  /** The runs for a place once they have settled. */
  const becomes = (ids: readonly string[] | undefined, ...how: Parameters<typeof best>): Promise<void> =>
    until(() => {
      expect(best(...how)).toEqual(ids);
    });
  return { state, api, runs, requests, storage, best, becomes };
}

describe('the runs for a place', () => {
  /* a rotated rectangle that ends north of Denver, although its bounding box is much larger */
  const turned = PRODUCTS.find(({ modelId }) => modelId === 'hrdps')!;
  const hrdps = buildOf({ model: 'hrdps', id: 'fine', cycle: CYCLE, hours: firstHours(48), grid: turned.grid });
  const denver = { lat: 39.742, lon: -105.241 };
  const calgary = { lat: 51.05, lon: -114.07 };
  it('have the place in their grid', async () => {
    const { runs, state, becomes } = server(hrdps, buildAt('gfs'));
    state.rows = [rowOf(hrdps, { bounds: [...turned.bounds] }), rowOf(buildAt('gfs'))];
    await becomes(['fine'], calgary);
    await becomes(['gfs-100'], denver);
    expect(valueOf(runs.over(denver))?.map(({ model }) => model)).toEqual(['gfs']);
  });
  it('exclude places without data, known from the map or from any response', async () => {
    const { api, runs, state, best, becomes } = server(buildAt('icon-eu'), buildAt('gfs'));
    state.isOut = model => model === 'icon-eu';
    await becomes(['icon-eu-100']);
    expect(api.sample).not.toHaveBeenCalled();
    /* the map is drawn in the meantime, and has data for the place */
    expect(best(PLACE, { model: null }, true)).toEqual(['icon-eu-100']);
    await becomes(['gfs-100'], PLACE, { model: null }, true);
    expect(best()).toEqual(['icon-eu-100']);

    runs.leaveOut(valueOf(runs.chain(PLACE, { model: null }))![0]!, PLACE);
    expect(best()).toEqual(['gfs-100']);
    expect(best({ lat: PLACE.lat, lon: PLACE.lon + 1 })).toEqual(['icon-eu-100']);
  });
  it('are none outside of all models', async () => {
    const { runs, state } = server(buildAt('icon-eu'));
    state.rows = [rowOf(state.builds[0]!, { bounds: [0, 0, 1, 1] })];
    await until(() => {
      expect(runs.chain(PLACE, { model: null })).toEqual(blank('outside'));
    });
    expect(valueOf(runs.over(PLACE))).toEqual([]);
  });
  it('are missing, and not outside, if all of them have expired', async () => {
    const { state, runs } = server(buildAt('icon-eu'));
    /* also with a clock of the device that is days ahead */
    state.now = NOW + 72 * HOUR;
    await until(() => {
      expect([runs.chain(PLACE, { model: null }), runs.over(PLACE)]).toEqual([blank('failed'), blank('failed')]);
    });
  });
  it('are the best ones if the selected model is not available', async () => {
    const chosen: Choice = { model: 'hrdps' };
    const { state, becomes } = server(hrdps, buildAt('gfs'));
    await becomes(['fine'], calgary, chosen);
    await becomes(['gfs-100'], denver, chosen);
    state.rows = [rowOf(hrdps, { available: false }), rowOf(buildAt('gfs'))];
    const closed = server(...state.builds);
    closed.state.rows = state.rows;
    await closed.becomes(['gfs-100'], calgary, chosen);
  });
});

describe('the runs for a selected model', () => {
  const short = buildAt('icon-eu');
  const long = buildOf({ model: 'gfs', id: 'long', cycle: CYCLE, hours: firstHours(120) });
  it('are its newest one, and after its last hour the best ones', async () => {
    const { becomes, best } = server(short, long);
    await becomes(['icon-eu-100', 'long']);
    await becomes(['icon-eu-100', 'long'], PLACE, { model: 'icon-eu' });
    expect(best(PLACE, { model: 'gfs' })).toEqual(['long']);
  });
  it('are a single one for the comparison of runs', async () => {
    const { becomes } = server(short, long);
    await becomes(['icon-eu-100'], PLACE, { model: 'icon-eu', before: 0 });
  });
});

describe('over time', () => {
  it('an outdated run keeps its place until its successor has loaded', async () => {
    const { state, best, becomes, runs } = server(buildAt('icon-eu'), buildAt('gfs', 24));
    await becomes(['icon-eu-100', 'gfs-124']);
    state.now += 20 * HOUR;
    expect(best()?.[0]).toBe('icon-eu-100');
    expect(valueOf(runs.over(PLACE))![0]!.late).toBe(true);
    /* a new list puts it behind the one that was on time */
    await runs.renew();
    expect(best()?.[0]).toBe('gfs-124');
  });
  it('the forecast of the last draw stays until that of a newer run has loaded, however long ago the draw was', async () => {
    const { state, runs, requests, best } = server(buildAt('gfs'));
    let isLost = false;
    const forecast = (): Reading<string> => {
      const [id] = best() ?? [];
      const load = async (): Promise<string> => {
        if (isLost) throw new Error('503');
        return id!;
      };
      return id ? requests.read('series', id, load, { repeat: forecast }) : LOADING;
    };
    const draw = (): string | null => {
      requests.beginDraw();
      return valueOf(forecast());
    };
    await until(() => {
      expect(draw()).toBe('gfs-100');
    });
    const later = performance.now() + 6 * HOUR;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(later);
    state.builds = [buildAt('gfs', 6)];
    state.rows = state.builds.map(build => rowOf(build));
    isLost = true;
    await expect(runs.renew()).rejects.toThrow();
    expect(draw()).toBe('gfs-100');
    isLost = false;
    clock.mockReturnValue(later + 60_000);
    await runs.renew();
    expect(draw()).toBe('gfs-106');
    clock.mockRestore();
  });
  it('a newer run replaces an older one, but not the other way round', async () => {
    const { state, api, best, becomes, runs } = server(buildAt('gfs', 6));
    await becomes(['gfs-106']);
    state.builds = [buildAt('gfs')];
    state.rows = [rowOf(buildAt('gfs'))];
    await runs.renew();
    expect(best()).toEqual(['gfs-106']);
    /* the list was newer than the run that had loaded */
    state.rows = [rowOf(buildAt('gfs', 12))];
    await runs.renew();
    expect([best(), api.latest.mock.calls.length]).toEqual([['gfs-106'], 2]);
    state.builds = [buildAt('gfs', 12)];
    await runs.renew();
    expect(best()).toEqual(['gfs-112']);
  });
  it('a list with fewer models than the last one is ignored', async () => {
    const { state, best, becomes, runs } = server(buildAt('icon-eu'), buildAt('gfs'));
    await becomes(['icon-eu-100']);
    const { rows } = state;
    state.rows = [rowOf(buildAt('gfs'))];
    await runs.renew();
    expect(best()).toEqual(['icon-eu-100']);
    state.rows = [rowOf(buildAt('icon-eu'), { available: false, expiresAt: undefined }), rows[1]!];
    state.now = NOW + 49 * HOUR;
    await runs.renew();
    expect(runs.chain(PLACE, { model: null })).toEqual(blank('failed'));
  });
  it('a model that the server cannot read keeps its run until that expires', async () => {
    const [fine, coarse] = [buildAt('icon-eu'), buildAt('gfs')];
    const { state, best, becomes, runs } = server(fine, coarse);
    await becomes(['icon-eu-100']);
    state.rows = [unreadRow(fine), unreadRow(coarse)];
    expect([await runs.renew(), best()]).toEqual([false, ['icon-eu-100']]);
    state.now = NOW + 49 * HOUR;
    state.rows = [unreadRow(fine), rowOf(coarse, { expiresAt: undefined })];
    await runs.renew();
    expect(best()).toEqual(['gfs-100']);
  });
  it('a model that is missing in the first list is requested again', async () => {
    const [fine, coarse] = [buildAt('icon-eu'), buildAt('gfs')];
    const { state, becomes, runs, requests } = server(fine, coarse);
    state.rows = [unreadRow(fine), rowOf(coarse)];
    await becomes(['gfs-100']);
    expect(lackOf(runs.chain(PLACE, { model: null }))).toEqual(blank('failed'));
    state.rows = [rowOf(fine), rowOf(coarse)];
    requests.retry();
    await becomes(['icon-eu-100']);
    expect(lackOf(runs.chain(PLACE, { model: null }))).toBeNull();
  });
  it('a list from the phone says nothing about other places, and is requested again', async () => {
    const [fine, coarse] = [buildAt('icon-eu'), buildAt('gfs')];
    const { state, runs, requests, becomes } = server(fine, coarse);
    const saved = rowOf(fine, { bounds: [-23, 29, 45, 70] });
    Object.assign(state, { rows: [saved], isListStored: true });
    const denver = { lat: 39.742, lon: -105.241 };
    const lack = (place: LatLon) => lackOf(runs.chain(place, { model: null }));
    await until(() => expect([lack(denver), lack(PLACE)]).toEqual([blank('failed'), blank('failed')]));
    await becomes(['icon-eu-100']);
    expect(await runs.renew()).toBe(false);
    Object.assign(state, { rows: [saved, rowOf(coarse)], isListStored: false });
    requests.retry();
    await becomes(['gfs-100'], denver);
    expect([lack(denver), await runs.renew()]).toEqual([null, true]);
  });
  it('a list of the server replaces one from the phone, also if it has fewer models', async () => {
    const { state, runs, becomes } = server(buildAt('icon-eu'), buildAt('gfs'));
    state.isListStored = true;
    await becomes(['icon-eu-100']);
    Object.assign(state, { rows: state.rows.slice(1), isListStored: false });
    await runs.renew();
    await becomes(['gfs-100']);
  });
  it('a run is behind once its successor has failed twice, until that has loaded', async () => {
    const { state, api, runs, best, becomes } = server(buildAt('gfs'));
    await becomes(['gfs-100']);
    const isBehind = () => valueOf(runs.chain(PLACE, { model: null }))![0]!.isBehind;
    state.rows = [rowOf(buildAt('gfs', 6))];
    api.latest.mockRejectedValue(new Error('500'));
    await expect(runs.renew()).rejects.toThrow('500');
    expect(isBehind()).toBe(false);
    await expect(runs.renew()).rejects.toThrow('500');
    expect([best(), isBehind()]).toEqual([['gfs-100'], true]);
    api.latest.mockResolvedValue(buildAt('gfs', 6));
    await runs.renew();
    expect([best(), isBehind()]).toEqual([['gfs-106'], false]);
  });
  it.each([false, true])('a withdrawn run disappears even if its replacement fails (stored: %s)', async fromDevice => {
    const [bad, good] = [buildAt('icon-eu', 6), buildAt('icon-eu')];
    const { state, api, runs, requests, becomes } = server({ ...bad, fromDevice }, buildAt('gfs'));
    await becomes(['icon-eu-106']);
    state.rows = [rowOf(good, { rolledBackFrom: ['icon-eu-106'] }), rowOf(buildAt('gfs'))];
    state.builds = [buildAt('gfs')];
    api.isWithdrawn.mockImplementation((_model: string, id: string) => id === 'icon-eu-106');
    await runs.renew();
    await becomes(['gfs-100']);
    state.builds = [good, buildAt('gfs')];
    requests.retry();
    await becomes(['icon-eu-100']);
  });
  it('evicts a run withdrawn between catalogue refreshes', async () => {
    const { state, api, runs, requests, becomes } = server(buildAt('gfs', 6));
    await becomes(['gfs-106']);
    api.isWithdrawn.mockImplementation((_model, id) => id === 'gfs-106');
    expect(runs.chain(PLACE, { model: 'gfs' })).toEqual(blank('failed'));
    expect(requests.held('run')).toEqual([]);
    state.builds = [buildAt('gfs')];
    await becomes(['gfs-100']);
  });
  it.each([false, true])('rejects a lagging latest response after rollback (stored: %s)', async fromDevice => {
    const { state, api, runs, requests, becomes } = server({ ...buildAt('gfs', 6), fromDevice });
    state.rows = [rowOf(buildAt('gfs'), { rolledBackFrom: ['gfs-106'] })];
    api.isWithdrawn.mockImplementation((_model, id) => id === 'gfs-106');
    await until(() => expect(runs.chain(PLACE, { model: null })).toEqual(blank('failed')));
    expect(requests.held('run')).toEqual([]);
    state.builds = [buildAt('gfs')];
    requests.retry();
    await becomes(['gfs-100']);
  });
  it('a run from the phone is replaced by the one of the server, also if that is the same', async () => {
    const stored = { ...buildAt('gfs'), fromDevice: true };
    const { state, runs, storage, becomes } = server(stored);
    await becomes(['gfs-100']);
    const isStored = () => valueOf(runs.chain(PLACE, { model: null }))![0]!.isStored;
    expect([isStored(), await runs.renew()]).toEqual([true, false]);
    state.builds = [buildAt('gfs')];
    expect([await runs.renew(), isStored()]).toEqual([true, false]);
    /* and never the other way round */
    state.builds = [{ ...buildAt('gfs', 6), fromDevice: true }];
    state.rows = [rowOf(buildAt('gfs', 6))];
    await expect(runs.renew()).rejects.toThrow('did not answer');
    expect([isStored(), valueOf(runs.over(PLACE))!.length]).toEqual([false, 1]);
    expect(storage.setStored.mock.calls).toEqual([
      ['gfs-100', true],
      ['gfs-100', false]
    ]);
  });
  it('forwards the lifecycle AbortSignal to catalog/latest and aborts mid-renewal without mutating state', async () => {
    const controller = new AbortController();
    const builds = [buildAt('gfs')];
    let rows = builds.map(build => rowOf(build));
    const receivedSignals: (AbortSignal | undefined)[] = [];
    const api = {
      catalog: vi.fn(async (opts?: { signal?: AbortSignal }) => {
        receivedSignals.push(opts?.signal);
        return rows;
      }),
      latest: vi.fn(async (_model: string, opts?: { signal?: AbortSignal }) => {
        receivedSignals.push(opts?.signal);
        return new Promise<PinnedBuild>((resolve, reject) => {
          if (!opts?.signal) {
            resolve(builds[0]!);
            return;
          }
          if (opts.signal === controller.signal) {
            opts.signal.addEventListener('abort', () => reject(opts.signal!.reason as Error), { once: true });
            return;
          }
          resolve(builds[0]!);
        });
      }),
      isWithdrawn: () => false,
      onWithdrawal: () => vi.fn(),
      sample: vi.fn()
    };
    const requests = new RequestCache();
    const storage = { setStored: vi.fn(), isListStored: () => false };
    const runs = createRuns(api as unknown as ApiClient, requests, () => NOW, storage, controller.signal);
    await until(() => expect(valueOf(runs.chain(PLACE, { model: null }))?.[0]?.build.manifest.buildId).toBe('gfs-100'));

    rows = [rowOf(buildAt('gfs', 6))];
    receivedSignals.length = 0;
    const renewing = runs.renew();
    await until(() => expect(receivedSignals).toHaveLength(2));
    expect(receivedSignals).toEqual([controller.signal, controller.signal]);

    const reason = new Error('disposed');
    controller.abort(reason);
    await expect(renewing).rejects.toBe(reason);
    /* Must NOT mark the run as behind on abort */
    expect(valueOf(runs.chain(PLACE, { model: null }))![0]!.isBehind).toBe(false);
  });
});

describe('comparison of runs', () => {
  const run = (hours: number, buildId: string, rolledBackFrom?: readonly string[]) => ({
    ...{ cycle: new Date(CYCLE + hours * HOUR).toISOString(), buildId },
    ...(rolledBackFrom ? { rolledBackFrom } : {})
  });
  it('a later cycle, a later build, or a rollback is newer', () => {
    const held = run(6, 'b2');
    const others = [run(12, 'a'), run(6, 'b3'), run(0, 'b1', ['b2']), run(0, 'b9'), run(6, 'b1'), held, {}];
    expect(others.map(other => isNewer(other, held))).toEqual([true, true, true, false, false, false, false]);
  });
  it('a list without a model, or with an older run of it, is older', () => {
    const list = [buildAt('icon-eu', 6), buildAt('gfs', 6)].map(build => rowOf(build));
    expect(isOlderList(list, list)).toBe(false);
    expect(isOlderList(list.slice(1), list)).toBe(true);
    expect(isOlderList([rowOf(buildAt('icon-eu')), list[1]!], list)).toBe(true);
    expect(isOlderList([rowOf(buildAt('icon-eu'), { rolledBackFrom: ['icon-eu-106'] }), list[1]!], list)).toBe(false);
    expect(isOlderList([...list, rowOf(buildAt('rrfs'))], list)).toBe(false);
  });
});

it('a run has the name, build identity and grid of its model, also of one that the app does not know', () => {
  const run = (model: string) => runFrom(buildOf({ model, id: 'a', cycle: CYCLE, hours: [] }), () => NOW);
  expect(run('av-wrf')).toMatchObject({ name: 'WRF Caucasus', gridKm: 3, cycle: CYCLE, end: CYCLE, buildId: 'a' });
  expect(run('new-1')).toMatchObject({ name: 'NEW-1', gridKm: 28, buildId: 'a' });
});
describe('the runs for a moment', () => {
  const clock = clockAt('UTC', CYCLE);
  const endingAt = (gridKm: number, end: number) =>
    ({
      gridKm,
      end,
      build: buildOf({ model: 'icon-eu', id: `${gridKm} km`, cycle: CYCLE, hours: firstHours(48) })
    }) as LiveRun;
  const order = (hour: number, ...runs: readonly LiveRun[]): readonly number[] => {
    const midnight = Math.floor(clock.t(CYCLE) / 24) * 24 + 24;
    return runsWith(runs, clock.ms(midnight + hour), clock).map(({ run }) => run.gridKm);
  };
  const dayAt = (hour: number): number => clock.ms(Math.floor(clock.t(CYCLE) / 24) * 24 + 24 + hour);
  it('come with the whole day before those that end around noon, finest first', () => {
    const [noon, evening, late] = [endingAt(2, dayAt(12)), endingAt(7, dayAt(20)), endingAt(25, dayAt(40))];
    expect(order(5, noon, evening, late)).toEqual([7, 25, 2]);
    expect(order(10, endingAt(2, dayAt(14)), evening, late)).toEqual([2, 7, 25]);
  });
});
