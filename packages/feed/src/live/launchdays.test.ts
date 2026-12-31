import { expect, it, vi } from 'vitest';
import * as client from '@av/client';
import { LAUNCH_READ, type LaunchTile } from '@av/contracts/launch-file';
import { buildOf, CYCLE, firstHours, HOUR, NOW, PLACE } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { LOADING, ready, valueOf } from '../reading.ts';
import { createLaunchFiles } from './launchfiles.ts';
import { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { runFrom } from './runs/run.ts';

it('decodes the requested frames once through midnight and shares them with the week', async () => {
  const hours = firstHours(104);
  const build = buildOf({ model: 'icon-eu', id: 'file', cycle: CYCLE, hours });
  const run = runFrom(build, () => NOW);
  const runs = { chain: () => ready([run]) } as unknown as Runs;
  const layers = ['wind-10m-u', 'wind-gust-10m', 'precip-rate', 'cloud-cover-low'] as const;
  const tile: LaunchTile = {
    ...{ model: 'icon-eu', buildId: 'file', sites: 'sites', pge: 1, osm: 0, layers },
    frames: build.manifest.frames.map(({ id }) => id),
    latE5: Int32Array.of(PLACE.lat * 1e5),
    lonE5: Int32Array.of(PLACE.lon * 1e5),
    groundM: Float32Array.of(1000),
    aloftMps: new Float32Array(hours.length),
    aloftFromDeg: new Float32Array(hours.length),
    values: layers.map(layer =>
      layer === 'cloud-cover-low' ? new Float32Array(hours.length) : Float32Array.from(hours)
    ),
    states: layers.map(() => new Uint8Array(hours.length)),
    marks: layers.map(() => new Uint8Array(hours.length).fill(LAUNCH_READ))
  };
  const launchTile = vi.fn(async () => tile);
  const requests = new RequestCache();
  let clock = clockAt('Europe/Vienna', NOW);
  const files = createLaunchFiles({
    api: { launchTile },
    requests,
    runs,
    clockOf: () => clock,
    weeks: { week: () => LOADING },
    wholeDay: () => LOADING
  });
  const choice = { model: null };
  const at = (offset: number) =>
    valueOf(files.hoursAt({ places: [PLACE], ms: CYCLE + offset * HOUR, choice, repeat() {} })[0]!);
  const ids: string[] = [];
  const original = client.launchTileRow;
  const decode = vi.spyOn(client, 'launchTileRow').mockImplementation((...args) => {
    const read = original(...args);
    return index => {
      const hour = read(index);
      ids.push(hour.frame.id);
      return hour;
    };
  });
  try {
    const first = await until(() => {
      const hour = at(21.25); // 23:15 in Vienna
      expect(hour).toMatchObject({ u: 21, gust: 22, rain: 22 });
      return hour!;
    });
    expect(ids).toEqual(['f21', 'f22']);
    const next = at(22);
    expect(next?.gust).toBe(22);
    expect(ids).toHaveLength(2);
    for (const hour of [22, 23, 24, 25, 26]) expect(at(hour)?.gust).toBe(hour);
    requests.beginDraw();
    expect(at(21.25)).toBe(first);
    expect(at(22)).toBe(next);
    clock = clockAt('Asia/Kathmandu', NOW);
    requests.beginDraw();
    expect(at(21.25)).toMatchObject({ hour: 3, u: 21, gust: 22, rain: 22 });
    expect(at(66.25)).toMatchObject({ hour: 0, u: 66, gust: 67, rain: 67 });
    const among = [0, 0.01, 0.02, 0.03].map(east => ({ ...PLACE, lon: PLACE.lon + east }));
    const week = valueOf(files.week(PLACE, among, choice));
    expect(week?.at(CYCLE + 21.25 * HOUR)).toEqual(at(21.25));
    expect(week?.at(CYCLE + 100 * HOUR)?.gust).toBe(100);
    expect(new Set(ids).size).toBe(ids.length);
    expect(launchTile).toHaveBeenCalledOnce();
  } finally {
    decode.mockRestore();
    requests.dispose();
  }
});
