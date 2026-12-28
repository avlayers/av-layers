import { beforeEach, describe, expect, it, vi } from 'vitest';
import { launchBytes } from '~tests/launch-tile-fixture';
import { decodeLaunchTile, LAUNCH_LAYERS, LAUNCH_READ, type LaunchTile } from '@av/contracts/launch-file';
import type { LatLon } from '@av/pilot';
import { strongestWind, windAt } from '@av/sky';
import { buildOf, CYCLE, firstHours, HOUR, NOW, PLACE } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { LOADING, ready, valueOf } from '../reading.ts';
import type { DayOf } from './days.ts';
import { createLaunchFiles } from './launchfiles.ts';
import { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { runFrom, type LiveRun } from './runs/run.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);
const runOf = (model: string, hours: number): LiveRun =>
  runFrom(buildOf({ model, id: model, cycle: CYCLE, hours: firstHours(hours) }), () => NOW);
/** A fine run for a day, and a coarse one for the week. */
const [FINE, COARSE] = [runOf('icon-eu', 36), runOf('gfs', 150)];
const NOON = CYCLE + 11 * HOUR;
/** Ground of the model, and the launches of a tile. */
const GROUND = 1000;
const LAUNCHES: readonly LatLon[] = [0, 0.01, 0.02, 0.03].map(east => ({ ...PLACE, lon: PLACE.lon + east }));
const [LAUNCH] = LAUNCHES as [LatLon];
const FAR = { lat: 47.1, lon: 14 };

/** The values of a layer; the others have 0. */
const VALUES: Partial<Record<(typeof LAUNCH_LAYERS)[number], number>> = {
  'wind-10m-u': -2,
  'wind-gust-10m': 6,
  'usable-lift-msl': 2600,
  'usable-lift-agl': 1600,
  'thermal-velocity': 1.8,
  'thermal-top-msl': 2900,
  'surface-lcl-msl': 2700
};
/** A west wind of 5 m/s 750 m above the ground. */
function tileOf({ build: { manifest } }: LiveRun): LaunchTile {
  const frames = manifest.frames.map(({ id }) => id);
  /* those that the model has */
  const layers = LAUNCH_LAYERS.filter(layer => manifest.surfaces[0]!.layers.includes(layer));
  const hours = LAUNCHES.length * frames.length;
  const degrees = (of: (launch: LatLon) => number): Int32Array =>
    Int32Array.from(LAUNCHES, one => Math.round(of(one) * 1e5));
  const each = (value: number): Float32Array => new Float32Array(hours).fill(value);
  return {
    ...{ model: manifest.model, buildId: manifest.buildId, sites: 'test', frames, layers },
    ...{ pge: LAUNCHES.length, osm: 0, latE5: degrees(({ lat }) => lat), lonE5: degrees(({ lon }) => lon) },
    ...{ groundM: new Float32Array(LAUNCHES.length).fill(GROUND), aloftMps: each(5), aloftFromDeg: each(270) },
    values: layers.map(layer => each(layer === 'cloud-cover-low' ? lowCloud : (VALUES[layer] ?? 0))),
    states: layers.map(() => new Uint8Array(hours)),
    marks: layers.map(() => new Uint8Array(hours).fill(LAUNCH_READ))
  };
}
/** Runs without a file, and the cover of low cloud in all others, %. */
let late: readonly LiveRun[] = [];
let lowCloud = 0;
const launchTile = vi.fn(async (build: LiveRun['build']) => {
  const run = [FINE, COARSE].find(one => one.build === build)!;
  return late.includes(run) ? null : tileOf(run);
});
const whole = vi.fn(() => LOADING);
/** Days of runs without a file. */
const wholeDay = vi.fn<DayOf>(() => LOADING);
beforeEach(() => {
  late = [];
  lowCloud = 0;
  for (const calls of [launchTile, whole, wholeDay]) calls.mockClear();
});
function start() {
  const runs = { chain: () => ready([FINE, COARSE]), leaveOut: vi.fn() } as unknown as Runs;
  const requests = new RequestCache();
  const weeks = { week: whole };
  return createLaunchFiles({ api: { launchTile }, requests, runs, clockOf: () => VIENNA, weeks, wholeDay });
}
const BEST = { model: null };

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
  it('has the values of the file, with the wind at launch between the two winds that it has', async () => {
    const files = start();
    const hour = await until(() => {
      const known = valueOf(weekOf(files))?.at(NOON);
      expect(known).toBeTruthy();
      return known!;
    });
    expect(hour).toMatchObject({ ground: GROUND, gust: 6, rain: 0, storm: 0, temp: null });
    expect(hour.lift).toMatchObject({ top: 2600, base: 2700, clouds: 'cumulus' });
    /* 2 m/s from the east at the ground, 5 m/s from the west at the height of the wind aloft and above it */
    const winds = [10, 380, 750, 1600].map(up => windAt(hour, GROUND + up)!.u);
    expect(winds).toEqual([-2, 1.5, 5, 5].map(speed => expect.closeTo(speed, 0)));
    expect(strongestWind(hour, GROUND, GROUND + 750)).toBe(5);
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

it('has no height of a closed layer, so a list has the whole forecast of its days, but a map with many launches does not', async () => {
  const asked = async (cover: number): Promise<readonly [list: boolean, map: boolean]> => {
    lowCloud = cover;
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
