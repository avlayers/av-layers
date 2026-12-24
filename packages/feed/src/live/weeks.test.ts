import type { ApiClient, PinnedBuild, PointFrame } from '@av/client';
import { DEFAULT_PRODUCT } from '@av/contracts/models';
import {
  STAR_CHECK_GUSTS,
  STAR_CHECK_WIND_ALOFT,
  STAR_CHECK_WIND_LOW,
  STAR_FLAG_STORM,
  STAR_FLAG_UNSTABLE,
  starReasonCode,
  type StarFactor
} from '@av/soaring';
import type { Pos } from '@av/pilot';
import { describe, expect, it, vi } from 'vitest';
import { clockAt } from '../clock.ts';
import { blank, valueOf } from '../reading.ts';
import { climbOf, hourFrom } from './air.ts';
import { airAlong } from './along.ts';
import { Asks } from './asks.ts';
import { createRuns, runFrom } from './runs.ts';
import { frameAt } from './frames.ts';
import { createSeries } from './series.ts';
import { createWeeks } from './weeks.ts';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 7, 13, 8);
const CYCLE = Date.UTC(2026, 7, 13, 0);
const PLACE = { lat: 47.1, lon: 11.3 };
/** A run with a frame for each of `hours`, of which the first `shown` are on the map. */
const buildOf = (
  model: string,
  buildId: string,
  cycle: number,
  hours: readonly number[],
  shown = hours.length
): PinnedBuild =>
  ({
    expiresAtMs: NOW + 48 * HOUR,
    manifest: {
      model,
      buildId,
      cycle: new Date(cycle).toISOString(),
      createdAt: new Date(cycle + 4 * HOUR).toISOString(),
      expiresAt: new Date(NOW + 48 * HOUR).toISOString(),
      mapFrameCount: shown,
      layers: DEFAULT_PRODUCT.layers,
      method: { id: 'm', hash: 'h' },
      frames: hours.map(h => ({ id: `f${h}`, validTime: new Date(cycle + h * HOUR).toISOString() })),
      surfaces: [{ kind: 'native', profiles: {} }],
      descriptors: { layers: {}, bounds: [-180, -90, 180, 90] }
    }
  }) as unknown as PinnedBuild;
const valid = (value: number) => ({ status: 'valid', value, support: 0, interpolated: true, surfaceId: 'native' });
const frameOf = (id: string, change: Record<string, unknown> = {}, layers: Record<string, unknown> = {}): PointFrame =>
  ({
    id,
    validTime: '',
    intervalStart: null,
    intervalEnd: null,
    layers: {
      'wind-10m-u': valid(-2),
      'wind-10m-v': valid(0),
      'wind-gust-10m': valid(6),
      'precip-rate': valid(0),
      'sfc-temp-c': valid(20),
      'sfc-dewpoint-c': valid(8),
      'thermal-velocity': valid(1.8),
      'thermal-top-msl': valid(2900),
      'surface-lcl-msl': valid(2600),
      'cape-jkg': valid(100),
      'cloud-cover-total': valid(40),
      'cloud-cover-low': valid(30),
      ...layers
    },
    profile: {
      status: 'valid',
      modelTerrainM: 1000,
      surfacePressureHpa: 900,
      levels: [
        [1200, 880, 18],
        [2000, 800, 12],
        [3000, 710, 4]
      ].map(([heightM, pressureHpa, temperatureC]) => ({
        heightM,
        pressureHpa,
        temperatureC,
        dewPointC: 2,
        uWindMps: -3,
        vWindMps: 1,
        omegaPaS: -1
      }))
    },
    derived: {
      effectiveCloudLimitM: null,
      mixedLayerLclM: null,
      cuPotentialM: 300,
      overdeveloped: false,
      cloudCapped: true
    },
    ...change
  }) as unknown as PointFrame;

describe('the frame for a moment', () => {
  const build = buildOf('gfs', 'b', CYCLE, [1, 2, 3, 6, 9, 12], 3);
  it('is the nearest one, no further than half its own step', () => {
    expect(frameAt(build, CYCLE + 2.4 * HOUR)).toMatchObject({ id: 'f2', span: 1, shown: true });
    expect(frameAt(build, CYCLE + 7.4 * HOUR)).toMatchObject({ id: 'f6', span: 3, shown: false });
    expect(frameAt(build, CYCLE + 8 * HOUR)).toMatchObject({ id: 'f9' });
  });
  it('is none before the run and after its end', () => {
    expect([frameAt(build, CYCLE - HOUR), frameAt(build, CYCLE + 15 * HOUR)]).toEqual([null, null]);
  });
});

