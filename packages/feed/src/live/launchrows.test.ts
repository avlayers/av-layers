/** Row and week cache bounds for launch files (#2034). */
import { describe, expect, it, vi } from 'vitest';
import * as client from '@av/client';
import type { LatLon } from '@av/pilot';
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
const runOf = (model: string, hours: number): LiveRun =>
  runFrom(buildOf({ model, id: model, cycle: CYCLE, hours: firstHours(hours) }), () => NOW);
const FINE = runOf('icon-eu', 36);
const COARSE = runOf('gfs', 150);
const NOON = CYCLE + 11 * HOUR;
const [LAUNCH] = LAUNCHES as [LatLon];
const BEST = { model: null };

const manyLaunches = (count: number): readonly LatLon[] =>
  Array.from({ length: count }, (_, i) => ({
    lat: LAUNCH.lat + Math.floor(i / 20) * 0.001,
    lon: LAUNCH.lon + (i % 20) * 0.001
  }));

function start(
  run: LiveRun,
  places: readonly LatLon[],
  options: { readonly setup?: TileSetup; readonly wholeDay?: DayOf } = {}
) {
  const tile = tileOf(run, places, options.setup);
  const requests = new RequestCache();
  const runs = { chain: () => ready([run]), leaveOut: vi.fn() } as unknown as Runs;
  const files = createLaunchFiles({
    api: { launchTile: vi.fn(async () => tile) },
    requests,
    runs,
    clockOf: () => VIENNA,
    weeks: { week: () => LOADING },
    wholeDay: options.wholeDay ?? (() => LOADING)
  });
  return { files, requests };
}

describe('row and week caches (#2034)', () => {
  it('reuses the same week reading across draws for a list, including per fallback blank reason', async () => {
    let fallback = blank('failed');
    const plain = start(FINE, LAUNCHES, { wholeDay: () => ({ ...fallback }) });
    const cloudy = start(FINE, LAUNCHES, {
      setup: { values: { 'cloud-cover-low': 80 } },
      wholeDay: () => ({ ...fallback })
    });
    try {
      const first = await until(() => {
        const reading = plain.files.week(LAUNCH, LAUNCHES, BEST, NOON);
        expect(valueOf(reading)?.at(NOON)).toBeTruthy();
        return reading;
      });
      plain.requests.beginDraw();
      expect(plain.files.week(LAUNCH, LAUNCHES, BEST, NOON)).toBe(first);

      const failed = await until(() => {
        const reading = cloudy.files.week(LAUNCH, LAUNCHES, BEST, NOON);
        expect(valueOf(reading)?.at(NOON)).toBeTruthy();
        return reading;
      });
      cloudy.requests.beginDraw();
      expect(cloudy.files.week(LAUNCH, LAUNCHES, BEST, NOON)).toBe(failed);

      fallback = blank('offline');
      cloudy.requests.beginDraw();
      const offline = cloudy.files.week(LAUNCH, LAUNCHES, BEST, NOON);
      expect(offline).not.toBe(failed);
      expect(offline).toMatchObject({ state: 'ready', rest: blank('offline') });
    } finally {
      plain.requests.dispose();
      cloudy.requests.dispose();
    }
  });

  it('drops earlier decoded rows when a list reads 14 new rows 20 times from one tile', async () => {
    const places = manyLaunches(280);
    const { files, requests } = start(FINE, places);
    const decoded = vi.spyOn(client, 'launchTileRow');
    try {
      await until(() => {
        expect(valueOf(files.week(places[0]!, places.slice(0, 14), BEST, NOON))?.at(NOON)).toBeTruthy();
      });
      for (let rest = 0; rest < 20; rest++) {
        requests.beginDraw();
        const batch = places.slice(rest * 14, (rest + 1) * 14);
        for (const place of batch) {
          expect(valueOf(files.week(place, batch, BEST, NOON))?.at(NOON)).toBeTruthy();
        }
      }
      /* The newest row stays cached; rows beyond the 48-row cap are evicted and must decode again. */
      decoded.mockClear();
      requests.beginDraw();
      expect(valueOf(files.week(places[279]!, places.slice(266, 280), BEST, NOON))?.at(NOON)).toBeTruthy();
      expect(decoded).not.toHaveBeenCalled();

      let held = 0;
      for (let k = 0; k < 280; k++) {
        decoded.mockClear();
        requests.beginDraw();
        const place = places[279 - k]!;
        expect(valueOf(files.week(place, places.slice(0, 14), BEST, NOON))?.at(NOON)).toBeTruthy();
        if (decoded.mock.calls.length === 0) held++;
        else break;
      }
      expect(held).toBeGreaterThan(0);
      expect(held).toBeLessThanOrEqual(48);
    } finally {
      decoded.mockRestore();
      requests.dispose();
    }
  });

  it('keeps the same Hour objects across draws for 100 launches in one tile via hoursAt', async () => {
    const places = manyLaunches(100);
    const { files, requests } = start(FINE, places);
    try {
      const first = await until(() => {
        const hours = files.hoursAt({ places, ms: NOON, choice: BEST, repeat() {} }).map(r => r && valueOf(r));
        expect(hours.every(Boolean)).toBe(true);
        return hours;
      });
      requests.beginDraw();
      const second = files.hoursAt({ places, ms: NOON, choice: BEST, repeat() {} }).map(r => r && valueOf(r));
      for (let i = 0; i < places.length; i++) expect(second[i]).toBe(first[i]);
    } finally {
      requests.dispose();
    }
  });

  it('bounds mark-row frames when scrubbing many hours with the list closed', async () => {
    const { files, requests } = start(COARSE, [LAUNCH]);
    const readIds: string[] = [];
    const original = client.launchTileRow;
    const decode = vi.spyOn(client, 'launchTileRow').mockImplementation((...args) => {
      const readFrame = original(...args);
      return index => {
        const hour = readFrame(index);
        readIds.push(hour.frame.id);
        return hour;
      };
    });
    const at = (offset: number) =>
      valueOf(files.hoursAt({ places: [LAUNCH], ms: CYCLE + offset * HOUR, choice: BEST, repeat() {} })[0]!);
    try {
      await until(() => expect(at(1)).toBeTruthy());
      for (let h = 2; h <= 30; h++) {
        requests.beginDraw();
        expect(at(h)).toBeTruthy();
      }
      /* Recent hour stays cached; hour 1 was evicted and decodes again. */
      readIds.length = 0;
      requests.beginDraw();
      const recent = at(30);
      expect(readIds).toEqual([]);
      requests.beginDraw();
      expect(at(30)).toBe(recent);

      requests.beginDraw();
      expect(at(1)).toBeTruthy();
      expect(readIds.length).toBeGreaterThan(0);
    } finally {
      decode.mockRestore();
      requests.dispose();
    }
  });
});
