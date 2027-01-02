import { describe, expect, it } from 'vitest';
import { airWith, hill, hour } from '../../../../air/test/make.ts';
import { paintClouds, paintDay } from '../../index.ts';
import { read, readDay, type Air, type Hour } from '@av/air';
import type { Frame } from './index.ts';

/** 20 px per hour, and 20 m per px. */
const FRAME: Frame = {
  ...{ id: 's', x: t => t * 20, y: z => 270 - z / 20, from: 5.5, to: 20.5 },
  ...{ lo: 600, hi: 5000, floor: 240, detail: 'full', strain: () => 0 }
};
const paint = (hours: readonly Hour[]): string => paintDay(readDay(hours), hill(600), FRAME);
/** The bodies of the clouds: their outlines as points, and their looks from hour to hour. */
function bodiesIn(svg: string) {
  return [...svg.matchAll(/id="([^"]+)"[^>]*>((?:<stop class="cloud-hour"[^>]*>)+)/g)].map(([, id, stops]) => {
    const [, d] = new RegExp(`class="cloud-body" fill="url\\(#${id}\\)"[^>]* d="([^"]+)"`).exec(svg)!;
    const ends = [...d!.matchAll(/([\d.-]+) ([\d.-]+)(?=[A-Z])/g)].map(([, x, y]) => [Number(x), Number(y)] as const);
    const looks = [...stops!.matchAll(/data-look="(\w+)"/g)].map(([, look]) => look);
    return { ends, looks: looks.filter((look, i) => look !== looks[i - 1]) };
  });
}
/** Hours with these clouds between a base and a top, from 11 on. */
type Kind = 'cumulus' | 'spread';
const DRY = airWith([]);
const heaped = (clouds: readonly (readonly [base: number, top: number, kind?: Kind] | null)[]): Hour[] =>
  clouds.map((cloud, i) => {
    const [base, cloudTop, kind = 'cumulus'] = cloud ?? [null, null, 'none' as const];
    return hour(11 + i, { levels: DRY, lift: { top: base ?? 2000, climb: 2, base, cloudTop, clouds: kind } });
  });
const layered = (h: number, [lo, hi]: readonly [number, number], cover: number): Hour =>
  hour(h, {
    levels: airWith([[lo, hi]]),
    cover: { all: cover, low: cover, mid: 0, high: 0 },
    lift: { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' }
  });

describe('clouds of neighbouring hours', () => {
  it('are one body on the base of each hour, up to the greatest top', () => {
    const [body, ...others] = bodiesIn(
      paint(
        heaped([
          [1800, 2400],
          [2000, 3000],
          [2100, 3200],
          [2050, 2600]
        ])
      )
    );
    expect(others).toEqual([]);
    const { ends, looks } = body!;
    expect(looks).toEqual(['white']);
    /* 220 to 280 px are the hours from 11 to 14, with half an hour on both sides */
    expect([Math.min(...ends.map(([x]) => x)), Math.max(...ends.map(([x]) => x))]).toEqual([210, 290]);
    for (const [i, base] of [1800, 2000, 2100, 2050].entries())
      expect(ends).toContainEqual([220 + i * 20, 270 - base / 20]);
    const highest = Math.min(...ends.map(([, y]) => y));
    expect(highest).toBeGreaterThanOrEqual(270 - 3200 / 20);
    expect(highest).toBeLessThan(270 - 3200 / 20 + 8);
  });
  it('are several bodies with an hour without cloud between them, or without a common height', () => {
    expect(bodiesIn(paint(heaped([[1800, 2400], null, [1900, 2500]])))).toHaveLength(2);
    expect(
      bodiesIn(
        paint(
          heaped([
            [1500, 1700],
            [1800, 2100]
          ])
        )
      )
    ).toHaveLength(2);
  });
  it('stay one body where cumulus spread into a layer, and change their look half way', () => {
    const hours = [
      ...heaped([
        [1800, 2300],
        [1800, 2300, 'spread']
      ]),
      layered(13, [1800, 2300], 0.95),
      layered(14, [1800, 2300], 0.6)
    ];
    const [body, ...others] = bodiesIn(paint(hours));
    expect(others).toEqual([]);
    expect(body!.looks).toEqual(['white', 'grey', 'broken']);
  });
});
it('clouds along a line are joined from place to place, with a gap where there is no forecast', () => {
  const cloudy = heaped([
    [1800, 2400],
    [1900, 2500],
    [1900, 2500],
    [2000, 2600]
  ]).map(read);
  const { id, y, lo, hi, floor, detail } = FRAME;
  const row = (airs: readonly (Air | null)[]) =>
    bodiesIn(
      paintClouds(
        airs.map((air, i) => ({ x: 50 + i * 100, air })),
        { ...{ id, y, lo, hi, floor, detail }, left: 0, right: 400 }
      )
    );
  const spans = (airs: readonly (Air | null)[]) =>
    row(airs).map(({ ends }) => [Math.min(...ends.map(([x]) => x)), Math.max(...ends.map(([x]) => x))]);
  expect(spans(cloudy)).toEqual([[0, 400]]);
  expect(spans(cloudy.map((air, i) => (i === 1 ? null : air)))).toEqual([
    [0, 100],
    [200, 400]
  ]);
  expect(row([null, null])).toEqual([]);
});
it('ice clouds are streaks', () => {
  const icy = hour(12, { ...layered(12, [8000, 8600], 0), cover: { all: 0.7, low: 0, mid: 0, high: 0.7 } });
  const svg = paintDay(readDay([icy]), hill(600), { ...FRAME, hi: 9000, y: z => 500 - z / 20, floor: 470 });
  expect([bodiesIn(svg), svg.includes('class="cirrus"')]).toEqual([[], true]);
});
it('a storm in a shallow cloud makes it dark, and in a deep one makes a tower', () => {
  const storm = (cloudTop: number): string =>
    paint(
      heaped([
        [1800, 2300],
        [1800, cloudTop]
      ]).map((one, i) => ({ ...one, storm: i ? 2 : 0 }) as Hour)
    );
  const [shallow, deep] = [storm(2300), storm(8000)];
  expect(bodiesIn(shallow).map(({ looks }) => looks)).toEqual([['white', 'dark']]);
  expect(bodiesIn(deep).map(({ looks }) => looks)).toEqual([['white']]);
  expect(
    [shallow, deep].map(svg => [svg.match(/class="storm-cloud"/g)?.length ?? 0, svg.includes('class="bolt"')])
  ).toEqual([
    [0, true],
    [1, true]
  ]);
});
it('no cloud covers the temperatures', () => {
  const isotherms = [{ level: 5, text: '5°' }];
  const svg = paintDay(
    readDay(
      heaped([
        [1800, 2400],
        [1800, 2400]
      ])
    ),
    hill(600),
    { ...FRAME, isotherms }
  );
  expect(svg.lastIndexOf('5°')).toBeGreaterThan(svg.lastIndexOf('cloud-'));
});

it('draws a tower whose base is below sea level', () => {
  const lift = { top: -50, climb: 3, base: -50, cloudTop: 9000, clouds: 'cumulus' } as const;
  const hours = [12, 13, 14].map(h => hour(h, { ground: -400, levels: airWith([[-50, 9000]]), lift }));
  const svg = paintDay(readDay(hours), hill(-400), { ...FRAME, lo: -400 });
  expect(svg).toContain('storm-cloud');
  expect(svg).not.toContain('NaN');
});
