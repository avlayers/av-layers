/** The wind at the top of the lift. Where there is no lift it is the one at the surface, with the limits at launch. */
import { describe, expect, it } from 'vitest';
import { LOADING, ready, type Feed, type WindField } from '@av/feed';
import { kmh } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { clockNow, S } from '@av/state/testing';
import { overLimit, rgb } from '@av/tokens';
import { drawnColours } from '../src/map/colours.ts';
import { windNow } from '../src/map/fields.ts';
import { mapStage } from '../src/map/stage.ts';
import { changed, find, FROM, go, NOON, open, settle, textsOf, use } from './app.ts';
import { imagesOn } from './pens.ts';
import { calmWeek } from './weather.ts';

type Place = Parameters<WindField['at']>[0];
interface Blows {
  /** Speeds without and with lift, km/h. */
  readonly low: number;
  readonly high: number;
  /** Where there is no lift, by position and moment. */
  readonly isLow: (x: Place, ms: number) => boolean;
}
/** A wind from the west with these speeds, and at every other altitude as if there were lift. */
const blowing = ({ low, high, isLow }: Blows, weather?: Feed): Feed =>
  changed(
    {
      wind({ kind }, ms) {
        const isAtSurface = (x: Place): boolean => kind === 'top' && isLow(x, ms);
        const at = (x: Place) => [kmh(isAtSurface(x) ? low : high), 0] as const;
        return ready({ at, ...(kind === 'top' && { isAtSurface }), from: FROM });
      }
    },
    weather
  );
async function show(source: Feed, map: Partial<typeof S.map> = {}): Promise<void> {
  use(source);
  await open();
  Object.assign(S.map, { layer: 'speed', height: { kind: 'top' }, ...map });
  await settle();
}

describe('at the launches', () => {
  const speeds = (): readonly string[] => [...new Set(textsOf('.mark-pin[data-form=value] b'))];
  const blowingAt60 = (isLow: boolean): Feed =>
    blowing({ low: 60, high: 60, isLow: () => isLow }, calmWeek({ speed: 12 }));
  it('is their own wind where there is no lift', async () => {
    const speedsWith = async (isLow: boolean): Promise<readonly string[]> => {
      await show(blowingAt60(isLow), { numbers: true });
      return speeds();
    };
    expect([await speedsWith(true), await speedsWith(false)]).toEqual([['12'], ['60']]);
  });
  it('is that also while the next hour loads', async () => {
    const source = blowingAt60(true);
    const wind: Feed['wind'] = (height, ms, ...how) =>
      ms > clockNow().ms(NOON) ? LOADING : source.wind(height, ms, ...how);
    await show(changed({ wind }, source), { numbers: true });
    S.t = NOON + 0.6;
    await settle();
    expect(speeds()).toEqual(['12']);
  });
  it('follows the hour of the map, also just before the half hour', async () => {
    const source = blowing({ low: 60, high: 60, isLow: (_, ms) => ms > clockNow().ms(NOON) }, calmWeek({ speed: 12 }));
    await show(source, { numbers: true });
    const speedsAt = async (t: number) => {
      S.t = t;
      await settle();
      return speeds();
    };
    /* the map steps in fiftieths of an hour: 0.495 is its half */
    expect([await speedsAt(NOON + 0.48), await speedsAt(NOON + 0.495)]).toEqual([['60'], ['12']]);
  });
});
it('has the limits at launch in its picture where there is no lift', async () => {
  const verdictAt = async (height: typeof S.map.height, isLow: boolean): Promise<string | undefined> => {
    await show(blowing({ low: 34, high: 34, isLow: () => isLow }, calmWeek({ speed: 34 })), { height });
    await go('layers');
    return find('[data-act="layer:speed"] [data-verdict]:not(.halo)').dataset['verdict'];
  };
  expect(await verdictAt({ kind: 'surface' }, false)).toBe('no');
  expect(await verdictAt({ kind: 'sea', metres: 3000 }, false)).toBe('ok');
  expect([await verdictAt({ kind: 'top' }, false), await verdictAt({ kind: 'top' }, true)]).toEqual(['ok', 'no']);
});

/** The colours on the map from the west to the east, each one once. */
function coloursAcross(): readonly string[] {
  const { data, width, height } = imagesOn(drawnColours()!.picture).at(-1)!;
  const row = width * Math.floor(height / 2);
  const colours = Array.from({ length: width }, (_, n) => data.slice((row + n) * 4, (row + n) * 4 + 3).join());
  return colours.filter((colour, n) => colour !== colours[n - 1]);
}
const [CARE, NO] = [overLimit.care, overLimit.no].map(color => rgb(color).join());
it('has colours by its own limits on each side of the lift, without a mix between the two', async () => {
  const across = async (low: number, high: number): Promise<readonly string[]> => {
    await show(blowing({ low, high, isLow: x => x < S.map.x }));
    return coloursAcross();
  };
  /* the same speed is over the limit at the surface only */
  const [atSurface, inLift, ...others] = await across(34, 34);
  expect([atSurface, others]).toEqual([NO, []]);
  expect([CARE, NO]).not.toContain(inLift);
  const strongAloft = await across(5, 60);
  expect([strongAloft.at(-1), strongAloft.includes(CARE!)]).toEqual([NO, false]);
});
it('is that of the nearest hour between one with lift and one without, also in the colours', async () => {
  await show(blowing({ low: 5, high: 60, isLow: (_, ms) => ms > clockNow().ms(NOON) }));
  const speedAt = async (t: number) => {
    S.t = t;
    await settle();
    const wind = windNow()!(S.map.x, S.map.y)!;
    expect(windNow(mapStage()!)!(S.map.x, S.map.y)).toEqual(wind);
    return [wind[0], coloursAcross().includes(NO!)];
  };
  expect(await speedAt(NOON + 0.4)).toEqual([kmh(60), true]);
  expect(await speedAt(NOON + 0.6)).toEqual([kmh(5), false]);
});
it('keeps each side of the lift in the colours across a move past the margin (#2089)', async () => {
  await open();
  const edge = S.map.x;
  const source = blowing({ low: 34, high: 34, isLow: x => x < edge });
  /* one field for each height and hour, as a feed has for a view that covers the move */
  const winds = new Cache<string, ReturnType<Feed['wind']>>(8);
  await show(
    changed(
      { wind: (height, ms, ...rest) => winds.of(`${height.kind}|${ms}`, () => source.wind(height, ms, ...rest)) },
      source
    )
  );
  const before = coloursAcross();
  S.map.x += 160 / S.map.k;
  await settle();
  expect([before.length, coloursAcross()]).toEqual([2, before]);
});
