import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { until } from '../../test/until.ts';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NO_STORAGE, NOW, PLACE, valid } from '../../test/served.ts';
import { clockAt } from '../clock.ts';
import type { Choice } from '../feed.ts';
import { blank, valueOf } from '../reading.ts';
import { createDays } from './days.ts';
import { momentIn } from './frames.ts';
import { RequestCache } from './requests.ts';
import { createRuns } from './runs/index.ts';
import { runFrom } from './runs/run.ts';
import { createWeeks } from './weeks.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);
const NOON = 13;
/** Hours of the week in Vienna as epoch ms. */
const ms = (t: number): number => VIENNA.ms(t);
const BEST: Choice = { model: null };
/** The parts of the feed that a week needs, with a server for them. */
function weeksOver(api: ApiClient, clockOf = () => VIENNA, now = () => NOW) {
  const requests = new RequestCache();
  const runs = createRuns(api, requests, now, NO_STORAGE);
  const weeks = createWeeks({ requests, runs, dayOf: createDays(api, requests, runs.leaveOut), clockOf });
  return { requests, runs, weeks };
}
const modelRow = (model: string, metres: number) => ({
  model,
  available: true,
  bounds: [-180, -90, 180, 90],
  nominalDxMeters: metres
});

describe('a week', () => {
  /* it ends in the afternoon of the second day */
  const fine = buildOf({ model: 'icon-eu', id: 'fine', cycle: CYCLE, hours: firstHours(40) });
  const wide = buildOf({ model: 'gfs', id: 'wide', cycle: CYCLE - 6 * HOUR, hours: firstHours(150), shown: 72 });
  const older = buildOf({ model: 'gfs', id: 'older', cycle: CYCLE - 12 * HOUR, hours: firstHours(150), shown: 72 });
  /** The gust of every hour identifies its run. */
  const GUSTS: Readonly<Record<string, number>> = { fine: 6, wide: 9, older: 3 };
  const profile = vi.fn(async ({ manifest }: PinnedBuild, { frames }: { readonly frames: readonly string[] }) => ({
    frames: frames.map(id => frameOf(id, { 'wind-gust-10m': valid(GUSTS[manifest.buildId]!) }))
  }));
  beforeEach(() => {
    profile.mockClear();
  });
  const api = {
    catalog: async () => [modelRow('gfs', 25_000), modelRow('icon-eu', 7000)],
    latest: async (model: string) =>
      model === 'gfs' ? { ...wide, retained: [{ buildId: 'older', cycle: older.manifest.cycle }] } : fine,
    run: async () => older,
    isWithdrawn: () => false,
    sample: async () => ({ frames: [] }),
    profile
  } as unknown as ApiClient;
  /** Reads until the last run has loaded. */
  const loaded = ({ weeks }: ReturnType<typeof weeksOver>, choice: Choice = BEST) =>
    until(() => {
      const week = valueOf(weeks.week(PLACE, choice));
      expect(week?.at(ms(100))?.gust ?? week?.at(ms(30))?.gust).toBeTruthy();
      return week!;
    });

  it('uses the finest run for a day, and the next one after its end', async () => {
    const week = await loaded(weeksOver(api));
    // The longer fallback starts before the first run in the chain.
    expect(week.start).toBe(CYCLE - 5 * HOUR);
    expect([14, 38, 86].map(t => week.at(ms(t))?.gust)).toEqual([6, 6, 9]);
    expect([14, 38, 86, 500].map(t => week.run(ms(t))?.name)).toEqual(['ICON-EU', 'ICON-EU', 'GFS', undefined]);
    expect(week.at(ms(14))).toMatchObject({ hour: 14, at: ms(14), rough: null });
    expect(week.at(ms(86))?.rough).toBe('outlook');
  });
  it('keeps GFS past its hourly map rough where its map goes on (#1546)', async () => {
    const mapped = buildOf({ model: 'gfs', id: 'wide', cycle: CYCLE - 6 * HOUR, hours: firstHours(150) });
    const week = await loaded(
      weeksOver({
        ...api,
        latest: async (model: string) => (model === 'gfs' ? { ...mapped, retained: [] } : fine)
      } as unknown as ApiClient)
    );
    expect(week.at(ms(60))?.rough).toBeNull();
    expect(week.at(ms(86))?.rough).toBe('outlook');
  });
  it('starts with the chosen forecast even when an older model is listed', async () => {
    const noon = CYCLE + 12 * HOUR;
    const ch = buildOf({ model: 'icon-ch1', id: 'older', cycle: CYCLE + 6 * HOUR, hours: firstHours(30) });
    const eu = buildOf({ model: 'icon-eu', id: 'fine', cycle: noon, hours: firstHours(40) });
    vi.spyOn(api, 'catalog').mockResolvedValue(
      [ch, eu].map(({ manifest: { model, cycle } }) => ({ model, cycle, available: true }))
    );
    vi.spyOn(api, 'latest').mockImplementation(async model => (model === 'icon-ch1' ? ch : eu));
    const parts = weeksOver(
      api,
      () => VIENNA,
      () => CYCLE + 20 * HOUR
    );
    const auto = await loaded(parts);
    expect(valueOf(parts.runs.over(PLACE))?.map(run => run.model)).toEqual(['icon-eu', 'icon-ch1']);
    expect(auto.run(noon)).toBeNull();
    expect(auto.start).toBe(noon + HOUR);
    expect(auto.run(noon + HOUR / 2)?.model).toBe('icon-eu');
    expect(auto.run(noon + HOUR)?.model).toBe('icon-eu');
    const selected = await loaded(parts, { model: 'icon-ch1' });
    expect(selected.start).toBe(CYCLE + 7 * HOUR);
    expect(selected.run(noon)?.model).toBe('icon-ch1');
  });
  it('asks a run only for the hours that no finer one has, and for no more than a day of another model', async () => {
    const { weeks } = weeksOver(api);
    const at = (t: number, choice = BEST) => valueOf(weeks.day(PLACE, choice, ms(t)))?.at(ms(t));
    /** The hours that a run was asked for, from midnight today on. */
    const asked = (id: string): readonly number[] =>
      profile.mock.calls.flatMap(([{ manifest }, { frames }]) =>
        manifest.buildId === id
          ? frames.map(frame => VIENNA.t(Date.parse(manifest.cycle) + Number(frame.slice(1)) * HOUR))
          : []
      );
    await until(() => {
      expect([at(41)?.gust, at(43)?.gust]).toEqual([6, 9]);
    });
    expect([Math.max(...asked('fine')), Math.min(...asked('wide'))]).toEqual([42, 43]);
    profile.mockClear();
    await until(() => {
      expect(at(14, { model: 'gfs' })?.gust).toBe(9);
    });
    expect(Math.max(...asked('wide'))).toBeLessThanOrEqual(24);
  });
  it('has the time of the values of an hour, which is the nearest one of the forecast', async () => {
    const sparse = buildOf({ model: 'gfs', id: 'wide', cycle: CYCLE, hours: [3, 6, 9, 12, 100] });
    const alone = { catalog: async () => [modelRow('gfs', 25_000)], latest: async () => sparse };
    const { weeks } = weeksOver({ ...api, ...alone } as unknown as ApiClient);
    const hours = [3, 4, 5, 6, 7];
    await until(() => {
      const week = valueOf(weeks.week(PLACE, BEST));
      const times = hours.map(after => (week!.at(CYCLE + after * HOUR)!.validAt - CYCLE) / HOUR);
      expect(times).toEqual([3, 3, 6, 6, 6]);
    });
  });
  it('uses one selected model, or an earlier run', async () => {
    expect((await loaded(weeksOver(api), { model: 'gfs' })).at(ms(14))?.gust).toBe(9);
    expect((await loaded(weeksOver(api), { model: 'gfs', before: 1 })).at(ms(14))?.gust).toBe(3);
  });
  it('reports a run that is no longer available', async () => {
    const { weeks } = weeksOver(api);
    await until(() => {
      expect(weeks.week(PLACE, { model: 'gfs', before: 4 })).toMatchObject({ state: 'blank', gap: 'archive' });
    });
  });
  it('is the same object until the data, the date or the time zone change', async () => {
    let there = VIENNA;
    const { weeks } = weeksOver(api, () => there);
    const now = () => valueOf(weeks.week(PLACE, { model: 'gfs' }));
    await until(() => {
      expect(now()?.at(ms(14))).toBeTruthy();
    });
    const before = now()!;
    expect(now()).toBe(before);
    there = clockAt('Europe/Vienna', NOW + 24 * HOUR);
    await Promise.resolve();
    expect(now()).not.toBe(before);
    there = clockAt('America/New_York', NOW);
    await until(() => {
      expect(now()?.at(ms(14))).toMatchObject({ hour: 8, at: ms(14) });
    });
  });
  it('has the run of each hour', () => {
    let now = CYCLE;
    const run = runFrom(wide, () => now);
    expect(run).toMatchObject({
      name: 'GFS',
      cycle: CYCLE - 6 * HOUR,
      end: CYCLE + 144 * HOUR,
      late: false
    });
    now += 24 * HOUR;
    expect(run.late).toBe(true);
  });
  it('reports a finer forecast that failed, and uses the next one', async () => {
    const broken = {
      ...api,
      latest: async (model: string) => {
        if (model === 'icon-eu') throw new Error('503');
        return wide;
      }
    } as unknown as ApiClient;
    const parts = weeksOver(broken);
    const week = await until(() => {
      const reading = parts.weeks.week(PLACE, BEST);
      expect(reading).toMatchObject({ state: 'ready', rest: blank('failed') });
      return valueOf(reading)!;
    });
    expect([week.run(ms(14))?.name, week.at(ms(14))?.gust]).toEqual(['GFS', 9]);
    expect(valueOf(parts.runs.over(PLACE))?.map(({ name }) => name)).toEqual(['GFS']);
  });
  it('does not use a coarser forecast while the finer one is loading', async () => {
    let come!: (run: PinnedBuild) => void;
    const slow = {
      ...api,
      latest: (model: string) =>
        model === 'icon-eu'
          ? new Promise(done => {
              come = done;
            })
          : Promise.resolve(wide)
    } as unknown as ApiClient;
    const { weeks } = weeksOver(slow);
    const ask = () => weeks.week(PLACE, BEST);
    await until(() => {
      ask();
      expect(come).toBeTypeOf('function');
    });
    await new Promise(done => {
      setTimeout(done, 40);
    });
    expect(ask().state).toBe('loading');
    come(fine);
    await until(() => {
      expect(valueOf(ask())?.at(ms(14))?.gust).toBe(6);
    });
  });
});

