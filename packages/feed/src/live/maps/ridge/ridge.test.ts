import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STABLE_NONE, STABLE_SHIFT, STABLE_SLIGHT, STABLE_STRONG, STABLE_UNKNOWN } from '@av/contracts/wind-data';
import { kmh, WORLD, type Box } from '@av/pilot';
import { answerOf, evenly, mapSourceWith } from '../../../../test/mapsource.ts';
import { ridgeIndex, ridgeTile } from '../../../../test/ridge.ts';
import { blank, lackOf, LOADING, ready, unserved, valueOf, type Reading } from '../../../reading.ts';
import { RequestCache } from '../../requests.ts';
import type { Wind } from '../winds.ts';
import { createFaces, type FaceAt } from './faces.ts';
import { climbOn, ridgeAt } from './index.ts';
import { ACROSS, SIDE, type Face } from './tile.ts';

/** A slope with an updraft of `east` times an easterly component of the wind. */
const face = (east: number, more: Partial<Face> = {}): Face => ({ east, north: 0, relief: 300, steep: 0, ...more });

describe('ridge lift at a slope', () => {
  const air = { wind: [6, 0], gust: 7, stability: STABLE_NONE } as const;
  it('is the updraft minus the sink rate of a glider', () => {
    expect(climbOn(face(0.5), air)).toBeCloseTo(2);
    expect(climbOn(face(0.3, { north: 0.2 }), { ...air, wind: [6, 3] })).toBeCloseTo(1.4);
    expect(climbOn(face(-0.5), air)).toBe(0);
    /* in steep terrain the flow separates */
    expect(climbOn(face(0.5, { steep: 0.5 }), air)).toBeCloseTo(3 * Math.exp(-0.5) - 1);
  });
  it('is zero on gentle slopes and between low hills', () => {
    expect([climbOn(face(0.18), { ...air, wind: [8, 0] }), climbOn(face(0.5, { relief: 28 }), air)]).toEqual([0, 0]);
  });
  it('is zero if the wind is too strong', () => {
    const inWind = (wind: number, gust: number) =>
      climbOn(face(0.5), { ...air, wind: [kmh(wind), 0], gust: kmh(gust) });
    expect([inWind(32, 40), inWind(25, 42), inWind(31, 41)! > 2]).toEqual([0, 0, true]);
  });
  it('is zero if stable air flows around the hill, in light wind only', () => {
    const inAir = (stability: number, wind: number) => climbOn(face(0.5), { wind: [wind, 0], gust: 9, stability })! > 0;
    expect([inAir(STABLE_SLIGHT, 5.7), inAir(STABLE_SLIGHT, 5.8)]).toEqual([false, true]);
    expect([inAir(STABLE_STRONG, 8.1), inAir(STABLE_STRONG, 8.2)]).toEqual([false, true]);
    expect([inAir(STABLE_NONE, 3), inAir(STABLE_UNKNOWN, 3)]).toEqual([true, true]);
  });
  it('is unknown at cliffs and without gusts', () => {
    expect([climbOn(face(0.7, { north: 0.6 }), air), climbOn(face(0.5), { ...air, gust: null })]).toEqual([null, null]);
  });
});

/* two tiles side by side: slopes in the left one, flat land in the right one */
const [X, Y] = [544, 358];
const WIDE = WORLD / ACROSS;
const BOX: Box = [(X + 0.2) * WIDE, (Y + 0.2) * WIDE, (X + 1.8) * WIDE, (Y + 0.8) * WIDE];
const INDEX = ridgeIndex(
  (_x, y) => y > 100,
  (x, y) => x === X && y > 100
);
const SLOPES = ridgeTile(X, Y, column => face(column < SIDE / 2 ? 0.5 : -0.25, { relief: 414, steep: 0.2 }));
type Files = Readonly<Record<string, Uint8Array<ArrayBuffer>>>;
const FILES: Files = { manifest: INDEX, [`10/${X}/${Y}`]: SLOPES };
function facesFrom(files: Files) {
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    const [, name] = /\/v1\/terrain\/ridge\/ridge-v2-[^/]+\/(.+)$/.exec(String(url)) ?? [];
    return name && files[name] ? new Response(files[name]) : new Response(null, { status: 404 });
  });
  return { facesOver: createFaces({ requests: new RequestCache(), base: 'https://api.test', fetchImpl }), fetchImpl };
}

