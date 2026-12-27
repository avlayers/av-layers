import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiClient, PinnedBuild, PointFrame } from '@av/client';
import { until } from '../../test/until.ts';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NO_STORAGE, NOW, PLACE, valid } from '../../test/served.ts';
import { clockAt } from '../clock.ts';
import type { Choice } from '../feed.ts';
import { blank, valueOf } from '../reading.ts';
import { momentIn } from './frames.ts';
import { RequestCache } from './requests.ts';
import { createRuns } from './runs/index.ts';
import { runFrom } from './runs/run.ts';
import { createSeries } from './series.ts';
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
  const series = createSeries(api, requests, runs.leaveOut);
  const weeks = createWeeks(series, runs, clockOf);
  return { requests, runs, series, weeks };
}
const modelRow = (model: string, metres: number) => ({
  model,
  available: true,
  bounds: [-180, -90, 180, 90],
  nominalDxMeters: metres
});

describe('a week', () => {
  const fine = buildOf({ model: 'icon-eu', id: 'fine', cycle: CYCLE, hours: firstHours(48) });
  const wide = buildOf({ model: 'gfs', id: 'wide', cycle: CYCLE - 6 * HOUR, hours: firstHours(150), shown: 72 });
  const older = buildOf({ model: 'gfs', id: 'older', cycle: CYCLE - 12 * HOUR, hours: firstHours(150), shown: 72 });
  /** The gust of every hour identifies its run. */
  const GUSTS: Readonly<Record<string, number>> = { fine: 6, wide: 9, older: 3 };
  const api = {
    catalog: async () => [modelRow('gfs', 25_000), modelRow('icon-eu', 7000)],
    latest: async (model: string) =>
      model === 'gfs' ? { ...wide, retained: [{ buildId: 'older', cycle: older.manifest.cycle }] } : fine,
    run: async () => older,
    isWithdrawn: () => false,
    sample: async () => ({ frames: [] }),
    pointSeries: ({ manifest }: PinnedBuild) => ({
      dispose() {},
      load: async () => ({
        frames: manifest.frames.map(({ id }) => frameOf(id, { 'wind-gust-10m': valid(GUSTS[manifest.buildId]!) }))
      })
    })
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
    expect([14, 38, 86].map(t => week.at(ms(t))?.gust)).toEqual([6, 6, 9]);
    expect([14, 38, 86, 500].map(t => week.run(ms(t))?.name)).toEqual(['ICON-EU', 'ICON-EU', 'GFS', undefined]);
    expect(week.at(ms(14))).toMatchObject({ hour: 14, at: ms(14), rough: null });
    expect(week.at(ms(86))?.rough).toBe('outlook');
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
    expect(now()).not.toBe(before);
    there = clockAt('America/New_York', NOW);
    expect(now()!.at(ms(14))).toMatchObject({ hour: 8, at: ms(14) });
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

/** A request for a week that the test answers. */
interface Load {
  readonly build: PinnedBuild;
  /** The frame that was requested first. */
  readonly first: string | null | undefined;
  some(frames: readonly PointFrame[]): void;
  all(): void;
  fail(): void;
}
interface LoadOptions {
  readonly frameId?: string | null;
  onProgress(series: { readonly frames: readonly PointFrame[] }, all: number, open: boolean): void;
}
/** A server that the test controls. Its last run is the newest. */
function slowServer(builds: PinnedBuild[]) {
  const loads: Load[] = [];
  const newest = (): PinnedBuild => builds.at(-1)!;
  const open = (build: PinnedBuild, { frameId, onProgress }: LoadOptions) =>
    new Promise((done, fail) => {
      loads.push({
        build,
        first: frameId,
        some: frames => onProgress({ frames }, build.manifest.frames.length, true),
        all: () => done({ frames: build.manifest.frames.map(({ id }) => frameOf(id)) }),
        fail: () => fail(new Error('cut'))
      });
    });
  const api = {
    catalog: async () => {
      const { buildId, cycle } = newest().manifest;
      return [{ ...modelRow('gfs', 25_000), latestBuildId: buildId, cycle }];
    },
    latest: async () => newest(),
    isWithdrawn: () => false,
    pointSeries: (build: PinnedBuild) => ({
      dispose() {},
      load: (_place: unknown, _signal: AbortSignal, options: LoadOptions) => open(build, options)
    })
  } as unknown as ApiClient;
  return { api, loads };
}
describe('a week that is still loading', () => {
  const run = buildOf({ model: 'gfs', id: 'b1', cycle: CYCLE, hours: firstHours(40) });
  const noon = momentIn(run, ms(NOON))!.now.id;
  let builds: PinnedBuild[] = [];
  let server: ReturnType<typeof slowServer>;
  let parts: ReturnType<typeof weeksOver>;
  beforeEach(() => {
    builds = [run];
    server = slowServer(builds);
    parts = weeksOver(server.api);
  });
  const ask = () => parts.weeks.week(PLACE, BEST, ms(NOON));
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
      expect(at(hour)?.hour).toBe(hour);
    });

  it('loads the current hour first', async () => {
    const first = await load(0);
    expect(first.first).toBe(noon);
    first.some([frameOf(noon)]);
    expect([at(NOON)?.hour, at(NOON + 1), at(200)]).toEqual([NOON, undefined, null]);
    first.all();
    await comes(NOON + 1);
  });
  it('has no hour with only half of its data', async () => {
    const first = await load(0);
    first.some([frameOf(noon, {}, { profile: undefined })]);
    expect(ask().state).toBe('loading');
  });
  it('keeps the loaded part after a failure and requests the rest after a retry', async () => {
    const first = await load(0);
    first.some([frameOf(noon)]);
    first.fail();
    await until(() => {
      expect(at(NOON + 1)).toBeNull();
    });
    expect(at(NOON)?.hour).toBe(NOON);
    parts.requests.retry();
    (await load(1)).all();
    await comes(NOON + 1);
    expect(server.loads.length).toBe(2);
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
  it('changes to a newer run once it has loaded, and keeps the old one otherwise', async () => {
    const { runs } = parts;
    const cycle = () => valueOf(ask())?.run(ms(NOON))?.cycle;
    (await load(0)).all();
    await until(() => {
      expect(cycle()).toBe(CYCLE);
    });
    await runs.renew();
    expect(cycle()).toBe(CYCLE);

    builds.push(buildOf({ model: 'gfs', id: 'b2', cycle: CYCLE + 6 * HOUR, hours: firstHours(40) }));
    const cut = runs.renew();
    (await load(1)).fail();
    await expect(cut).rejects.toThrow('did not load');
    expect(cycle()).toBe(CYCLE);

    parts.requests.retry();
    const moved = runs.renew();
    const last = await load(2);
    expect([last.build.manifest.buildId, cycle()]).toEqual(['b2', CYCLE]);
    last.all();
    await moved;
    expect([ask().state, cycle()]).toEqual(['ready', CYCLE + 6 * HOUR]);
  });
});
