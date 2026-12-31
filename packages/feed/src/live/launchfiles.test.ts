import { beforeEach, describe, expect, it, vi } from 'vitest';
import { launchBytes } from '~tests/launch-tile-fixture';
import { STATUS_NO_LIFT } from '@av/contracts/layers';
import { decodeLaunchTile, LAUNCH_FILE_WIND_AGL_M, type LaunchTile } from '@av/contracts/launch-file';
import { call, checkOf, DEFAULT_LIMITS, facts, type LatLon, type Spot } from '@av/pilot';
import { read, RULES, strongestWind, windAt, type Fit, type Hour } from '@av/air';
import { STAR_CHECK_GUSTS, STAR_CHECK_WIND_ALOFT, starReasonCode } from '@av/soaring';
import { slope } from '../../../pilot/test/noon.ts';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NOW, valid } from '../../test/served.ts';
import { GROUND, LAUNCHES, tileOf, type TileSetup } from '../../test/launch-tile.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { blank, LOADING, ready, valueOf } from '../reading.ts';
import { standIn } from '../standin.ts';
import type { DayOf } from './days.ts';
import { createLaunchFiles } from './launchfiles.ts';
import { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { runFrom, type LiveRun } from './runs/run.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);
const runOf = (model: string, hours: number): LiveRun =>
  runFrom(buildOf({ model, id: model, cycle: CYCLE, hours: firstHours(hours) }), () => NOW);
/** A fine run for a day, and a coarse one for the week. */
const [FINE, HRDPS, COARSE] = [runOf('icon-eu', 36), runOf('hrdps', 48), runOf('gfs', 150)];
const NOON = CYCLE + 11 * HOUR;
const [LAUNCH] = LAUNCHES as [LatLon];
const FAR = { lat: 47.1, lon: 14 };

const ALOFT_CAUTION = starReasonCode({
  status: 'valid',
  stars: 0.5,
  factor: 'wind-aloft',
  flags: 0,
  checks: STAR_CHECK_WIND_ALOFT
})!;
const ALOFT_HAZARD = starReasonCode({
  status: 'hazard',
  stars: 0,
  factor: 'wind-aloft',
  flags: 0,
  checks: STAR_CHECK_WIND_ALOFT
})!;
const GUST_HAZARD = starReasonCode({
  status: 'hazard',
  stars: 0,
  factor: 'gusts',
  flags: 0,
  checks: STAR_CHECK_GUSTS
})!;

let setup: TileSetup = {};
/** Runs without a file. */
let late: readonly LiveRun[] = [];
const launchTile = vi.fn(async (build: LiveRun['build']): Promise<LaunchTile | null | undefined> => {
  const run = [FINE, HRDPS, COARSE].find(one => one.build === build)!;
  return late.includes(run) ? null : tileOf(run, LAUNCHES, setup);
});
const whole = vi.fn(() => LOADING);
/** Days of runs without a file. */
const wholeDay = vi.fn<DayOf>(() => LOADING);
beforeEach(() => {
  late = [];
  setup = {};
  for (const calls of [launchTile, whole, wholeDay]) calls.mockClear();
});
function start(requests = new RequestCache(), chain = [FINE, COARSE], dayOf: DayOf = wholeDay) {
  const runs = { chain: () => ready(chain), leaveOut: vi.fn() } as unknown as Runs;
  const weeks = { week: whole };
  return createLaunchFiles({ api: { launchTile }, requests, runs, clockOf: () => VIENNA, weeks, wholeDay: dayOf });
}
const BEST = { model: null };

/** An east-facing launch at `alt` m MSL, matching the repro's 2 m/s E surface wind and 3 m/s E 750 m wind. */
const eastSpot = (alt: number): Spot =>
  slope({
    ...LAUNCH,
    alt,
    faces: 90,
    sectors: [0, 1, 2, 1, 0, 0, 0, 0] as Fit[]
  });

/** Loads the noon hour via `week` and via `hoursAt`, verifying both paths return the same published wind profile. */
async function loadBoth(): Promise<{ readonly byWeek: Hour; readonly byMap: Hour }> {
  const weekFiles = start();
  const byWeek = await until(() => {
    const known = valueOf(weekFiles.week(LAUNCH, LAUNCHES, BEST, NOON))?.at(NOON);
    expect(known).toBeTruthy();
    return known!;
  });
  const mapFiles = start();
  const byMap = await until(() => {
    const known = valueOf(mapFiles.hoursAt({ places: LAUNCHES, ms: NOON, choice: BEST, repeat() {} })[0]!);
    expect(known).toBeTruthy();
    return known!;
  });
  return { byWeek, byMap };
}

it('checks the launch file run before its hour stands in', async () => {
  const withdrawn = vi.spyOn(FINE, 'isWithdrawn');
  try {
    const { byMap, byWeek } = await loadBoth();
    expect([standIn(byMap), standIn(byWeek)]).toEqual([byMap, byWeek]);
    withdrawn.mockReturnValue(true);
    expect([standIn(byMap), standIn(byWeek)]).toEqual([undefined, undefined]);
  } finally {
    withdrawn.mockRestore();
  }
});

describe('a list', () => {
  const weekOf = (files = start(), among: readonly LatLon[] = LAUNCHES, launch = LAUNCH) =>
    files.week(launch, among, BEST, NOON);
  it('has the weeks of all launches from one file for each run', async () => {
    const files = start();
    const week = await until(() => {
      const loaded = valueOf(weekOf(files));
      expect(loaded?.at(CYCLE + 100 * HOUR)).toBeTruthy();
      return loaded!;
    });
    for (const launch of LAUNCHES) expect(weekOf(files, LAUNCHES, launch).state).toBe('ready');
    expect([launchTile.mock.calls.length, whole.mock.calls.length]).toEqual([2, 0]);
    expect([week.run(NOON), week.run(CYCLE + 100 * HOUR)]).toEqual([FINE, COARSE]);
  });
  it('has the values of the file, with wind supported only up to its published height plus support margin', async () => {
    const files = start();
    const hour = await until(() => {
      const known = valueOf(weekOf(files))?.at(NOON);
      expect(known).toBeTruthy();
      return known!;
    });
    expect(hour).toMatchObject({ ground: GROUND, gust: 6, rain: 0, storm: 0, temp: null });
    expect(hour.lift).toMatchObject({ top: 2600, base: 2700, clouds: 'cumulus' });
    /* single vector at ground + 750 m cannot establish a full column */
    expect(hour.levels).toHaveLength(1);
    expect(hour.levels[0]!.z).toBe(GROUND + LAUNCH_FILE_WIND_AGL_M);
    expect(read(hour).missing.has('levels')).toBe(true);
    /* 2 m/s from the east at the ground, 5 m/s from the west at 750 m AGL, interpolated in between, null above support */
    const winds = [10, 380, LAUNCH_FILE_WIND_AGL_M].map(up => windAt(hour, GROUND + up)!.u);
    expect(winds).toEqual([-2, 1.5, 5].map(speed => expect.closeTo(speed, 0)));
    expect(windAt(hour, GROUND + 1600)).toBeNull();
    expect(strongestWind(hour, GROUND, GROUND + LAUNCH_FILE_WIND_AGL_M)).toBe(5);
  });
  it('has whole forecasts if few of its launches are close together', () => {
    expect(weekOf(start(), [LAUNCH, FAR])).toBe(LOADING);
    expect(whole).toHaveBeenCalledWith(LAUNCH, BEST, NOON);
    expect(launchTile).not.toHaveBeenCalled();
  });
  it('has the whole forecast of a run without a file, and of a launch that is not in it', async () => {
    late = [COARSE];
    const files = start();
    await until(() => {
      expect(valueOf(weekOf(files))?.at(NOON)?.gust).toBe(6);
      expect(new Set(wholeDay.mock.calls.map(([run]) => run))).toEqual(new Set([COARSE]));
    });
    late = [];
    const moved = { lat: 47.102, lon: LAUNCH.lon };
    const fresh = start();
    await until(() => {
      weekOf(fresh, LAUNCHES, moved);
      expect(wholeDay.mock.calls.some(([run, { lat }]) => run === FINE && lat === moved.lat)).toBe(true);
    });
  });
});

describe('published wind height (#1610)', () => {
  const repro: TileSetup = {
    ground: 500,
    aloftMps: 3,
    aloftFromDeg: 90,
    values: {
      'wind-10m-u': -2,
      'wind-10m-v': 0,
      'wind-gust-10m': 3,
      'usable-lift-msl': 2600,
      'usable-lift-agl': 2100
    }
  };

  it('marks a mountain launch aloft-unchecked in both hoursAt and week while a full column with 15 m/s aloft is no/aloft', async () => {
    setup = repro;
    const { byWeek, byMap } = await loadBoth();
    const mountain = eastSpot(1000);
    const low = eastSpot(500);

    for (const hour of [byWeek, byMap]) {
      expect(hour.ground).toBe(500);
      expect(hour.risks?.wind).toBe(0);
      expect(hour.levels).toHaveLength(1);
      expect(hour.levels[0]!.z).toBe(500 + LAUNCH_FILE_WIND_AGL_M);
      expect(read(hour).missing.has('levels')).toBe(true);
      /* launch-relative wind at 1,030 m is supported by interpolation between 502 m and 1,250 m */
      const atLaunch = windAt(hour, mountain.alt + RULES.overLaunch);
      expect(atLaunch?.speed).toBeGreaterThan(2);
      expect(atLaunch?.speed).toBeLessThan(3);
      /* 1,750 m MSL (750 m above 1,000 m launch = 1,250 m above model ground) is NOT measured by the launch file */
      expect(windAt(hour, mountain.alt + RULES.aloft)).toBeNull();

      const mountainCall = call(facts(hour, mountain), mountain, DEFAULT_LIMITS, { airspace: null });
      expect(checkOf(mountainCall, ['aloft'])).toMatchObject({ verdict: 'unknown', reason: 'aloft-unchecked' });
      expect(checkOf(mountainCall, ['lee'])).toMatchObject({ verdict: 'unknown', reason: 'aloft-unchecked' });
      expect(mountainCall).toMatchObject({ verdict: 'ok', soft: true, reason: 'aloft-unchecked' });

      /* low control: launch at model ground checks 1,250 m MSL, which IS published, while +30 m launch wind is interpolated */
      expect(windAt(hour, low.alt + RULES.aloft)?.speed).toBeCloseTo(3, 5);
      const lowCall = call(facts(hour, low), low, DEFAULT_LIMITS, { airspace: null });
      expect(checkOf(lowCall, ['aloft'])).toMatchObject({ verdict: 'ok', reason: null });
      expect(checkOf(lowCall, ['lee'])).toMatchObject({ verdict: 'ok', reason: null });
      expect(lowCall).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });

      /* full column with 15 m/s at 1,750 m MSL gives no / aloft */
      const fullColumn: Hour = {
        ...hour,
        levels: [
          ...hour.levels,
          { z: 1500, temp: null, dew: null, u: -9, v: 0, up: null },
          { z: 1750, temp: null, dew: null, u: -15, v: 0, up: null }
        ]
      };
      expect(read(fullColumn).missing.has('levels')).toBe(false);
      const fullCall = call(facts(fullColumn, mountain), mountain, DEFAULT_LIMITS, { airspace: null });
      expect(checkOf(fullCall, ['aloft'])).toMatchObject({ verdict: 'no', reason: 'aloft', value: 15 });
      expect(fullCall).toMatchObject({ verdict: 'no', soft: false, reason: 'aloft' });
    }
  });

  it('respects the 150 m vs 151 m upper support boundary above the single published level', async () => {
    setup = repro;
    const { byWeek, byMap } = await loadBoth();
    const publishedZ = 500 + LAUNCH_FILE_WIND_AGL_M;
    for (const hour of [byWeek, byMap]) {
      expect(windAt(hour, publishedZ + 150)?.speed).toBeCloseTo(3, 5);
      expect(windAt(hour, publishedZ + 151)).toBeNull();

      const atEdge = eastSpot(500 + 150);
      const pastEdge = eastSpot(500 + 151);
      const edgeCall = call(facts(hour, atEdge), atEdge, DEFAULT_LIMITS, { airspace: null });
      const pastCall = call(facts(hour, pastEdge), pastEdge, DEFAULT_LIMITS, { airspace: null });
      expect(checkOf(edgeCall, ['aloft'])).toMatchObject({ verdict: 'ok', reason: null });
      expect(edgeCall).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });
      expect(checkOf(pastCall, ['aloft'])).toMatchObject({ verdict: 'unknown', reason: 'aloft-unchecked' });
      expect(pastCall).toMatchObject({ verdict: 'ok', soft: true, reason: 'aloft-unchecked' });
    }
  });

  it('keeps explicit ground and leaves aloft unchecked when aloft wind is absent', async () => {
    setup = { ...repro, aloftMps: NaN, aloftFromDeg: NaN };
    const { byWeek, byMap } = await loadBoth();
    const low = eastSpot(500);
    for (const hour of [byWeek, byMap]) {
      expect(hour.ground).toBe(500);
      expect(hour.levels).toEqual([]);
      expect(windAt(hour, 500 + LAUNCH_FILE_WIND_AGL_M)).toBeNull();
      const judged = call(facts(hour, low), low, DEFAULT_LIMITS, { airspace: null });
      expect(checkOf(judged, ['aloft'])).toMatchObject({ verdict: 'unknown', reason: 'aloft-unchecked' });
      expect(checkOf(judged, ['lee'])).toMatchObject({ verdict: 'unknown', reason: 'aloft-unchecked' });
    }
  });

  it('never fabricates ground or levels when model ground is unavailable', async () => {
    setup = { ...repro, ground: NaN };
    const weekFiles = start();
    await until(() => {
      const week = valueOf(weekFiles.week(LAUNCH, LAUNCHES, BEST, NOON));
      expect(week).toBeTruthy();
      expect(week!.at(NOON)).toBeNull();
    });

    const mapFiles = start();
    await until(() => {
      const result = mapFiles.hoursAt({ places: LAUNCHES, ms: NOON, choice: BEST, repeat() {} })[0]!;
      expect(result.state).toBe('ready');
      expect(valueOf(result)).toBeNull();
    });
  });

  it('keeps real upper wind hazards, known aloft warnings, lee, and gust outcomes intact', async () => {
    const mountain = eastSpot(1000);
    const low = eastSpot(500);

    /* real strong wind at 1,250 m MSL is still within [1,000 m, 1,750 m] and triggers no / aloft */
    setup = { ...repro, aloftMps: 15, aloftFromDeg: 90 };
    const strong = await loadBoth();
    for (const hour of [strong.byWeek, strong.byMap]) {
      expect(
        checkOf(call(facts(hour, mountain), mountain, DEFAULT_LIMITS, { airspace: null }), ['aloft'])
      ).toMatchObject({ verdict: 'no', reason: 'aloft', value: expect.closeTo(15, 4) });
    }

    /* known forecast warnings (risks.wind = 2 or 1) still warn even when 1,750 m aloft is unmeasured */
    for (const [verdict, starValue, starState, reason] of [
      ['no', 0, STATUS_NO_LIFT, ALOFT_HAZARD],
      ['care', 0.5, 0, ALOFT_CAUTION]
    ] as const) {
      setup = {
        ...repro,
        values: { ...repro.values, 'star-rating': starValue, 'star-rating-reason': reason },
        states: { 'star-rating': starState }
      };
      const warned = await loadBoth();
      for (const hour of [warned.byWeek, warned.byMap]) {
        expect(
          checkOf(call(facts(hour, mountain), mountain, DEFAULT_LIMITS, { airspace: null }), ['aloft'])
        ).toMatchObject({ verdict, reason: 'aloft' });
      }
    }

    /* lee: 7 m/s from W (behind E-facing launch) is no/lee at model ground, unchecked on mountain launch */
    setup = { ...repro, aloftMps: 7, aloftFromDeg: 270 };
    const lee = await loadBoth();
    for (const hour of [lee.byWeek, lee.byMap]) {
      expect(checkOf(call(facts(hour, low), low, DEFAULT_LIMITS, { airspace: null }), ['lee'])).toMatchObject({
        verdict: 'no',
        reason: 'lee'
      });
      expect(checkOf(call(facts(hour, mountain), mountain, DEFAULT_LIMITS, { airspace: null }), ['lee'])).toMatchObject(
        { verdict: 'unknown', reason: 'aloft-unchecked' }
      );
    }

    /* gusts: strong surface gust and gust warning still trigger no even when mountain aloft is unchecked */
    setup = { ...repro, values: { ...repro.values, 'wind-gust-10m': 15 } };
    const gusty = await loadBoth();
    for (const hour of [gusty.byWeek, gusty.byMap]) {
      expect(call(facts(hour, mountain), mountain, DEFAULT_LIMITS, { airspace: null })).toMatchObject({
        verdict: 'no',
        reason: 'gust-far',
        soft: false
      });
    }
    setup = {
      ...repro,
      values: { ...repro.values, 'star-rating': 0, 'star-rating-reason': GUST_HAZARD },
      states: { 'star-rating': STATUS_NO_LIFT }
    };
    const gustWarned = await loadBoth();
    for (const hour of [gustWarned.byWeek, gustWarned.byMap]) {
      expect(call(facts(hour, mountain), mountain, DEFAULT_LIMITS, { airspace: null })).toMatchObject({
        verdict: 'no',
        reason: 'gust-near',
        soft: false
      });
    }
  });
});

