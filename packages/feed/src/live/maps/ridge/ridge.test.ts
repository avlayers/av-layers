import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATUS_UNAVAILABLE } from '@av/contracts/layers';
import { STABLE_NONE, STABLE_SHIFT, STABLE_SLIGHT, STABLE_STRONG, STABLE_UNKNOWN } from '@av/contracts/wind-data';
import { isDark, kmh, latLon, xy, type Box } from '@av/pilot';
import { until } from '../../../../test/until.ts';
import { answerOf, evenly, mapSourceWith } from '../../../../test/mapsource.ts';
import { ridgeIndex, ridgeTile } from '../../../../test/ridge.ts';
import { blank, lackOf, LOADING, ready, unserved, valueOf, type Reading } from '../../../reading.ts';
import { RequestCache } from '../../requests.ts';
import type { Wind } from '../winds.ts';
import { climbAt, ridgeAt } from './index.ts';
import { CELL, createSlopes, PIXELS, type Slopes } from './slopes.ts';
import { SIDE, WIDE, type Face } from './tile.ts';

/** A slope with an updraft of `east` times an easterly component of the wind. */
const face = (east: number, more: Partial<Face> = {}): Face => ({ east, north: 0, relief: 300, steep: 0, ...more });
const [X, Y] = [544, 358];
/** The climb rate on land with one slope. The ground upwind rises by `rises` in each cell, the nearest first, m per m. */
function climbOn(
  slope: Face,
  air: Parameters<typeof climbAt>[3],
  rises: readonly number[] = []
): number | null | undefined {
  const place = [(X + 0.5) * WIDE, (Y + 0.5) * WIDE] as const;
  const own = Math.floor((place[0] * PIXELS) / CELL);
  return climbAt({ at: () => slope, rise: column => rises[Math.abs(column - own)] ?? 0 }, ...place, air);
}

describe('ridge lift at a slope', () => {
  const air = { wind: [6, 0], gust: 7, stability: STABLE_NONE } as const;
  it('is the updraft minus the sink rate of a glider', () => {
    expect(climbOn(face(0.5), air)).toBeCloseTo(2);
    expect(climbOn(face(0.3, { north: 0.2 }), { ...air, wind: [6, 3] })).toBeCloseTo(1.4);
    expect(climbOn(face(-0.5), air)).toBe(0);
    /* in steep terrain the flow separates */
    expect(climbOn(face(0.5, { steep: 0.5 }), air)).toBeCloseTo(3 * Math.exp(-0.5) - 1);
  });
  it('is zero between low hills, and on a gentle slope without a continuous rise', () => {
    const strong = { ...air, wind: [8, 0] } as const;
    expect(climbOn(face(0.5, { relief: 28 }), air)).toBe(0);
    expect(climbOn(face(0.17), strong)).toBe(0);
    expect(climbOn(face(0.17), strong, [0.17, 0.17])).toBeCloseTo(0.36);
  });
  it('is zero behind a hill, up to 6 km downwind of its foot', () => {
    /* a hill of 100 m whose lee side ends after `cells` cells of 103 m */
    const behind = (cells: number, height = 100) => {
      const fall = height / 5 / 103;
      return climbOn(face(0.5), air, [...Array<number>(cells).fill(0), ...Array<number>(5).fill(-fall)]);
    };
    expect([behind(0), behind(3)]).toEqual([0, 0]);
    /* the wake sinks by 1 m in 5: that of a hill of 100 m reaches the ground after 500 m */
    expect(behind(6)).toBeCloseTo(2);
    expect([behind(50, 1500), behind(62, 1500)]).toEqual([0, expect.closeTo(2)]);
    /* light wind has no lee */
    expect(climbOn(face(0.5), { ...air, wind: [4, 0] }, Array<number>(5).fill(-0.2))).toBeCloseTo(1);
  });
  it('stops lift at 36 km/h of wind or 44 km/h of gusts before display rounding', () => {
    const inWind = (wind: number, gust: number) =>
      climbOn(face(0.5), { ...air, wind: [kmh(wind), 0], gust: kmh(gust) });
    expect(inWind(32, 42)).toBeGreaterThan(2);
    expect(inWind(35.99, 43.99)).toBeGreaterThan(2);
    expect(inWind(36, 40)).toBe(0);
    expect(inWind(36.01, 40)).toBe(0);
    expect(inWind(25, 44)).toBe(0);
    expect(inWind(25, 44.01)).toBe(0);
  });
  it('needs a gust below the wind cutoff and none once wind alone rules out lift', () => {
    const withoutGust = (speed: number) => climbOn(face(0.5), { ...air, wind: [kmh(speed), 0], gust: null });
    expect(withoutGust(35.99)).toBeUndefined();
    expect(withoutGust(36)).toBe(0);
  });
  it('is zero if stable air flows around the hill, in light wind only', () => {
    const climbIn = (stability: number | null, wind: number) =>
      climbOn(face(0.5), { wind: [wind, 0], gust: 9, stability });
    const inAir = (stability: number, wind: number) => climbIn(stability, wind)! > 0;
    expect([inAir(STABLE_SLIGHT, 5.7), inAir(STABLE_SLIGHT, 5.8)]).toEqual([false, true]);
    expect([inAir(STABLE_STRONG, 8.1), inAir(STABLE_STRONG, 8.2)]).toEqual([false, true]);
    expect([inAir(STABLE_NONE, 3), inAir(STABLE_UNKNOWN, 3)]).toEqual([true, true]);
    /* a gap in the tile: not known where some stability would block the wind */
    expect([climbIn(null, 8.1), climbIn(null, 8.2)]).toEqual([undefined, climbIn(STABLE_NONE, 8.2)]);
  });
  it('is null at cliffs and undefined without slope, gusts, or ground upwind', () => {
    expect(climbOn(face(0.7, { north: 0.6 }), air)).toBeNull();
    expect(climbOn(face(0.5), { ...air, gust: null })).toBeUndefined();
    expect(climbOn(face(0.5), air, [0, 0, NaN])).toBeUndefined();
    expect(climbAt({ at: () => null, rise: () => 0 }, (X + 0.5) * WIDE, (Y + 0.5) * WIDE, air)).toBeUndefined();
  });
});

