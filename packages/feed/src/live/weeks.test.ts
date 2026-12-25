import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild, PointFrame } from '@av/client';
import type { Pos } from '@av/pilot';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NOW, PLACE, valid } from '../../test/served.ts';
import { clockAt } from '../clock.ts';
import type { Choice } from '../feed.ts';
import { blank, valueOf } from '../reading.ts';
import { airAlong } from './along.ts';
import { Asks } from './asks.ts';
import { momentIn } from './frames.ts';
import { createRuns } from './runs/index.ts';
import { runFrom } from './runs/run.ts';
import { createSeries } from './series.ts';
import { createWeeks } from './weeks.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);
const NOON = 13;
/** Hours of the week in Vienna, as the moments the feed speaks in. */
const ms = (t: number): number => VIENNA.ms(t);
const BEST: Choice = { model: null };
/** The feed's own parts over a server that only answers what a week asks. */
function weeksOver(api: ApiClient, clockOf = () => VIENNA, now = () => NOW) {
  const asks = new Asks();
  const runs = createRuns(api, asks, now);
  const series = createSeries(api, asks, runs.leaveOut);
  const weeks = createWeeks(series, runs, clockOf);
  const along = (line: readonly Pos[], choice = BEST) => airAlong(weeks, runs, line, choice);
  return { asks, runs, series, weeks, along };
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
  /** The gust of every hour tells which run it came from. */
  const GUSTS: Readonly<Record<string, number>> = { fine: 6, wide: 9, older: 3 };
  const api = {
    catalog: async () => [modelRow('gfs', 25_000), modelRow('icon-eu', 7000)],
    latest: async (model: string) =>
      model === 'gfs' ? { ...wide, retained: [{ buildId: 'older', cycle: older.manifest.cycle }] } : fine,
    run: async () => older,
    isWithdrawn: () => false,
    pointSeries: ({ manifest }: PinnedBuild) => ({
      dispose() {},
      load: async () => ({
        frames: manifest.frames.map(({ id }) => frameOf(id, { 'wind-gust-10m': valid(GUSTS[manifest.buildId]!) }))
      })
    })
  } as unknown as ApiClient;
  /** Asks until the last run has answered. */
  const loaded = ({ weeks }: ReturnType<typeof weeksOver>, choice = BEST) =>
    vi.waitFor(() => {
      const week = valueOf(weeks.week(PLACE, choice));
      expect(week?.at(ms(100))?.gust ?? week?.at(ms(30))?.gust).toBeTruthy();
      return week!;
    });

  it('takes the finest run that reaches a day, and the wide one after it', async () => {
    const week = await loaded(weeksOver(api));
    expect([14, 38, 86].map(t => week.at(ms(t))?.gust)).toEqual([6, 6, 9]);
    expect([14, 38, 86, 500].map(t => week.run(ms(t))?.name)).toEqual(['ICON-EU', 'ICON-EU', 'GFS', undefined]);
    expect(week.at(ms(14))).toMatchObject({ hour: 14, at: ms(14), rough: false });
    expect(week.at(ms(86))?.rough).toBe(true);
  });
  it('keeps to one model, or goes back a run', async () => {
    expect((await loaded(weeksOver(api), { model: 'gfs' })).at(ms(14))?.gust).toBe(9);
    expect((await loaded(weeksOver(api), { model: 'gfs', before: 1 })).at(ms(14))?.gust).toBe(3);
  });
  it('says when nobody kept a run that old', async () => {
    const { weeks } = weeksOver(api);
    await vi.waitFor(() => {
      expect(weeks.week(PLACE, { model: 'gfs', before: 4 })).toMatchObject({ state: 'blank', gap: 'archive' });
    });
  });
  it('has the same answer for a place along a line', async () => {
    const parts = weeksOver(api);
    const line: readonly Pos[] = [
      [195_800, 130_000],
      [195_900, 130_000]
    ];
    const air = await vi.waitFor(() => {
      const value = valueOf(parts.along(line));
      expect(value).not.toBeNull();
      return value!;
    });
    expect(air.near([195_850, 130_000])?.at(ms(14))?.gust).toBe(6);
    expect(parts.along(line.slice(0, 1))).toEqual(blank('outside'));
  });
  it('is the same as long as nothing changed, and new at midnight and in another time zone', async () => {
    let there = VIENNA;
    const { weeks } = weeksOver(api, () => there);
    const now = () => valueOf(weeks.week(PLACE, { model: 'gfs' }));
    await vi.waitFor(() => {
      expect(now()?.at(ms(14))).toBeTruthy();
    });
    const before = now()!;
    expect(now()).toBe(before);
    there = clockAt('Europe/Vienna', NOW + 24 * HOUR);
    expect(now()).not.toBe(before);
    there = clockAt('America/New_York', NOW);
    expect(now()!.at(ms(14))).toMatchObject({ hour: 8, at: ms(14) });
  });
  it("knows a run's name, grid and reach, and by the clock whether it is late", () => {
    let now = CYCLE;
    const run = runFrom(wide, () => now);
    expect(run).toMatchObject({
      name: 'GFS',
      cycle: CYCLE - 6 * HOUR,
      mapEnd: CYCLE + 66 * HOUR,
      end: CYCLE + 144 * HOUR,
      late: false
    });
    now += 24 * HOUR;
    expect(run.late).toBe(true);
  });
  it('says that a finer forecast did not come, and stands on the next one', async () => {
    const broken = {
      ...api,
      latest: async (model: string) => {
        if (model === 'icon-eu') throw new Error('503');
        return wide;
      }
    } as unknown as ApiClient;
    const parts = weeksOver(broken);
    const week = await vi.waitFor(() => {
      const reading = parts.weeks.week(PLACE, BEST);
      expect(reading).toMatchObject({ state: 'ready', rest: blank('failed') });
      return valueOf(reading)!;
    });
    expect([week.run(ms(14))?.name, week.at(ms(14))?.gust]).toEqual(['GFS', 9]);
    expect(valueOf(parts.runs.over(PLACE))?.map(({ name }) => name)).toEqual(['GFS']);
  });
  it('never stands on a coarser one while the finer is still coming', async () => {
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
    await vi.waitFor(() => {
      ask();
      expect(come).toBeTypeOf('function');
    });
    await new Promise(done => {
      setTimeout(done, 40);
    });
    expect(ask().state).toBe('loading');
    come(fine);
    await vi.waitFor(() => {
      expect(valueOf(ask())?.at(ms(14))?.gust).toBe(6);
    });
  });
});

