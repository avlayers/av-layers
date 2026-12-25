import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import type { Box } from '@av/pilot';
import { answerOf, mapSourceWith } from '../../../test/mapsource.ts';
import { windHeight, type WindHeight } from '../../feed.ts';
import { blank, valueOf } from '../../reading.ts';
import { windAtHeight, type Wind } from './winds.ts';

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
  /** Increases by 1 m/s per 100 m and turns to the north. */
  const slanted = (height: number | 'surface' | 'lift', datum: string): Wind => {
    if (height === 'lift') return [9, 9];
    if (height === 'surface') return [1, 0];
    return datum === 'msl' ? [height / 1000, 0] : [height / 100, -height / 200];
  };
  const at = async (height: WindHeight): Promise<Wind | null | undefined> => {
    const { maps } = mapSourceWith({ wind: slanted });
    const answer = await answerOf(() => windAtHeight(maps, height, 0, BOX, CHOICE));
    return valueOf(answer)?.at(X, Y);
  };
  it('at launch height is the wind at 100 m, and at the top of the lift the one there', async () => {
    expect([await at({ kind: 'launch' }), await at({ kind: 'top' })]).toEqual([
      [1, -0.5],
      [9, 9]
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
    const over = mapSourceWith({ wind: height => (height === 2500 ? null : [4, 0]) });
    const wind = async (metres: number) =>
      valueOf(await answerOf(() => windAtHeight(over.maps, { kind: 'sea', metres }, 0, BOX, CHOICE)))!.at(X, Y);
    expect([await wind(2900), await wind(2600)]).toEqual([[4, 0], null]);
  });
  it('fails if the run has none, and releases its memory', async () => {
    const none = mapSourceWith({ wind: () => [1, 1], state: 'unavailable' });
    const answer = await answerOf(() => windAtHeight(none.maps, { kind: 'launch' }, 0, BOX, CHOICE));
    expect([answer, none.held]).toEqual([blank('failed'), { taken: 1, back: 1 }]);
  });
});