/* two tiles side by side: slopes in the left one, flat land in the right one */
const BOX: Box = [(X + 0.2) * WIDE, (Y + 0.2) * WIDE, (X + 1.8) * WIDE, (Y + 0.8) * WIDE];
const INDEX = ridgeIndex(
  (_x, y) => y > 100,
  (x, y) => x === X && y > 100
);
const SLOPES = ridgeTile(X, Y, column => face(column < SIDE / 2 ? 0.5 : -0.25, { relief: 414, steep: 0.2 }));
type Files = Readonly<Record<string, Uint8Array<ArrayBuffer>>>;
const FILES: Files = { manifest: INDEX, [`10/${X}/${Y}`]: SLOPES };
function slopesFrom(files: Files) {
  const requests = new RequestCache();
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    const [, name] = /\/v1\/terrain\/ridge\/ridge-v2-[^/]+\/(.+)$/.exec(String(url)) ?? [];
    return name && files[name] ? new Response(files[name]) : new Response(null, { status: 404 });
  });
  return { slopesOver: createSlopes({ requests, base: 'https://api.test', fetchImpl }), fetchImpl, requests };
}

describe('slopes of a view', () => {
  /** Reads a view until everything has loaded. */
  const settled = ({ slopesOver }: ReturnType<typeof slopesFrom>, box: Box): Promise<Reading<Slopes>> =>
    until(() => {
      const answer = slopesOver(box);
      expect(lackOf(answer)?.state).not.toBe('loading');
      return answer;
    });
  it('are read at every place and requested once', async () => {
    const land = slopesFrom(FILES);
    expect(land.slopesOver(BOX)).toBe(LOADING);
    const slopes = valueOf(await settled(land, BOX))!;
    const place = (share: number) => slopes.at((X + share) * WIDE, (Y + 0.5) * WIDE);
    expect([place(0.49), place(0.51), place(1.5)]).toEqual([
      { east: 0.5, north: 0, relief: 414, steep: 51 / 255 },
      { east: -0.25, north: 0, relief: 414, steep: 51 / 255 },
      'flat'
    ]);
    expect([place(-0.1), land.fetchImpl.mock.calls.length]).toEqual([null, 2]);
    expect(valueOf(land.slopesOver(BOX))).toBe(slopes);
  });
  it('keeps up to three tile blocks cached at once without remaking them', async () => {
    const land = slopesFrom(FILES);
    const west: Box = [BOX[0] - WIDE, BOX[1], BOX[2], BOX[3]];
    const south: Box = [BOX[0], BOX[1], BOX[2], BOX[3] + WIDE];
    const [a, b, c] = await Promise.all([BOX, west, south].map(box => settled(land, box).then(valueOf)));
    expect([BOX, west, south].map(box => valueOf(land.slopesOver(box)))).toEqual([a, b, c]);
    expect([BOX, west, south].map(box => valueOf(land.slopesOver(box)))).toEqual([a, b, c]);
  });
  it('have gaps for tiles that are missing or outside of the data', async () => {
    const land = slopesFrom({ manifest: INDEX });
    const answer = await settled(land, BOX);
    const place = (x: number, y: number) => valueOf(answer)!.at(x * WIDE, y * WIDE);
    expect([place(X + 0.5, Y + 0.5), place(X + 1.5, Y + 0.5), lackOf(answer)]).toEqual([null, 'flat', blank('failed')]);
    const polar: Box = [X * WIDE, 40.2 * WIDE, (X + 0.5) * WIDE, 40.8 * WIDE];
    expect(valueOf(land.slopesOver(polar))!.at((X + 0.2) * WIDE, 40.5 * WIDE)).toBeNull();
  });
  it('are not loaded for a view that is too large, or from an API without the files', async () => {
    const wide: Box = [X * WIDE, Y * WIDE, (X + 6) * WIDE, (Y + 6) * WIDE];
    expect(await settled(slopesFrom(FILES), wide)).toEqual(blank('outside'));
    expect(await settled(slopesFrom({}), BOX)).toEqual(blank('failed'));
  });
  it('cancels discarded non-OK response bodies', async () => {
    let cancelled = 0;
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              cancelled++;
            }
          }),
          { status: 404 }
        )
    );
    const slopesOver = createSlopes({ requests: new RequestCache(), base: 'https://api.test', fetchImpl });
    await until(() => expect(slopesOver(BOX)).toEqual(blank('failed')));
    expect(cancelled).toBe(1);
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
  const slopesEverywhere = (one: ReturnType<Slopes['at']>, rest?: ReturnType<typeof blank>): Reading<Slopes> =>
    ready({ at: () => one, rise: () => 0 }, rest);
  /** The layer in the middle of the view, over one slope, in a wind that doubles between 10 and 100 m. */
  const layer = async (
    options: Parameters<typeof mapSourceWith>[0] = {},
    land: Reading<Slopes> = slopesEverywhere(face(0.5))
  ) => {
    const wind = (height: unknown): Wind => (height === 'surface' ? [4, 0] : [8, 0]);
    const { maps, held } = mapSourceWith({ wind, layers: GUSTY, at: NOON, ...options });
    const answer = await answerOf(() => ridgeAt(maps, () => land, 0, BOX, { model: null }));
    return { answer, held, climb: valueOf(answer)?.at((X + 0.5) * WIDE, (Y + 0.5) * WIDE) };
  };
  it('uses the wind at 50 m, interpolated between 10 and 100 m', async () => {
    expect((await layer()).climb).toBeCloseTo((4 + 4 * 0.699) * 0.5 - 1, 3);
  });
  it('reads the ground upwind of the view', async () => {
    const boxes: Box[] = [];
    const { maps } = mapSourceWith({ wind: () => [8, -5], layers: GUSTY, at: NOON });
    const slopesOver = (box: Box): Reading<Slopes> => {
      boxes.push(box);
      return slopesEverywhere(face(0.5));
    };
    await answerOf(() => ridgeAt(maps, slopesOver, 0, BOX, { model: null }));
    const [west, north, east, south] = boxes.at(-1)!;
    expect([west < BOX[0] - 100, north < BOX[1] - 100, east, south]).toEqual([true, true, BOX[2], BOX[3]]);
  });
  it('uses the cloud base for the stability of the air', async () => {
    const stable = evenly(2000, STABLE_STRONG << STABLE_SHIFT);
    expect((await layer({ layers: { ...GUSTY, 'surface-lcl-msl': stable } })).climb).toBe(0);
    const holed = { ...stable, flags: stable.flags.map(() => STATUS_UNAVAILABLE) };
    expect((await layer({ layers: { ...GUSTY, 'surface-lcl-msl': holed } })).climb).toBeUndefined();
  });
  it('is zero on flat land and at night, null on cliffs, and undefined without data', async () => {
    const over = async (at: number, land: ReturnType<Slopes['at']>) =>
      (await layer({ at }, slopesEverywhere(land))).climb;
    expect([
      await over(NOON, 'flat'),
      await over(NIGHT, face(0.5)),
      await over(NOON, face(0.7, { north: 0.6 })),
      await over(NOON, null)
    ]).toEqual([0, 0, null, undefined]);
    expect((await layer({ wind: () => null })).climb).toBeUndefined();
  });
  it('evaluates darkness per point when the viewport straddles twilight', async () => {
    const west = xy(47, 6.5);
    const east = xy(47, 15.5);
    const mid = xy(47, 11);
    const wideBox: Box = [west[0], xy(48, 6.5)[1], east[0], xy(46, 15.5)[1]];
    /* 18:50 UTC (middle lit) and 19:05 UTC (middle dark): west stays lit while east is already dark */
    for (const [at, midDark] of [
      [Date.UTC(2026, 7, 13, 18, 50), false],
      [Date.UTC(2026, 7, 13, 19, 5), true]
    ] as const) {
      expect([isDark(latLon(west), at), isDark(latLon(mid), at), isDark(latLon(east), at)]).toEqual([
        false,
        midDark,
        true
      ]);
      const wind = (height: unknown): Wind => (height === 'surface' ? [4, 0] : [8, 0]);
      const { maps } = mapSourceWith({ wind, layers: GUSTY, at });
      const answer = await answerOf(() =>
        ridgeAt(maps, () => slopesEverywhere(face(0.5)), 0, wideBox, { model: null })
      );
      const field = valueOf(answer)!;
      expect(field.at(...west)!).toBeGreaterThan(0);
      expect(field.at(...east)).toBe(0);
    }
  });
  it('catches a dark southern midpoint on high-latitude solar-midnight convexity', async () => {
    const at = Date.UTC(2026, 5, 20, 23, 30);
    const [x0, y0] = xy(61.35, 2);
    const [x1, y1] = xy(60.55, 14);
    const norwayBox: Box = [x0, y0, x1, y1];
    const southMid = xy(60.55, 8);
    expect(isDark(latLon(southMid), at)).toBe(true);
    const wind = (height: unknown): Wind => (height === 'surface' ? [4, 0] : [8, 0]);
    const { maps } = mapSourceWith({ wind, layers: GUSTY, at });
    const answer = await answerOf(() =>
      ridgeAt(maps, () => slopesEverywhere(face(0.5)), 0, norwayBox, { model: null })
    );
    expect(valueOf(answer)!.at(...southMid)).toBe(0);
  });
  it('waits for the slopes and reports missing parts', async () => {
    expect((await layer({}, LOADING)).answer).toEqual(LOADING);
    expect((await layer({}, blank('outside'))).answer).toEqual(blank('outside'));
    expect(lackOf((await layer({}, slopesEverywhere(null, blank('failed')))).answer)).toEqual(blank('failed'));
  });
  it('is blank without gusts or winds, and releases its memory', async () => {
    const [calm, still] = [await layer({ layers: {} }), await layer({ state: 'unavailable' })];
    expect([calm.answer, calm.held, still.answer, still.held]).toEqual([
      unserved('layer'),
      /* short-circuits before loadAir when wind-gust-10m is absent from the manifest */
      { taken: 0, back: 0 },
      blank('failed'),
      { taken: 2, back: 2 }
    ]);
  });
  it('keeps the same Field until inputs change, and makes a new one when a terrain tile arrives', async () => {
    vi.useRealTimers();
    const files: Record<string, Uint8Array<ArrayBuffer>> = {
      manifest: INDEX,
      [`10/${X}/${Y - 1}`]: ridgeTile(X, Y - 1, () => face(0.5))
    };
    const { slopesOver, requests } = slopesFrom(files);
    const wind = (height: unknown): Wind => (height === 'surface' ? [4, 0] : [8, 0]);
    const { maps } = mapSourceWith({ wind, layers: GUSTY, at: NOON });
    const ask = () => ridgeAt(maps, slopesOver, 0, BOX, { model: null });
    const first = await until(() => {
      const answer = ask();
      expect(answer.state).toBe('ready');
      expect(lackOf(answer)?.state).not.toBe('loading');
      return valueOf(answer)!;
    });
    expect(valueOf(ask())).toBe(first);
    expect(first.at((X + 0.4) * WIDE, (Y + 0.5) * WIDE)).toBeUndefined();

    /* once the missing terrain tile arrives on retry, a new Field replaces the gap */
    files[`10/${X}/${Y}`] = SLOPES;
    requests.retry();
    const after = await until(() => {
      const answer = ask();
      expect(answer.state).toBe('ready');
      expect(lackOf(answer)).toBeNull();
      return valueOf(answer)!;
    });
    expect(after).not.toBe(first);
    expect(valueOf(ask())).toBe(after);
    expect(after.at((X + 0.4) * WIDE, (Y + 0.5) * WIDE)).toBeGreaterThan(0);
  });
  it('keeps the same Field when only the missing-part status changes', async () => {
    const wind = (height: unknown): Wind => (height === 'surface' ? [4, 0] : [8, 0]);
    const { maps } = mapSourceWith({ wind, layers: GUSTY, at: NOON });
    const slopes: Slopes = { at: () => face(0.5), rise: () => 0 };
    let rest: ReturnType<typeof blank> | undefined = blank('failed');
    const slopesOver = () => ready(slopes, rest);
    const first = await answerOf(() => ridgeAt(maps, slopesOver, 0, BOX, { model: null }));
    rest = undefined;
    const second = ridgeAt(maps, slopesOver, 0, BOX, { model: null });
    expect(valueOf(second)).toBe(valueOf(first));
    expect([lackOf(first), lackOf(second)]).toEqual([blank('failed'), null]);
  });
  it('keeps both Fields when alternating between two hours with distinct upwind tile blocks', async () => {
    vi.useRealTimers();
    const { slopesOver } = slopesFrom(FILES);
    const HOUR_MS = 3_600_000;
    let currentMs = 0;
    const { maps: base } = mapSourceWith({
      wind: () => (currentMs === 0 ? [8, 0] : [-8, 0]),
      layers: GUSTY,
      at: NOON
    });
    const maps: typeof base = {
      ...base,
      viewAt(box, ms, choice, id) {
        currentMs = ms;
        const seen = base.viewAt(box, ms, choice, id);
        return seen.state === 'ready'
          ? ready({ ...seen.value, frame: { ...seen.value.frame, name: `h-${ms}`, at: NOON + ms } })
          : seen;
      }
    };
    const ask = (ms: number) => ridgeAt(maps, slopesOver, ms, BOX, { model: null });
    const settledField = (ms: number) =>
      until(() => {
        const answer = ask(ms);
        expect(answer.state).toBe('ready');
        expect(lackOf(answer)?.state).not.toBe('loading');
        return valueOf(answer)!;
      });
    const hour0 = await settledField(0);
    const hour1 = await settledField(HOUR_MS);
    expect(hour0).not.toBe(hour1);
    expect(valueOf(ask(0))).toBe(hour0);
    expect(valueOf(ask(HOUR_MS))).toBe(hour1);
  });
  it('returns a different Field when daylight changes within the same forecast frame', async () => {
    const { maps: base } = mapSourceWith({
      wind: (height: unknown): Wind => (height === 'surface' ? [4, 0] : [8, 0]),
      layers: GUSTY,
      at: NOON
    });
    const maps: typeof base = {
      ...base,
      viewAt(box, ms, choice, id) {
        const seen = base.viewAt(box, ms, choice, id);
        return seen.state === 'ready' ? ready({ ...seen.value, frame: { ...seen.value.frame, at: ms } }) : seen;
      }
    };
    const slopes = slopesEverywhere(face(0.5));
    const day = await answerOf(() => ridgeAt(maps, () => slopes, NOON, BOX, { model: null }));
    const night = ridgeAt(maps, () => slopes, NIGHT, BOX, { model: null });
    const point: readonly [number, number] = [(X + 0.5) * WIDE, (Y + 0.5) * WIDE];
    expect(valueOf(night)).not.toBe(valueOf(day));
    expect(valueOf(day)!.at(...point)).toBeGreaterThan(0);
    expect(valueOf(night)!.at(...point)).toBe(0);
  });
});