describe('a served hour', () => {
  const build = buildOf('gfs', 'b', CYCLE, [1]);
  const when = { at: CYCLE, hour: 14, span: 1, outlook: false };
  it('says everything in metres and metres a second', () => {
    const hour = hourFrom(frameOf('f1'), build, when)!;
    expect(hour).toMatchObject({
      ground: 1000,
      temp: 20,
      u: -2,
      gust: 6,
      rain: 0,
      cover: { all: 0.4, low: 0.3, mid: null },
      lift: { base: 2600, top: 2600, clouds: 'cumulus' }
    });
    expect(hour.lift.climb).toBeCloseTo(climbOf(1.8), 9);
    expect(climbOf(1.8)).toBeCloseTo(2.44, 1);
    /* one pascal a second upwards is about ten centimetres a second */
    expect(hour.levels[0]!.up).toBeCloseTo(0.097, 2);
  });
  it('passes on what the forecast itself warns of', () => {
    const at = (stars: number | 'hazard', factor: StarFactor, flags = 0, checks = 0) =>
      hourFrom(
        frameOf(
          'f1',
          {},
          {
            'star-rating': stars === 'hazard' ? { ...valid(0), status: 'hazard' } : valid(stars),
            'star-rating-reason': valid(starReasonCode({ status: 'valid', stars: 0, factor, flags, checks })!),
            'storm-level': valid(0)
          }
        ),
        rated,
        when
      )!.risks;
    const rated = {
      ...build,
      manifest: {
        ...build.manifest,
        descriptors: { layers: { 'star-rating': { methodId: 'native-star-rating-v19' } } }
      }
    } as unknown as PinnedBuild;
    const none = { storm: 0, grows: false, showers: false, wind: 0 };
    expect(at(4, 'climb')).toEqual(none);
    expect(at(1, 'storm-nearby', STAR_FLAG_STORM)).toEqual({ ...none, storm: 1 });
    expect(at('hazard', 'storm-nearby', STAR_FLAG_STORM)).toEqual({ ...none, storm: 2 });
    expect(at('hazard', 'showers', STAR_FLAG_STORM)).toEqual({ ...none, showers: true });
    expect([at(4, 'storms'), at(2.5, 'storms'), at(1, 'climb', STAR_FLAG_UNSTABLE)].map(risks => risks?.grows)).toEqual(
      [false, true, true]
    );
    expect(
      [
        at('hazard', 'wind-aloft', 0, STAR_CHECK_WIND_ALOFT),
        at(3, 'climb', 0, STAR_CHECK_WIND_LOW),
        at(3, 'climb', 0, STAR_CHECK_GUSTS)
      ].map(risks => risks?.wind)
    ).toEqual([2, 1, 0]);
    expect(hourFrom(frameOf('f1'), rated, when)!.risks).toBeNull();
  });
  it('leaves a gap where the server has none', () => {
    const hour = hourFrom(
      frameOf(
        'f1',
        {},
        { 'wind-gust-10m': { status: 'unavailable', value: null }, visibility: undefined, 'cape-jkg': undefined }
      ),
      build,
      when
    )!;
    expect([hour.gust, hour.sight, hour.cape]).toEqual([null, null, null]);
    expect(hourFrom(frameOf('f1', { profile: undefined }), build, when)).toBeNull();
  });
});

