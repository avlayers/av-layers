import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiftMosaic } from '@av/client';
import { STATUS_NO_LIFT, STATUS_UNAVAILABLE } from '@av/contracts/layers';
import { CLOUD_CUMULUS, CLOUD_TIER_SHIFT, WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import type { Box } from '@av/pilot';
import { answerOf, evenLift, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import { windHeight, type WindHeight } from '../../feed.ts';
import { blank, valueOf } from '../../reading.ts';
import { windAtHeight, windsOver, type Wind } from './winds.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const BOX: Box = [195_000, 129_000, 196_000, 130_000];
const [X, Y] = [195_400, 129_400];
const CHOICE = { model: null };

describe('the wind on the map', () => {
  /** Increases by 1 m/s per 100 m and turns to the north. The server has another one for the top of the lift. */
  const slanted = (height: number | 'surface' | 'lift', datum: string): Wind => {
    if (height === 'surface') return [1, 0];
    if (height === 'lift') return [33, 0];
    return datum === 'msl' ? [height / 1000, 0] : [height / 100, -height / 200];
  };
  const at = async (
    height: WindHeight,
    more: Parameters<typeof mapSourceWith>[0] = {}
  ): Promise<Wind | null | undefined> => {
    const { maps } = mapSourceWith({ wind: slanted, ...more });
    const answer = await answerOf(() => windAtHeight(maps, height, 0, { box: BOX, step: 0 }, CHOICE));
    return valueOf(answer)?.at(X, Y);
  };
  it('at the surface is the one at 10 m', async () => {
    const wind = (height: unknown): Wind => (height === 'surface' ? [3, 1] : [9, 9]);
    expect(await at({ kind: 'surface' }, { wind })).toEqual([3, 1]);
  });
  it('signals eligible native projections during loading only', () => {
    const { maps, requests } = mapSourceWith({ wind: slanted });
    const read = (height: WindHeight, step = 0) => windAtHeight(maps, height, 0, { box: BOX, step }, CHOICE);
    expect(read({ kind: 'top' }).compact).toBe(true);
    expect(read({ kind: 'surface' }).compact).toBe(true);
    expect(read({ kind: 'surface' }, 1e6).compact).toBeUndefined();
    expect(read({ kind: 'ground', metres: 100 }).compact).toBeUndefined();
    Object.assign(valueOf(maps.viewAt(BOX, 0, CHOICE))!.frame.run, { isStored: true });
    expect(read({ kind: 'surface' }).compact).toBeUndefined();
    requests.dispose();
  });
  it('requests compact surface wind but keeps the full columns at other heights', async () => {
    const { maps } = mapSourceWith({ wind: slanted });
    const load = vi.spyOn(maps, 'winds');
    for (const height of [{ kind: 'surface' }, { kind: 'ground', metres: 15 }, { kind: 'sea', metres: 2000 }] as const)
      await answerOf(() => windAtHeight(maps, height, 0, { box: BOX, step: 0 }, CHOICE));
    expect(load.mock.calls.map(([, request]) => request.compact)).toEqual([true, false, false]);
  });
  it.each(['native', 'coarse', 'nearest', 'missing'])(
    'only uses compact TOL with native bilinear lift (%s)',
    async kind => {
      const lift = kind === 'missing' ? null : { ...evenLift(2400, 1200), stride: kind === 'coarse' ? 2 : 1 };
      const { maps } = mapSourceWith({ wind: slanted, ground: 1200, lift });
      const readLift = maps.lift;
      if (kind === 'nearest')
        maps.lift = async (...args) => {
          const seen = await readLift(...args);
          return seen && { ...seen, top: { ...seen.top, nearest: true } };
        };
      const readWind = maps.surfaceWinds;
      const dispose = vi.fn();
      const attempts: boolean[] = [];
      maps.surfaceWinds = async (...args) => {
        const compact = !!args[1].compact;
        attempts.push(compact);
        if (!compact) expect(dispose).toHaveBeenCalledOnce();
        const sampler = await readWind(...args);
        return sampler && Object.assign(sampler, { compact, dispose });
      };
      const result = await answerOf(() => windAtHeight(maps, { kind: 'top' }, 0, { box: BOX, step: 0 }, CHOICE));
      expect(attempts).toEqual(kind === 'native' ? [true] : [true, false]);
      expect(valueOf(result)?.compact).toBe(kind === 'native');
    }
  );
  it('stops a compact TOL read that the lift rules out, without waiting for it', async () => {
    const { maps } = mapSourceWith({ wind: slanted, ground: 1200, lift: { ...evenLift(2400, 1200), stride: 2 } });
    const readWind = maps.surfaceWinds;
    const attempts: boolean[] = [];
    maps.surfaceWinds = (...args) => {
      const [, { compact }, signal] = args;
      attempts.push(!!compact);
      if (!compact) return readWind(...args);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));
    };
    const result = await answerOf(() => windAtHeight(maps, { kind: 'top' }, 0, { box: BOX, step: 0 }, CHOICE));
    expect(attempts).toEqual([true, false]);
    expect(valueOf(result)?.at(X, Y)).toEqual([33, 0]);
  });
  it.each([true, false])('never keeps compact TOL over coarse lift, and reads other winds once (%s)', async compact => {
    const { maps } = mapSourceWith({ wind: slanted, ground: 1200, lift: { ...evenLift(2400, 1200), stride: 2 } });
    const readWind = maps.surfaceWinds;
    const load = vi.fn<typeof readWind>(async (...args) => {
      const sampler = await readWind(...args);
      return sampler && Object.assign(sampler, { compact: compact && !!args[1].compact, dispose: vi.fn() });
    });
    maps.surfaceWinds = load;
    /* averaged, so no compact read is predicted */
    await answerOf(() => windAtHeight(maps, { kind: 'top' }, 0, { box: BOX, step: 1e6 }, CHOICE));
    expect(load).toHaveBeenCalledTimes(compact ? 2 : 1);
  });
  it('carries the build expiry with cached winds', async () => {
    const { maps } = mapSourceWith({ wind: slanted });
    const expiresAtMs = Date.now() + 60_000;
    Object.assign(valueOf(maps.viewAt(BOX, 0, CHOICE))!.frame.run.build, { expiresAtMs });
    const read = () => windAtHeight(maps, { kind: 'surface' }, 0, { box: BOX, step: 0 }, CHOICE);
    expect(valueOf(await answerOf(read))?.expiresAtMs).toBe(expiresAtMs);
  });
  it('is found at the top of the lift, or at the cloud base below it', async () => {
    const [height, ground] = [{ kind: 'top' }, 1200] as const;
    const lift = evenLift(2400, 1200);
    expect(await at(height, { ground, lift })).toEqual([33, 0]);
    const cloudsFrom = (base: number) => ({ 'surface-lcl-msl': evenly(base, CLOUD_CUMULUS << CLOUD_TIER_SHIFT) });
    expect(await at(height, { ground, lift, layers: cloudsFrom(1800) })).toEqual([
      expect.closeTo(6),
      expect.closeTo(-3)
    ]);
    expect(await at(height, { ground, lift, layers: cloudsFrom(3000) })).toEqual([33, 0]);
    /* Equality selects the interpolated vector even under a clear tier. */
    const clear = { 'surface-lcl-msl': evenly(2400, 0) };
    expect(await at(height, { ground, lift, layers: clear })).toEqual([expect.closeTo(12), expect.closeTo(-6)]);
    expect(await at(height, { ground, lift, layers: { 'surface-lcl-msl': evenly(1800, 0) } })).toEqual([33, 0]);
    /* over a desert: only the top itself is higher than the winds of the server */
    const high = evenLift(5900, 4700);
    expect(await at(height, { ground, lift: high })).toEqual([33, 0]);
    expect(await at(height, { ground, lift: high, layers: cloudsFrom(5400) })).toBeUndefined();
  });
  it('at the top of the lift is the one at the surface without lift, and not known if the lift is not', async () => {
    const over = async (lift: LiftMosaic) => {
      const { maps } = mapSourceWith({ wind: slanted, ground: 1200, lift });
      const field = valueOf(
        await answerOf(() => windAtHeight(maps, { kind: 'top' }, 0, { box: BOX, step: 0 }, CHOICE))
      )!;
      return [field.at(X, Y), field.isAtSurface!(X, Y)];
    };
    expect(await over(evenLift(1200, 0, STATUS_NO_LIFT))).toEqual([[1, 0], true]);
    expect(await over(evenLift(1200, 0, STATUS_UNAVAILABLE))).toEqual([undefined, false]);
    expect(await over(evenLift(2400, 1200))).toEqual([[33, 0], false]);
  });
  it('is loaded at both served heights around it', async () => {
    const { maps, loadHeight } = mapSourceWith({ wind: slanted });
    await answerOf(() => windAtHeight(maps, { kind: 'sea', metres: 2750 }, 0, { box: BOX, step: 0 }, CHOICE));
    await answerOf(() => windAtHeight(maps, { kind: 'ground', metres: 500 }, 0, { box: BOX, step: 0 }, CHOICE));
    expect(loadHeight.mock.calls.map(([height, , isAlone, datum]) => [height, isAlone, datum])).toEqual([
      [3000, false, 'msl']
    ]);
  });
  it('is interpolated between two served heights', async () => {
    expect(await at({ kind: 'ground', metres: 500 })).toEqual([5, -2.5]);
    expect(await at({ kind: 'ground', metres: 600 })).toEqual([expect.closeTo(6), expect.closeTo(-3)]);
    expect(await at({ kind: 'sea', metres: 2750 })).toEqual([expect.closeTo(2.75), 0]);
    expect(await at({ kind: 'sea', metres: 50 })).toEqual([0.1, 0]);
  });
  it('is limited to the greatest height of the forecast', () => {
    const [ground, sea] = [WIND_HEIGHTS.at(-1)!, WIND_MSL_HEIGHTS.at(-1)!];
    expect([windHeight('ground', ground), windHeight('sea', sea)]).toEqual([
      { kind: 'ground', metres: ground },
      { kind: 'sea', metres: sea }
    ]);
    expect([windHeight('ground', ground + 1), windHeight('sea', sea + 1), windHeight('sea', 0)]).toEqual([
      null,
      null,
      null
    ]);
  });
  it('uses the closer height if the other one is below the ground', async () => {
    const wind = (height: unknown): Wind | null => (height === 2500 ? null : [4, 0]);
    const over = (metres: number) => at({ kind: 'sea', metres }, { wind });
    expect([await over(2900), await over(2600)]).toEqual([[4, 0], null]);
  });
  it('above the sea knows above which height it has a value: closer to a served one above the ground', async () => {
    const floorOver = async (height: WindHeight, ground?: number) => {
      const { maps } = mapSourceWith({ wind: slanted, ...(ground !== undefined && { ground }) });
      return valueOf(await answerOf(() => windAtHeight(maps, height, 0, { box: BOX, step: 0 }, CHOICE)))?.floor?.(X, Y);
    };
    const sea = { kind: 'sea', metres: 1500 } as const;
    const floors = [];
    for (const ground of [1500, 1480, 50, 6000, undefined]) floors.push(await floorOver(sea, ground));
    expect(floors).toEqual([1750, 1250, 0, null, null]);
    expect(await floorOver({ kind: 'ground', metres: 500 }, 1500)).toBeUndefined();
  });
  it('above the sea is drawn without the terrain if that fails', async () => {
    const { maps } = mapSourceWith({ wind: slanted });
    const winds = maps.winds;
    const failing: typeof winds = async (...how) =>
      Object.assign((await winds(...how))!, { warmTerrain: () => Promise.reject(new Error('offline')) });
    const answer = await answerOf(() =>
      windAtHeight({ ...maps, winds: failing }, { kind: 'sea', metres: 2000 }, 0, { box: BOX, step: 0 }, CHOICE)
    );
    expect(valueOf(answer)?.at(X, Y)).toEqual([2, 0]);
  });
  it('is undefined where the model has no value', async () => {
    const wind = (): undefined => undefined;
    expect([await at({ kind: 'surface' }, { wind }), await at({ kind: 'top' }, { wind, ground: 1200 })]).toEqual([
      undefined,
      undefined
    ]);
  });
  it('fails if the run has none, and releases its memory', async () => {
    const none = mapSourceWith({ wind: () => [1, 1], state: 'unavailable' });
    const answer = await answerOf(() => windAtHeight(none.maps, { kind: 'surface' }, 0, { box: BOX, step: 0 }, CHOICE));
    expect([answer, none.held]).toEqual([blank('failed'), { taken: 1, back: 1 }]);
  });
});
describe('the winds over an area, for the reach of a glide', () => {
  /** Increases by 1 m/s per 100 m above the ground, from the west. */
  const rising = (height: number | 'surface' | 'lift'): Wind => [typeof height === 'number' ? height / 100 : 0.1, 0];
  const areaOver = async (more: Parameters<typeof mapSourceWith>[0]) => {
    const { maps } = mapSourceWith({ wind: rising, ...more });
    return answerOf(() => windsOver(maps, 0, BOX, CHOICE));
  };
  it('are those of the server at every height above its ground', async () => {
    const area = valueOf(await areaOver({ ground: 1200 }))!;
    const east = (z: number): number => area.at(X, Y, z)![0];
    expect([1300, 1700, 1950, 3200].map(east)).toEqual([1, 5, 7.5, 20].map(value => expect.closeTo(value, 6)));
  });
  it('are not known without the ground of the server, or without its answer', async () => {
    expect(valueOf(await areaOver({}))!.at(X, Y, 1500)).toBeNull();
    expect(await areaOver({ ground: 1200, state: 'unavailable' })).toEqual(blank('failed'));
  });
});
