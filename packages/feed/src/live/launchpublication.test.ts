/** Revalidation across the map, the list and the real launch file decoder. */
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { encodeLaunchTile } from '@av/contracts/launch-file';
import { PRODUCTS } from '@av/contracts/models';
import { LAUNCHES, tileOf } from '../../test/launch-tile.ts';
import { buildOf, CYCLE, frameOf, HOUR, NOW } from '../../test/served.ts';
import { until } from '../../test/until.ts';
import { clockAt } from '../clock.ts';
import { LOADING, ready, valueOf } from '../reading.ts';
import { createDays } from './days.ts';
import { createLaunchFiles } from './launchfiles.ts';
import { NoResponse } from './network.ts';
import { RequestCache } from './requests.ts';
import type { Runs } from './runs/index.ts';
import { runFrom, type LiveRun } from './runs/run.ts';
import { ForecastClient } from './server.ts';

const VIENNA = clockAt('Europe/Vienna', NOW);
const NOON = CYCLE + 11 * HOUR;
const BEST = { model: null };

describe('a launch file published after the run', () => {
  const hours = PRODUCTS.find(p => p.modelId === 'gfs')!.frameHours;
  const run = runFrom(buildOf({ model: 'gfs', id: 'later', cycle: CYCLE, hours, shown: 72 }), () => NOW);
  const all = [...LAUNCHES, ...LAUNCHES.map(place => ({ ...place, lon: place.lon + 0.04 }))];
  function open() {
    let now = 0;
    let online = true;
    const requests = new RequestCache(
      () => online,
      () => now
    );
    const point = vi.fn(async (_: LiveRun['build'], { frames }: { frames: readonly string[] }) => ({
      frames: frames.map(id => frameOf(id))
    }));
    const file = vi.fn<typeof fetch>(async () => Response.json({ title: 'launches-not-ready' }, { status: 404 }));
    const api = Object.assign(new ForecastClient({ baseUrl: 'https://api.test', fetchImpl: file, now: () => NOW }), {
      sample: point,
      profile: point
    });
    const runs = { chain: () => ready([run]), leaveOut: vi.fn() } as unknown as Runs;
    const files = createLaunchFiles({
      api,
      requests,
      runs,
      clockOf: () => VIENNA,
      weeks: { week: () => LOADING },
      wholeDay: createDays(api, requests, runs.leaveOut)
    });
    const draw = (at: number, places = LAUNCHES, connected = true) => {
      now = at;
      online = connected;
      requests.beginDraw();
      const marks = files.hoursAt({ places: all, choice: BEST, ms: NOON, repeat() {} });
      const days = places.map(place => valueOf(files.week(place, all, BEST))?.at(NOON));
      requests.endDraw();
      return { marks, days };
    };
    const hide = (at: number) => {
      now = at;
      requests.beginDraw();
      requests.endDraw();
    };
    return { requests, draw, hide, point, file, api, files };
  }
  it('promotes the pending launch file when a comparison comes on screen', async () => {
    const { requests, file, api, files } = open();
    const gate = deferred<Response>();
    const tile = vi.spyOn(api, 'launchTile');
    file.mockReturnValueOnce(gate.promise);
    const marks = () => files.hoursAt({ places: all, ms: NOON, choice: BEST, repeat() {} });
    try {
      requests.ahead(marks, 1);
      await until(() =>
        expect(file).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ priority: 'low' }))
      );
      const demand = tile.mock.calls[0]![4];
      demand.promote = vi.fn();
      marks();
      expect(demand.priority).toBe('foreground');
      expect(demand.promote).toHaveBeenCalledOnce();
      gate.resolve(new Response(deflateRawSync(encodeLaunchTile(tileOf(run, all)))));
      await until(() => expect(marks().every(mark => mark?.state === 'ready')).toBe(true));
      expect(file).toHaveBeenCalledOnce();
    } finally {
      gate.resolve(new Response());
      requests.dispose();
    }
  });
  it('keeps point days during a single recheck, then uses the file for all eight launches', async () => {
    const { requests, draw, point, file } = open();
    const gate = deferred<Response>();
    try {
      await until(() => expect(draw(0).days.every(hour => hour?.temp === 20)).toBe(true));
      expect(await requests.prefetch(read => read())).toBe(true);
      expect(point).toHaveBeenCalledTimes(52);
      requests.retry();
      expect(draw(59_999).marks.every(mark => mark === null)).toBe(true);
      expect(draw(60_000, LAUNCHES, false).days[0]?.temp).toBe(20);
      expect(file).toHaveBeenCalledOnce();
      file.mockReturnValue(gate.promise);
      await until(() => {
        const { marks, days } = draw(60_001, all);
        expect(marks.every(mark => mark === null)).toBe(true);
        expect(days[0]?.temp).toBe(20);
        expect(days.at(-1)).toBeUndefined();
        expect(file).toHaveBeenCalledTimes(2);
      });
      gate.resolve(new Response(deflateRawSync(encodeLaunchTile(tileOf(run, all)))));
      await until(() => {
        const { marks, days } = draw(60_002, all);
        expect(marks.every(mark => mark?.state === 'ready')).toBe(true);
        expect(days.every(hour => hour?.gust === 6 && hour.temp === null)).toBe(true);
      });
      expect(draw(600_000, all).days[0]?.temp).toBeNull();
      expect(file).toHaveBeenCalledTimes(2);
      expect(point).toHaveBeenCalledTimes(52);
    } finally {
      gate.resolve(new Response());
      requests.dispose();
    }
  });
  it('keeps the fallback after a failed recheck and waits for an online read after a minute', async () => {
    const { requests, draw, api } = open();
    const tile = vi.spyOn(api, 'launchTile');
    const settle = () => requests.prefetch(repeat => repeat());
    try {
      await until(() => expect(draw(0).days[0]?.temp).toBe(20));
      tile.mockRejectedValue(new NoResponse('lost connection'));
      draw(60_000);
      expect(await settle()).toBe(true);
      for (const at of [62_000, 67_000]) {
        draw(at, LAUNCHES, false);
        await settle();
      }
      expect(tile).toHaveBeenCalledTimes(2);
      requests.retry();
      await until(() => expect(draw(68_000, all, false).days.at(-1)?.temp).toBe(20));
      draw(119_999, all);
      await settle();
      draw(120_000, all, false);
      await settle();
      expect(tile).toHaveBeenCalledTimes(2);
      tile.mockResolvedValue(tileOf(run, all));
      await until(() => expect(draw(120_001, all).days.at(-1)?.temp).toBeNull());
      expect(tile).toHaveBeenCalledTimes(3);
    } finally {
      requests.dispose();
    }
  });
  it('still retries a first failure normally when no pending file was known', async () => {
    const { requests, draw, api } = open();
    const tile = vi.spyOn(api, 'launchTile').mockRejectedValueOnce(new NoResponse('lost connection'));
    try {
      await until(() => expect(draw(0).days[0]?.temp).toBe(20));
      expect(tile).toHaveBeenCalledOnce();
      tile.mockResolvedValue(tileOf(run, all));
      await until(() => expect(draw(2_000).days[0]?.temp).toBeNull());
      expect(tile).toHaveBeenCalledTimes(2);
    } finally {
      requests.dispose();
    }
  });
  it('keeps a genuinely empty tile as a negative hit', async () => {
    const { requests, draw, file } = open();
    file.mockImplementation(async () => Response.json({ title: 'no-launches' }, { status: 404 }));
    try {
      await until(() => expect(draw(0).days[0]?.temp).toBe(20));
      requests.retry();
      await until(() => expect(draw(600_000, all).days.at(-1)?.temp).toBe(20));
      expect(file).toHaveBeenCalledOnce();
    } finally {
      requests.dispose();
    }
  });
  it.each(['hidden', 'disposed'])(
    'waits another minute after a second miss and cancels a retry when %s',
    async state => {
      const { requests, draw, hide, file } = open();
      const gate = deferred<Response>();
      try {
        await until(() => expect(draw(0).days[0]?.temp).toBe(20));
        draw(60_000);
        await until(() => expect(file).toHaveBeenCalledTimes(2));
        expect(await requests.prefetch(read => read())).toBe(true);
        draw(119_999);
        expect(file).toHaveBeenCalledTimes(2);
        file.mockReturnValue(gate.promise);
        await until(() => {
          draw(120_000);
          expect(file).toHaveBeenCalledTimes(3);
        });
        const signal = file.mock.calls.at(-1)![1]!.signal!;
        expect(signal.aborted).toBe(false);
        if (state === 'hidden') hide(120_001);
        else requests.dispose();
        expect(signal.aborted).toBe(true);
      } finally {
        gate.resolve(new Response());
        requests.dispose();
      }
    }
  );
});