describe('a week', () => {
  const fine = buildOf(
    'icon-eu',
    'fine',
    CYCLE,
    Array.from({ length: 48 }, (_, i) => i + 1)
  );
  const wide = buildOf(
    'gfs',
    'wide',
    CYCLE - 6 * HOUR,
    Array.from({ length: 150 }, (_, i) => i + 1),
    72
  );
  const older = buildOf(
    'gfs',
    'older',
    CYCLE - 12 * HOUR,
    Array.from({ length: 150 }, (_, i) => i + 1),
    72
  );
  const api = {
    catalog: async () =>
      ['gfs', 'icon-eu'].map(model => ({
        model,
        available: true,
        bounds: [-180, -90, 180, 90],
        nominalDxMeters: model === 'gfs' ? 25_000 : 7000
      })),
    latest: async (model: string) =>
      model === 'gfs' ? { ...wide, retained: [{ buildId: 'older', cycle: older.manifest.cycle }] } : fine,
    run: async () => older,
    isWithdrawn: () => false,
    pointSeries: (build: PinnedBuild) => ({
      dispose() {},
      load: async () => ({
        frames: build.manifest.frames.map(({ id }) =>
          frameOf(id, {}, { 'wind-gust-10m': valid({ fine: 6, wide: 9, older: 3 }[build.manifest.buildId]!) })
        )
      })
    })
  } as unknown as ApiClient;
  const clock = clockAt('Europe/Vienna', NOW);
  const week = async (choice: { model: string | null; before?: number }) => {
    const asks = new Asks();
    const runs = createRuns(api, asks, () => NOW);
    const weeks = createWeeks(createSeries(api, asks), runs, () => clock);
    weeks.week(PLACE, choice);
    return {
      weeks,
      along: (line: readonly Pos[]) => airAlong(weeks, runs, line, choice),
      week: await vi.waitFor(() => {
        const value = valueOf(weeks.week(PLACE, choice));
        expect(value?.at(100)?.gust ?? value?.at(30)?.gust).toBeTruthy();
        return value!;
      })
    };
  };
  it('takes the finest run that reaches a day, and the wide one after it', async () => {
    const { week: best } = await week({ model: null });
    expect([best.at(14)?.gust, best.at(38)?.gust, best.at(86)?.gust]).toEqual([6, 6, 9]);
    expect([best.run(0)?.name, best.run(1)?.name, best.run(3)?.name, best.run(20)]).toEqual([
      'ICON-EU',
      'ICON-EU',
      'GFS',
      null
    ]);
    expect(best.at(86)?.outlook).toBe(true);
    expect(best.at(14)).toMatchObject({ hour: 14, outlook: false });
  });
  it('keeps to one model, or goes back a run', async () => {
    expect((await week({ model: 'gfs' })).week.at(14)?.gust).toBe(9);
    expect((await week({ model: 'gfs', before: 1 })).week.at(14)?.gust).toBe(3);
  });
  it('says when nobody kept a run that old', async () => {
    const { weeks } = await week({ model: 'gfs' });
    weeks.week(PLACE, { model: 'gfs', before: 4 });
    await vi.waitFor(() =>
      expect(weeks.week(PLACE, { model: 'gfs', before: 4 })).toMatchObject({ state: 'blank', gap: 'archive' })
    );
  });
  it('has the same answer for a place along a line', async () => {
    const { along } = await week({ model: null });
    const line = [
      [195_800, 130_000],
      [195_900, 130_000]
    ] as const;
    along(line);
    const air = await vi.waitFor(() => {
      const value = valueOf(along(line));
      expect(value).not.toBeNull();
      return value!;
    });
    expect(air.near([195_850, 130_000])?.at(14)?.gust).toBe(6);
    expect(along([line[0]])).toEqual(blank('outside'));
  });
  it('is new at midnight and in another time zone, and the same as long as nothing changed', async () => {
    let there = clockAt('Europe/Vienna', NOW);
    const asks = new Asks();
    const weeks = createWeeks(
      createSeries(api, asks),
      createRuns(api, asks, () => NOW),
      () => there
    );
    const now = () => valueOf(weeks.week(PLACE, { model: 'gfs' }));
    await vi.waitFor(() => {
      expect(now()?.at(14)).toBeTruthy();
    });
    const before = now()!;
    expect(now()).toBe(before);
    there = clockAt('Europe/Vienna', NOW + 24 * HOUR);
    expect(now()!.at(14)!.at - before.at(14)!.at).toBe(24 * HOUR);
    there = clockAt('America/New_York', NOW);
    expect([now()!.at(14)!.at - before.at(14)!.at, now()!.at(14)!.hour, before.at(14)!.hour]).toEqual([
      6 * HOUR,
      14,
      14
    ]);
  });
  it("knows a run's name, grid and reach", () => {
    expect(runFrom(wide, NOW)).toMatchObject({
      name: 'GFS',
      cycle: CYCLE - 6 * HOUR,
      mapEnd: CYCLE + 66 * HOUR,
      end: CYCLE + 144 * HOUR
    });
  });
});