it('has no height of a closed layer, so a list has the whole forecast of its days, but a map with many launches does not', async () => {
  const asked = async (cover: number): Promise<readonly [list: boolean, map: boolean]> => {
    setup = { values: { 'cloud-cover-low': cover } };
    wholeDay.mockClear();
    const files = start();
    await until(() =>
      expect(valueOf(files.hoursAt({ places: LAUNCHES, ms: NOON, choice: BEST, repeat() {} })[0]!)).toBeTruthy()
    );
    const byMap = wholeDay.mock.calls.length > 0;
    files.week(LAUNCH, LAUNCHES, BEST, NOON);
    return [wholeDay.mock.calls.length > 0, byMap];
  };
  expect([await asked(40), await asked(60)]).toEqual([
    [false, false],
    [true, false]
  ]);
});

it('skips launch tiles for runs without cloud-cover-low and keeps missing cover unknown', async () => {
  const page: DayOf = (_run, _place, ids) =>
    ready(new Map(ids.map(id => [id, frameOf(id, { 'cloud-cover-low': undefined, 'cloud-cover-total': valid(40) })])));
  const files = start(new RequestCache(), [HRDPS, COARSE], page);
  expect(files.hoursAt({ places: LAUNCHES, ms: NOON, choice: BEST, repeat() {} })).toEqual(LAUNCHES.map(() => null));
  const [spot, fail] = [eastSpot(GROUND), () => blank('failed')];
  const judge = (hour: Hour) => call(facts(hour, spot), spot, DEFAULT_LIMITS, { airspace: null });
  const hour = await until(() => valueOf(files.week(LAUNCH, LAUNCHES, BEST, NOON))?.at(NOON) ?? expect.fail());
  expect(launchTile.mock.calls.some(([build]) => build === HRDPS.build)).toBe(false);
  expect([hour.cover.all, hour.cover.low, judge(hour).verdict]).toEqual([0.4, null, 'ok']);
  const empty = start(new RequestCache(), [HRDPS], fail);
  expect(empty.week(LAUNCH, LAUNCHES, BEST, NOON)).toEqual(blank('failed'));
  setup = { values: { 'cloud-cover-low': Number.NaN } };
  const fine = start(new RequestCache(), [FINE], fail);
  const missing = await until(() => valueOf(fine.week(LAUNCH, LAUNCHES, BEST, NOON))?.at(NOON) ?? expect.fail());
  expect(judge(missing)).toMatchObject({ verdict: 'unknown', reason: 'missing' });
});
describe('the map', () => {
  const asked = (places: readonly LatLon[]) => ({ places, ms: NOON, choice: BEST, repeat() {} });
  it('uses the last coincident launch, including its ground and wind, from one tile', async () => {
    launchTile.mockResolvedValueOnce(await decodeLaunchTile(launchBytes(FINE.build, LAUNCH)));
    const files = start();
    await until(() => {
      const hour = files.hoursAt(asked([LAUNCH]))[0];
      expect(hour && valueOf(hour)).toMatchObject({ ground: 2300, gust: 7 });
    });
    expect(launchTile).toHaveBeenCalledTimes(1);
  });
  it('has the hour of its launches from the file of their run, and none for a launch that is not in it', async () => {
    const files = start();
    const places = [...LAUNCHES, FAR];
    await until(() => {
      const gusts = files.hoursAt(asked(places)).map(hour => hour && valueOf(hour)?.gust);
      expect(gusts).toEqual([6, 6, 6, 6, null]);
    });
    expect(launchTile.mock.calls.map(([build]) => build)).toEqual([FINE.build, FINE.build]);
  });
  it('loads no whole forecast for a run without a file, and has no hour from a file that failed', async () => {
    late = [COARSE];
    const files = start();
    await until(() => expect(valueOf(files.hoursAt(asked(LAUNCHES))[0]!)?.gust).toBe(6));
    expect(wholeDay).not.toHaveBeenCalled();
    launchTile.mockRejectedValue(new Error('down'));
    const failing = start();
    await until(() => expect(failing.hoursAt(asked(LAUNCHES))).toEqual(LAUNCHES.map(() => null)));
    launchTile.mockReset();
  });
  it('does not read the files of a very wide view', () => {
    const places = Array.from({ length: 7 }, (_, i) => ({ lat: 47, lon: 2 * i }));
    expect(start().hoursAt(asked(places))).toEqual(places.map(() => null));
    expect(launchTile).not.toHaveBeenCalled();
  });
});

it('rechecks only the pending build when two runs cover the same launches', async () => {
  let now = 0;
  const requests = new RequestCache(
    () => true,
    () => now
  );
  const files = start(requests);
  const day = () => valueOf(files.week(LAUNCH, LAUNCHES, BEST, NOON));
  launchTile.mockResolvedValueOnce(undefined).mockResolvedValueOnce(null);
  try {
    await until(() => {
      day();
      expect(new Set(wholeDay.mock.calls.map(([run]) => run))).toEqual(new Set([FINE, COARSE]));
    });
    now = 60_000;
    await until(() => expect(day()?.at(NOON)?.gust).toBe(6));
    expect(launchTile.mock.calls.map(([build]) => build)).toEqual([FINE.build, COARSE.build, FINE.build]);
  } finally {
    requests.dispose();
  }
});