/** A request for a day that the test answers. */
interface Load {
  readonly build: PinnedBuild;
  readonly ids: readonly string[];
  come(): void;
  fail(): void;
}
/** A server that the test controls. Its last run is the newest. */
function slowServer(builds: PinnedBuild[]) {
  const loads: Load[] = [];
  const newest = (): PinnedBuild => builds.at(-1)!;
  const api = {
    catalog: async () => {
      const { buildId, cycle } = newest().manifest;
      return [{ ...modelRow('gfs', 25_000), latestBuildId: buildId, cycle }];
    },
    latest: async () => newest(),
    isWithdrawn: () => false,
    profile: (build: PinnedBuild, { frames: ids }: { readonly frames: readonly string[] }) =>
      new Promise((done, fail) => {
        loads.push({
          build,
          ids,
          come: () => done({ frames: ids.map(id => frameOf(id)) }),
          fail: () => fail(new Error('cut'))
        });
      })
  } as unknown as ApiClient;
  return { api, loads };
}
describe('a week that is still loading', () => {
  /* two days, with one request for each */
  const everyThird = Array.from({ length: 13 }, (_, i) => (i + 1) * 3);
  const run = buildOf({ model: 'gfs', id: 'b1', cycle: CYCLE, hours: everyThird });
  let builds: PinnedBuild[] = [];
  let server: ReturnType<typeof slowServer>;
  let parts: ReturnType<typeof weeksOver>;
  let open = NOON;
  beforeEach(() => {
    builds = [run];
    server = slowServer(builds);
    parts = weeksOver(server.api);
    open = NOON;
  });
  const ask = () => parts.weeks.week(PLACE, BEST, ms(open));
  const at = (t: number) => valueOf(ask())!.at(ms(t));
  /** The request with this number, once it exists. */
  const load = (n: number): Promise<Load> =>
    until(() => {
      ask();
      expect(server.loads.length).toBeGreaterThan(n);
      return server.loads[n]!;
    });
  const comes = (hour: number): Promise<void> =>
    until(() => {
      expect(at(hour)?.hour).toBe(hour % 24);
    });
  const TOMORROW = NOON + 24;

  it('loads the open day first, and shows each day when it is there', async () => {
    open = TOMORROW;
    const [first, second] = [await load(0), await load(1)];
    const hasFrameOf = ({ ids }: Load, t: number): boolean => ids.includes(momentIn(run, ms(t))!.now.id);
    expect([hasFrameOf(first, TOMORROW), hasFrameOf(second, NOON)]).toEqual([true, true]);
    first.come();
    await comes(TOMORROW);
    expect([at(NOON), at(200)]).toEqual([undefined, null]);
    second.come();
    await comes(NOON);
  });
  it('keeps the other days after a failure, and requests the day again after a retry', async () => {
    (await load(1)).come();
    (await load(0)).fail();
    await until(() => {
      expect(at(NOON)).toBeNull();
    });
    expect(at(TOMORROW)?.hour).toBe(NOON);
    parts.requests.retry();
    (await load(2)).come();
    await comes(NOON);
  });
  it('counts runs back from the newest one', async () => {
    const past = (hours: number) =>
      buildOf({ model: 'gfs', id: `b-${hours}`, cycle: CYCLE - hours * HOUR, hours: [6] });
    const kept = [6, 12].map(hours => past(hours).manifest);
    const steps = new Map([past(6), past(12), run].map(build => [build.manifest.buildId, build]));
    const api = {
      ...server.api,
      latest: async () => ({ ...builds.at(-1)!, retained: [...kept, run.manifest] }),
      run: async (_model: string, id: string) => steps.get(id)
    } as unknown as ApiClient;
    const { runs } = weeksOver(api);
    const back = () => valueOf(runs.chain(PLACE, { model: 'gfs', before: 1 }))?.[0]?.build.manifest.buildId;
    await until(() => {
      expect(back()).toBe('b-6');
    });
    builds.push(buildOf({ model: 'gfs', id: 'b2', cycle: CYCLE + 6 * HOUR, hours: firstHours(40) }));
    await runs.renew();
    await until(() => {
      expect(back()).toBe('b1');
    });
  });
  it('uses the best model if the selected one is not available', async () => {
    const { runs } = parts;
    await until(() => {
      expect(valueOf(runs.chain(PLACE, { model: 'arome-gone' }))?.map(({ id }) => id)).toEqual(['gfs']);
    });
  });
  it.each(['isBehind', 'isStored'] as const)('updates %s on the same build without reloading hours', async flag => {
    if (flag === 'isStored') builds[0] = { ...run, fromDevice: true };
    for (const n of [0, 1]) (await load(n)).come();
    await comes(NOON);
    await comes(TOMORROW);
    const { weeks, runs } = parts;
    const day = () => weeks.day(PLACE, BEST, ms(NOON));
    const hour = at(NOON);
    const check = (marked: boolean) => {
      for (const read of [ask, day]) {
        const answer = read();
        expect(valueOf(answer)?.run(ms(NOON))?.[flag]).toBe(marked);
        expect(valueOf(answer)?.at(ms(NOON))).toBe(hour);
        expect(read()).toBe(answer);
      }
      expect(server.loads).toHaveLength(2);
    };
    check(flag === 'isStored');
    if (flag === 'isBehind') {
      builds.push(buildOf({ model: 'gfs', id: 'b2', cycle: CYCLE + 6 * HOUR, hours: everyThird }));
      const latest = vi.spyOn(server.api, 'latest').mockRejectedValue(new Error('cut'));
      await expect(runs.renew()).rejects.toThrow('cut');
      check(false);
      await expect(runs.renew()).rejects.toThrow('cut');
      check(true);
      latest.mockRestore();
      builds.pop();
    }
    builds[0] = run;
    await runs.renew();
    check(false);
  });
  it('changes to a newer run once it has loaded, and keeps the old one otherwise', async () => {
    const { runs } = parts;
    const cycle = () => valueOf(ask())?.run(ms(NOON))?.cycle;
    for (const n of [0, 1]) (await load(n)).come();
    await until(() => {
      expect([cycle(), ask()]).toEqual([CYCLE, expect.not.objectContaining({ rest: expect.anything() })]);
    });
    await runs.renew();
    expect(cycle()).toBe(CYCLE);

    builds.push(buildOf({ model: 'gfs', id: 'b2', cycle: CYCLE + 6 * HOUR, hours: everyThird }));
    const cut = runs.renew();
    (await load(2)).fail();
    (await load(3)).come();
    await expect(cut).rejects.toThrow('did not load');
    expect(cycle()).toBe(CYCLE);

    parts.requests.retry();
    const moved = runs.renew();
    const last = await load(4);
    expect([last.build.manifest.buildId, cycle()]).toEqual(['b2', CYCLE]);
    last.come();
    await moved;
    expect([ask().state, cycle()]).toEqual(['ready', CYCLE + 6 * HOUR]);
  });
});
