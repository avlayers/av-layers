/** Overdevelopment in the launch files: the flag survives in marks and lists, and only the whole forecast tells the height of the cloud. */
import { deflateRawSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PointFrame } from '@av/client';
import { STATUS_UNAVAILABLE, SUPPORT_CLOUD_CAPPED, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import { decodeLaunchTile, encodeLaunchTile } from '@av/contracts/launch-file';
import { call, callText, DEFAULT_LIMITS, facts, type LatLon, type Spot } from '@av/pilot';
import type { Fit, Hour } from '@av/air';
import { deriveNativeColumnDiagnostics, deriveSoaringViews, starReasonCode } from '@av/soaring';
import { slope } from '../../../pilot/test/noon.ts';
import { LAUNCHES, tileOf, type TileSetup } from '../../test/launch-tile.ts';
import { buildOf, CYCLE, firstHours, frameOf, HOUR, NOW, valid } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { blank, hasFailed, LOADING, ready, valueOf } from '../reading.ts';
import type { DayOf } from './days.ts';
import { createLaunchFiles } from './launchfiles.ts';
import { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { runFrom, type LiveRun } from './runs/run.ts';

const runOf = (model: string, hours: number): LiveRun =>
  runFrom(buildOf({ model, id: model, cycle: CYCLE, hours: firstHours(hours) }), () => NOW);
/** The coarse one has no cloud. */
const [FINE, COARSE] = [runOf('icon-eu', 36), runOf('gfs', 150)];
const NOON = CYCLE + 11 * HOUR;
const [LAUNCH] = LAUNCHES as [LatLon];
const BEST = { model: null };

/** Humid air that mixes to a lower cloud base than the air at the surface has. */
const HEIGHTS = [50, 100, 150, 200, 400, 600, 800, 1000, 1500, 2000, 3000];
const temperatureAt = (up: number): number => 12 - Math.min(up, 200) / 100 - (Math.max(0, up - 200) * 0.4) / 100;
const COLUMN = {
  terrainM: 1000,
  surfacePressureHpa: 900,
  surfaceTemperatureC: 12,
  surfaceDewPointC: 9,
  sensibleHeatFluxWm2: 100,
  latentHeatFluxWm2: 150,
  wind10mU: -2,
  wind10mV: 0,
  levels: HEIGHTS.map(up => ({
    heightM: 1000 + up,
    pressureHpa: 900 * Math.exp(-up / 8300),
    temperatureC: temperatureAt(up),
    dewPointC: temperatureAt(up) - (up <= 200 ? 0 : 4),
    uMps: -3,
    vMps: 0
  }))
};
const found = deriveNativeColumnDiagnostics(COLUMN);
const views = deriveSoaringViews({ ...found, terrainM: COLUMN.terrainM });
const VALUES = {
  'star-rating': 3,
  'star-rating-reason': starReasonCode({ status: 'valid', stars: 3, factor: 'climb', flags: 0, checks: 0 })!,
  'wind-10m-u': -2,
  'wind-gust-10m': 3,
  'cloud-cover-low': 10,
  'thermal-velocity': found.thermalVelocityMps!,
  'thermal-top-msl': found.thermalTopM!,
  'surface-lcl-msl': found.surfaceLclM!,
  'usable-lift-msl': views.usableLiftTopV2M!,
  'usable-lift-agl': views.usableLiftTopV2M! - COLUMN.terrainM
};
const flagged = (support: number, change: TileSetup['values'] = {}): TileSetup => ({
  aloftMps: 3,
  aloftFromDeg: 90,
  values: { ...VALUES, ...change },
  states: { 'thermal-velocity': support, 'thermal-top-msl': support }
});
/** The whole forecast of the same air, as the profile API has it. `base` moves the cloud. */
const detailOf = (id: string, base = found.mixedLayerLclM!): PointFrame =>
  frameOf(
    id,
    Object.fromEntries(Object.entries({ ...VALUES, 'wind-10m-v': 0 }).map(([layer, value]) => [layer, valid(value)])),
    {
      profile: {
        ...{ status: 'valid', modelTerrainM: COLUMN.terrainM, surfacePressureHpa: COLUMN.surfacePressureHpa },
        levels: COLUMN.levels.map(({ uMps, vMps, ...level }) => ({
          ...{ ...level, uWindMps: uMps, vWindMps: vMps, omegaPaS: 0 },
          ...(base === found.mixedLayerLclM ? {} : { dewPointC: level.temperatureC - 9 })
        }))
      },
      derived: {
        ...{ overdeveloped: true, cloudCapped: false, cuPotentialM: views.cuPotentialM },
        ...{ mixedLayerLclM: base, effectiveCloudLimitM: Math.max(base, found.effectiveCloudLimitM!) }
      }
    }
  );

/** An east-facing launch above the cloud base of the mixed air and below the one of the surface. */
const SPOT: Spot = slope({ ...LAUNCH, alt: 1150, faces: 90, sectors: [0, 1, 2, 1, 0, 0, 0, 0] as Fit[] });
const judge = (hour: Hour) => call(facts(hour, SPOT), SPOT, DEFAULT_LIMITS, { airspace: null });

let setup: TileSetup = {};
const launchTile = vi.fn(async (build: LiveRun['build']) => {
  const run = build === FINE.build ? FINE : COARSE;
  const tile = tileOf(run, LAUNCHES, run === FINE ? setup : flagged(0));
  return decodeLaunchTile(deflateRawSync(encodeLaunchTile(tile)));
});
const wholeDay = vi.fn<DayOf>(() => LOADING);
beforeEach(() => {
  launchTile.mockClear();
  wholeDay.mockReset().mockReturnValue(LOADING);
});
function start() {
  const runs = { chain: () => ready([FINE, COARSE]), leaveOut: vi.fn() } as unknown as Runs;
  const weeks = { week: () => LOADING };
  const clockOf = () => clockAt('Europe/Vienna', NOW);
  return createLaunchFiles({ api: { launchTile }, requests: new RequestCache(), runs, clockOf, weeks, wholeDay });
}
async function onMap(): Promise<Hour> {
  const files = start();
  return until(() => {
    const hour = valueOf(files.hoursAt({ places: LAUNCHES, ms: NOON, choice: BEST, repeat() {} })[0]!);
    expect(hour).toBeTruthy();
    return hour!;
  });
}
const listed = (files = start()) => ({ files, read: () => files.week(LAUNCH, LAUNCHES, BEST, NOON) });
async function inList(): Promise<Hour> {
  const { read } = listed();
  return until(() => {
    const hour = valueOf(read())?.at(NOON);
    expect(hour).toBeTruthy();
    return hour!;
  });
}

it('has a launch between the two cloud bases', () => {
  expect(found.overdeveloped).toBe(true);
  expect(found.mixedLayerLclM!).toBeLessThan(SPOT.alt);
  expect(found.surfaceLclM!).toBeGreaterThan(SPOT.alt + 150);
});

describe('spreading cumulus', () => {
  beforeEach(() => {
    setup = flagged(SUPPORT_OVERDEVELOPED);
  });
  it('leaves the cloud check of a mark open, and loads nothing for it', async () => {
    const hour = await onMap();
    expect(hour.lift.clouds).toBe('spread');
    expect(judge(hour)).toMatchObject({ verdict: 'ok', soft: true, reason: 'cloud-unchecked' });
    expect(wholeDay).not.toHaveBeenCalled();
  });
  it('gives a list the whole forecast of its days, with the verdict of the page', async () => {
    wholeDay.mockImplementation((_run, _place, ids) => ready(new Map(ids.map(id => [id, detailOf(id)]))));
    const hour = await inList();
    expect(judge(hour)).toMatchObject({ verdict: 'no', reason: 'in-cloud', soft: false });
    expect(new Set(wholeDay.mock.calls.map(([run]) => run))).toEqual(new Set([FINE]));
  });
  it('is clear in a list where the whole forecast has the cloud well above', async () => {
    wholeDay.mockImplementation((_run, _place, ids) => ready(new Map(ids.map(id => [id, detailOf(id, 2600)]))));
    expect(judge(await inList())).toMatchObject({ verdict: 'ok', soft: false });
  });
  it('stays open in a list without the whole forecast, and is not replaced by a coarser one', async () => {
    wholeDay.mockReturnValue(blank('failed'));
    const { read } = listed();
    const hour = await until(() => {
      const known = valueOf(read())?.at(NOON);
      expect(known).toBeTruthy();
      return known!;
    });
    expect(judge(hour)).toMatchObject({ verdict: 'ok', soft: true, reason: 'cloud-unchecked' });
    expect(valueOf(read())!.run(NOON)).toBe(FINE);
    /* another try can load it */
    expect(hasFailed(read())).toBe(true);
  });
  it('does not hide another reason not to fly', async () => {
    setup = flagged(SUPPORT_OVERDEVELOPED, { 'precip-rate': 5 });
    expect(judge(await onMap())).toMatchObject({ verdict: 'no', reason: 'rain', soft: false });
    setup = flagged(SUPPORT_OVERDEVELOPED, { 'wind-gust-10m': 15 });
    expect(judge(await onMap())).toMatchObject({ verdict: 'no', reason: 'gust-far', soft: false });
  });
});

it('keeps the warning of low cloud in a list without the whole forecast', async () => {
  setup = flagged(0, { 'cloud-cover-low': 80 });
  wholeDay.mockReturnValue(blank('offline'));
  expect(judge(await inList())).toMatchObject({ verdict: 'care', reason: 'low-cloud', soft: true });
});
describe('without the flag', () => {
  it.each([
    ['zero', 0],
    ['another cloud flag', SUPPORT_CLOUD_CAPPED]
  ])('%s: a mark and a list are clear but qualified, without a whole forecast', async (_, support) => {
    setup = flagged(support);
    for (const hour of [await onMap(), await inList()])
      expect(judge(hour)).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });
    expect(wholeDay).not.toHaveBeenCalled();
  });
  it('a cap is cumulus at the condensation level, also for thermals that end just below it', async () => {
    setup = flagged(SUPPORT_CLOUD_CAPPED, {
      'surface-lcl-msl': 1130,
      'thermal-top-msl': 1090,
      'usable-lift-msl': 1080
    });
    expect(judge(await onMap())).toMatchObject({ verdict: 'no', reason: 'in-cloud' });
    setup = { ...setup, states: {} };
    expect(judge(await onMap())).toMatchObject({ verdict: 'ok' });
  });
  it('thermals that end below the cumulus of a cap do not explain other low cloud', async () => {
    const values = { 'cloud-cover-low': 31, 'surface-lcl-msl': 1819, 'thermal-top-msl': 1733, 'usable-lift-msl': 1700 };
    setup = flagged(SUPPORT_CLOUD_CAPPED, values);
    const hour = await onMap();
    expect(hour.lift).toMatchObject({ clouds: 'cumulus', base: 1819 });
    expect(judge(hour)).toMatchObject({ verdict: 'ok', soft: true, reason: 'cloud-unchecked' });
    /* they do where the thermals or the usable lift reach it, also without a flag */
    for (const layer of ['thermal-top-msl', 'usable-lift-msl'] as const) {
      setup = flagged(0, { ...values, [layer]: 1810 });
      expect(judge(await onMap()), layer).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });
    }
  });
  it('a value that is not valid has no flag, and an unknown updraft leaves the cloud open as before', async () => {
    setup = flagged(STATUS_UNAVAILABLE | SUPPORT_OVERDEVELOPED);
    const hour = await onMap();
    expect(hour.lift.clouds).toBeNull();
    expect(callText(judge(hour))).toBe(callText(judge(await inList())));
    expect(wholeDay).not.toHaveBeenCalled();
  });
});