describe('a week that is still coming', () => {
  const run = buildOf(
    'gfs',
    'b1',
    CYCLE,
    Array.from({ length: 40 }, (_, i) => i + 1)
  );
  const clock = clockAt('Europe/Vienna', NOW);
  const choice = { model: null };
  const NOON = 13;
  const id = frameAt(run, clock.ms(NOON))!.id;
  /** A server that answers when it is told to. */
  const slow = () => {
    const loads: {
      readonly build: PinnedBuild;
      readonly first: string | null | undefined;
      some(frames: readonly PointFrame[]): void;
      all(): void;
      fail(): void;
    }[] = [];
    let builds = [run];
    const api = {
      catalog: async () => [
        {
          model: 'gfs',
          available: true,
          bounds: [-180, -90, 180, 90],
          nominalDxMeters: 25_000,
          latestBuildId: builds.at(-1)!.manifest.buildId
        }
      ],
      latest: async () => builds.at(-1)!,
      isWithdrawn: () => false,
      pointSeries: (build: PinnedBuild) => ({
        dispose() {},
        load: (
          _: unknown,
          _signal: AbortSignal,
          {
            frameId,
            onProgress
          }: {
            readonly frameId?: string | null;
            onProgress(series: { readonly frames: readonly PointFrame[] }, all: number, open: boolean): void;
          }
        ) =>
          new Promise((done, fail) => {
            loads.push({
              build,
              first: frameId,
              some: frames => {
                onProgress({ frames }, 40, true);
              },
              all: () => {
                done({ frames: build.manifest.frames.map(frame => frameOf(frame.id)) });
              },
              fail: () => {
                fail(new Error('cut'));
              }
            });
          })
      })
    } as unknown as ApiClient;
    const asks = new Asks();
    const runs = createRuns(api, asks, () => NOW);
    const series = createSeries(api, asks);
    const weeks = createWeeks(series, runs, () => clock);
    const ask = () => weeks.week(PLACE, choice, NOON);
    return {
      asks,
      runs,
      series,
      along: (line: readonly Pos[]) => airAlong(weeks, runs, line, choice),
      ask,
      load: async (n: number) => {
        ask();
        return vi.waitFor(() => {
          ask();
          expect(loads.length).toBeGreaterThan(n);
          return loads[n]!;
        });
      },
      publish: (build: PinnedBuild) => {
        builds = [...builds, build];
      },
      loads: () => loads
    };
  };
  it('loads the open hour first, and says of every other hour that it is on its way', async () => {
    const { ask, load } = slow();
    const first = await load(0);
    expect(first.first).toBe(id);
    first.some([frameOf(id)]);
    const week = valueOf(ask())!;
    expect([week.at(NOON)?.hour, week.at(NOON + 1), week.at(200)]).toEqual([13, undefined, null]);
    first.all();
    await vi.waitFor(() => {
      expect(valueOf(ask())!.at(NOON + 1)?.hour).toBe(14);
    });
  });
  it('never judges half an hour: the ground without the air above it', async () => {
    const { ask, load } = slow();
    const first = await load(0);
    first.some([frameOf(id, { profile: undefined })]);
    expect(ask().state).toBe('loading');
  });
  it('keeps what came when the signal breaks, and asks for the rest after a retry', async () => {
    const { ask, load, asks, loads } = slow();
    const first = await load(0);
    first.some([frameOf(id)]);
    first.fail();
    await vi.waitFor(() => {
      expect(valueOf(ask())!.at(NOON + 1)).toBeNull();
    });
    expect(valueOf(ask())!.at(NOON)?.hour).toBe(13);
    asks.retry();
    (await load(1)).all();
    await vi.waitFor(() => {
      expect(valueOf(ask())!.at(NOON + 1)?.hour).toBe(14);
    });
    expect(loads().length).toBe(2);
  });
  it('holds a line of a route back until every hour is there', async () => {
    const { along, load } = slow();
    const line = [
      [195_800, 130_000],
      [195_802, 130_000]
    ] as const;
    along(line);
    const first = await load(0);
    along(line);
    first.some([frameOf(id)]);
    expect(along(line).state).toBe('loading');
  });
  it('moves to a newer run once that is loaded, and stays with the old one where it is not', async () => {
    const { ask, load, publish, runs, series } = slow();
    const next = buildOf(
      'gfs',
      'b2',
      CYCLE + 6 * HOUR,
      Array.from({ length: 40 }, (_, i) => i + 1)
    );
    const cycle = () => valueOf(ask())?.run(0)?.cycle;
    (await load(0)).all();
    await vi.waitFor(() => {
      expect(cycle()).toBe(CYCLE);
    });
    await runs.renew(series.follow);
    expect(cycle()).toBe(CYCLE);
    publish(next);
    const cut = runs.renew(series.follow);
    (await load(1)).fail();
    await expect(cut).rejects.toThrow('did not load');
    expect(cycle()).toBe(CYCLE);
    const moved = runs.renew(series.follow);
    const last = await load(2);
    expect(cycle()).toBe(CYCLE);
    last.all();
    await moved;
    expect([cycle(), ask().state, last.build.manifest.buildId]).toEqual([CYCLE + 6 * HOUR, 'ready', 'b2']);
  });
});
