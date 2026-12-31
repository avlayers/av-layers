/** Reduced launch-file qualification (#1912): vertical interpolation reversal and unplaced low cloud in both readers. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchTile } from '@av/contracts/launch-file';
import { call, callText, checkOf, DEFAULT_LIMITS, facts, type LatLon, type Spot } from '@av/pilot';
import { RULES, windAt, type Fit, type Hour } from '@av/air';
import { slope } from '../../../pilot/test/noon.ts';
import { LAUNCHES, tileOf, type TileSetup } from '../../test/launch-tile.ts';
import { buildOf, CYCLE, firstHours, HOUR, NOW } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { blank, LOADING, ready, valueOf } from '../reading.ts';
import type { DayOf } from './days.ts';
import { createLaunchFiles } from './launchfiles.ts';
import { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { runFrom, type LiveRun } from './runs/run.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);
const FINE: LiveRun = runFrom(
  buildOf({ model: 'icon-eu', id: 'icon-eu', cycle: CYCLE, hours: firstHours(36) }),
  () => NOW
);
const NOON = CYCLE + 11 * HOUR;
const [LAUNCH] = LAUNCHES as [LatLon];
const BEST = { model: null };

/** East-facing launch at 1,080 m over 1,000 m model ground. */
const SPOT: Spot = slope({ ...LAUNCH, alt: 1080, faces: 90, sectors: [0, 1, 2, 1, 0, 0, 0, 0] as Fit[] });

let setup: TileSetup = {};
const launchTile = vi.fn(async (): Promise<LaunchTile | null | undefined> => tileOf(FINE, LAUNCHES, setup));
const wholeDay = vi.fn<DayOf>(() => LOADING);

beforeEach(() => {
  setup = {};
  launchTile.mockClear();
  wholeDay.mockReset().mockReturnValue(LOADING);
});

function start() {
  const runs = { chain: () => ready([FINE]), leaveOut: vi.fn() } as unknown as Runs;
  return createLaunchFiles({
    api: { launchTile },
    requests: new RequestCache(),
    runs,
    clockOf: () => VIENNA,
    weeks: { week: () => LOADING },
    wholeDay
  });
}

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

describe('reduced launch-file qualification (#1912)', () => {
  const CONTROL: TileSetup = {
    ground: 1000,
    aloftMps: 3,
    aloftFromDeg: 90,
    values: {
      'wind-10m-u': -2,
      'wind-10m-v': 0,
      'wind-gust-10m': 6,
      'cloud-cover-low': 0,
      'usable-lift-msl': 2600,
      'usable-lift-agl': 1600
    }
  };

  it('qualifies vertical interpolation reversal in both readers while keeping full-profile controls solid', async () => {
    setup = CONTROL;
    const { byWeek, byMap } = await loadBoth();
    for (const hour of [byWeek, byMap]) {
      expect(windAt(hour, SPOT.alt + RULES.overLaunch)!.u).toBeCloseTo(-2.14, 1);
      const reduced = call(facts(hour, SPOT), SPOT, DEFAULT_LIMITS, { airspace: null });
      expect(checkOf(reduced, ['aloft'])).toMatchObject({ verdict: 'ok', reason: null });
      expect(reduced).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });
      expect(callText(reduced)).toBe('In limits, Approximate forecast');

      /* Full profile with W 4 m/s at 1,100 m reverses to no/behind. */
      const reversed: Hour = {
        ...hour,
        levels: [
          { z: 1100, temp: 20, dew: 5, u: 4, v: 0, up: 0 },
          { z: 1300, temp: 18, dew: 4, u: -3, v: 0, up: 0 },
          { z: 1750, temp: 15, dew: 2, u: -3, v: 0, up: 0 },
          { z: 2000, temp: 13, dew: 1, u: -3, v: 0, up: 0 }
        ]
      };
      expect(windAt(reversed, SPOT.alt + RULES.overLaunch)!.u).toBeCloseTo(3.65, 2);
      expect(call(facts(reversed, SPOT), SPOT, DEFAULT_LIMITS, { airspace: null })).toMatchObject({
        verdict: 'no',
        soft: false,
        reason: 'behind'
      });

      /* Full profile with E 2.5 m/s at 1,100 m stays solid ok. */
      const clearFull: Hour = {
        ...reversed,
        levels: reversed.levels.map(level => (level.z === 1100 ? { ...level, u: -2.5 } : level))
      };
      expect(call(facts(clearFull, SPOT), SPOT, DEFAULT_LIMITS, { airspace: null })).toMatchObject({
        verdict: 'ok',
        soft: false,
        reason: null
      });
    }
    expect(wholeDay).not.toHaveBeenCalled();
  });

  it('qualifies unplaced low cloud on reduced launch files in both readers and preserves vetoes', async () => {
    setup = { ...CONTROL, values: { ...CONTROL.values, 'cloud-cover-low': 80 } };
    wholeDay.mockReturnValue(blank('offline'));
    const cloudy = await loadBoth();
    for (const hour of [cloudy.byWeek, cloudy.byMap]) {
      const judged = call(facts(hour, SPOT), SPOT, DEFAULT_LIMITS, { airspace: null });
      expect(judged).toMatchObject({ verdict: 'care', soft: true, reason: 'low-cloud' });
      expect(callText(judged)).toBe('Marginal, Low cloud, incomplete');
    }

    setup = { ...CONTROL, values: { ...CONTROL.values, 'cloud-cover-low': 80, 'precip-rate': 3 } };
    const rainy = await loadBoth();
    for (const hour of [rainy.byWeek, rainy.byMap]) {
      expect(call(facts(hour, SPOT), SPOT, DEFAULT_LIMITS, { airspace: null })).toMatchObject({
        verdict: 'no',
        soft: false,
        reason: 'rain'
      });
    }
  });
});