describe('slopes of a view', () => {
  /** Reads a view until everything has loaded. */
  const settled = ({ facesOver }: ReturnType<typeof facesFrom>, box: Box): Promise<Reading<FaceAt>> =>
    vi.waitFor(() => {
      const answer = facesOver(box);
      expect(lackOf(answer)?.state).not.toBe('loading');
      return answer;
    });
  it('are read at every place and requested once', async () => {
    const land = facesFrom(FILES);
    expect(land.facesOver(BOX)).toBe(LOADING);
    const at = valueOf(await settled(land, BOX))!;
    const place = (share: number) => at((X + share) * WIDE, (Y + 0.5) * WIDE);
    expect([place(0.49), place(0.51), place(1.5)]).toEqual([
      { east: 0.5, north: 0, relief: 414, steep: 51 / 255 },
      { east: -0.25, north: 0, relief: 414, steep: 51 / 255 },
      'flat'
    ]);
    expect([place(-0.1), land.fetchImpl.mock.calls.length]).toEqual([null, 2]);
  });
  it('have gaps for tiles that are missing or outside of the data', async () => {
    const land = facesFrom({ manifest: INDEX });
    const answer = await settled(land, BOX);
    const place = (x: number, y: number) => valueOf(answer)!(x * WIDE, y * WIDE);
    expect([place(X + 0.5, Y + 0.5), place(X + 1.5, Y + 0.5), lackOf(answer)]).toEqual([null, 'flat', blank('failed')]);
    const polar: Box = [X * WIDE, 40.2 * WIDE, (X + 0.5) * WIDE, 40.8 * WIDE];
    expect(valueOf(land.facesOver(polar))!((X + 0.2) * WIDE, 40.5 * WIDE)).toBeNull();
  });
  it('are not loaded for a view that is too large, or from an API without the files', async () => {
    const wide: Box = [X * WIDE, Y * WIDE, (X + 6) * WIDE, (Y + 6) * WIDE];
    expect(await settled(facesFrom(FILES), wide)).toEqual(blank('outside'));
    expect(await settled(facesFrom({}), BOX)).toEqual(blank('failed'));
  });
});

describe('the ridge layer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const [NOON, NIGHT] = [Date.UTC(2026, 7, 13, 11), Date.UTC(2026, 7, 13, 22)];
  const GUSTY = { 'wind-gust-10m': evenly(9) };
  /** The layer in the middle of the view, over one slope, in a wind that doubles between 10 and 100 m. */
  const layer = async (
    options: Parameters<typeof mapSourceWith>[0] = {},
    land: Reading<FaceAt> = ready(() => face(0.5))
  ) => {
    const wind = (height: unknown): Wind => (height === 'surface' ? [4, 0] : [8, 0]);
    const { maps, held } = mapSourceWith({ wind, layers: GUSTY, at: NOON, ...options });
    const answer = await answerOf(() => ridgeAt(maps, () => land, 0, BOX, { model: null }));
    return { answer, held, climb: valueOf(answer)?.at((X + 0.5) * WIDE, (Y + 0.5) * WIDE) };
  };
  it('uses the wind at 50 m, interpolated between 10 and 100 m', async () => {
    expect((await layer()).climb).toBeCloseTo((4 + 4 * 0.699) * 0.5 - 1, 3);
  });
  it('uses the cloud base for the stability of the air', async () => {
    const stable = evenly(2000, STABLE_STRONG << STABLE_SHIFT);
    expect((await layer({ layers: { ...GUSTY, 'surface-lcl-msl': stable } })).climb).toBe(0);
  });
  it('is zero on flat land and at night, and unknown without data', async () => {
    const over = async (at: number, land: ReturnType<FaceAt>) =>
      (
        await layer(
          { at },
          ready(() => land)
        )
      ).climb;
    expect([await over(NOON, 'flat'), await over(NIGHT, face(0.5)), await over(NOON, null)]).toEqual([0, 0, null]);
    expect((await layer({ wind: () => null })).climb).toBeNull();
  });
  it('waits for the slopes and reports missing parts', async () => {
    expect((await layer({}, LOADING)).answer).toEqual(LOADING);
    expect((await layer({}, blank('outside'))).answer).toEqual(blank('outside'));
    expect(
      lackOf(
        (
          await layer(
            {},
            ready(() => null, blank('failed'))
          )
        ).answer
      )
    ).toEqual(blank('failed'));
  });
  it('is blank without gusts or winds, and releases its memory', async () => {
    const [calm, still] = [await layer({ layers: {} }), await layer({ state: 'unavailable' })];
    expect([calm.answer, calm.held, still.answer, still.held]).toEqual([
      unserved('layer'),
      { taken: 1, back: 1 },
      blank('failed'),
      { taken: 2, back: 2 }
    ]);
  });
});