/** One request for a week, answered by hand. */
interface Load {
  readonly build: PinnedBuild;
  /** The frame that was asked for before all others. */
  readonly first: string | null | undefined;
  some(frames: readonly PointFrame[]): void;
  all(): void;
  fail(): void;
}
interface LoadOptions {
  readonly frameId?: string | null;
  onProgress(series: { readonly frames: readonly PointFrame[] }, all: number, open: boolean): void;
}
/** A server that answers when it is told to. The last of its builds is the newest. */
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
describe('a week that is still coming', () => {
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
  /** The request with this number, once it is made. */
  const load = (n: number): Promise<Load> =>
    vi.waitFor(() => {
      ask();
      expect(server.loads.length).toBeGreaterThan(n);
      return server.loads[n]!;
    });
  const comes = (hour: number): Promise<void> =>
    vi.waitFor(() => {
      expect(at(hour)?.hour).toBe(hour);
    });

  it('loads the open hour first, and says of every other hour that it is on its way', async () => {
    const first = await load(0);
    expect(first.first).toBe(noon);
    first.some([frameOf(noon)]);
    expect([at(NOON)?.hour, at(NOON + 1), at(200)]).toEqual([NOON, undefined, null]);
    first.all();
    await comes(NOON + 1);
  });
  it('never judges half an hour: the ground without the air above it', async () => {
    const first = await load(0);
    first.some([frameOf(noon, {}, { profile: undefined })]);
    expect(ask().state).toBe('loading');
  });
  it('keeps what came when the signal breaks, and asks for the rest after a retry', async () => {
    const first = await load(0);
    first.some([frameOf(noon)]);
    first.fail();
    await vi.waitFor(() => {
      expect(at(NOON + 1)).toBeNull();
    });
    expect(at(NOON)?.hour).toBe(NOON);
    parts.asks.retry();
    (await load(1)).all();
    await comes(NOON + 1);
    expect(server.loads.length).toBe(2);
  });
  it('counts runs back from the newest one there is', async () => {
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
    await vi.waitFor(() => {
      expect(back()).toBe('b-6');
    });
    builds.push(buildOf({ model: 'gfs', id: 'b2', cycle: CYCLE + 6 * HOUR, hours: firstHours(40) }));
    await runs.renew();
    await vi.waitFor(() => {
      expect(back()).toBe('b1');
    });
  });
  it('reads the best model where the chosen one is gone', async () => {
    const { runs } = parts;
    await vi.waitFor(() => {
      expect(valueOf(runs.chain(PLACE, { model: 'arome-gone' }))?.map(({ id }) => id)).toEqual(['gfs']);
    });
  });
  it('holds a line of a route back until every hour is there', async () => {
    const line: readonly Pos[] = [
      [195_800, 130_000],
      [195_802, 130_000]
    ];
    parts.along(line);
    const first = await load(0);
    first.some([frameOf(noon)]);
    expect(parts.along(line).state).toBe('loading');
  });
  it('moves to a newer run once that is loaded, and stays with the old one where it is not', async () => {
    const { runs } = parts;
    const cycle = () => valueOf(ask())?.run(ms(NOON))?.cycle;
    (await load(0)).all();
    await vi.waitFor(() => {
      expect(cycle()).toBe(CYCLE);
    });
    await runs.renew();
    expect(cycle()).toBe(CYCLE);

    builds.push(buildOf({ model: 'gfs', id: 'b2', cycle: CYCLE + 6 * HOUR, hours: firstHours(40) }));
    const cut = runs.renew();
    (await load(1)).fail();
    await expect(cut).rejects.toThrow('did not come');
    expect(cycle()).toBe(CYCLE);

    parts.asks.retry();
    const moved = runs.renew();
    const last = await load(2);
    expect([last.build.manifest.buildId, cycle()]).toEqual(['b2', CYCLE]);
    last.all();
    await moved;
    expect([ask().state, cycle()]).toEqual(['ready', CYCLE + 6 * HOUR]);
  });
});
