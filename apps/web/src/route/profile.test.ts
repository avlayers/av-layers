import { expect, it } from 'vitest';
import { flyRoute, step, xy, type Pos } from '@av/pilot';
import type { Hour } from '@av/air';
import { noon } from '../../../../packages/pilot/test/noon.ts';
import { country, GROUND, lift, options, over } from '../../../../packages/pilot/test/routes.ts';
import { drawingText } from '@av/sky/svg';
import { metresUnder, routeProfile } from './profile.ts';

const W = 390;
it('has the weather at its place, also between legs of different lengths', () => {
  const START = xy(47.1, 11.3);
  const points = [0, 1000, 2000, 3000, 20_000].map((metres): Pos => step(START, 90, metres));
  /* rain over the three short legs */
  const [rainEnds] = points[3]!;
  const [dry, wet] = [over(), over(noon({ rain: 2 }))];
  const flown = flyRoute(
    points,
    13,
    options,
    country(([x]) => (x < rainEnds ? wet : dry))
  );
  const svg = drawingText(routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W).art);
  const [, left, width] = /class="warning" data-verdict="no" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/.exec(svg)!;
  expect(metresUnder(Number(left) + Number(width), W, flown.metres) / 1000).toBeCloseTo(3, 1);
});
it('has the climb rate by height, in the bands of the windgram', () => {
  const START = xy(47.1, 11.3);
  const points = [START, step(START, 90, 30_000)];
  const bandsAt = (climb: number): readonly string[] => {
    const flown = flyRoute(
      points,
      13,
      options,
      country(() => over(noon({ lift: { ...noon().lift, climb } })))
    );
    const svg = drawingText(routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W).art);
    return [...svg.matchAll(/class="climb-band" data-lift="(\d)"/g)].map(([, band]) => band!);
  };
  expect([bandsAt(0.5), bandsAt(2.4)]).toEqual([['1'], ['1', '2', '3']]);
});
it('has an outline as the mark of an incomplete stretch', () => {
  const START = xy(47.1, 11.3);
  const points = [START, step(START, 90, 30_000)];
  const markOf = (rough: Hour['rough']): string => {
    const weak = noon({ speed: 0, rough, lift: { ...noon().lift, climb: 0.4 } });
    const flown = flyRoute(
      points,
      13,
      options,
      country(() => over(weak))
    );
    return /<svg[^>]*class="mark"[^>]*>/.exec(
      drawingText(routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W).art)
    )![0];
  };
  expect(([null, 'outlook'] as const).map(rough => markOf(rough).includes('data-soft'))).toEqual([false, true]);
});
it('is hatched where there is no forecast, without the line of a flight', () => {
  const START = xy(47.1, 11.3);
  const points = [START, step(START, 90, 30_000)];
  const middle = (points[0]![0] + points[1]![0]) / 2;
  const partsOf = (isKnown: (east: number) => boolean): readonly number[] => {
    const flown = flyRoute(
      points,
      13,
      options,
      country(([east]) => (isKnown(east) ? over() : null))
    );
    const svg = drawingText(routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W).art);
    return ['class="route-line"', 'fill="url(#route-blank', 'data-hold="No data"'].map(
      part => svg.split(part).length - 1
    );
  };
  expect(partsOf(() => true)).toEqual([1, 0, 0]);
  expect(partsOf(east => east < middle)).toEqual([1, 1, 1]);
  expect(partsOf(() => false)).toEqual([0, 1, 1]);
});
it('has the wing where it was moved to, on the ground without a forecast', () => {
  const START = xy(47.1, 11.3);
  const points = [START, step(START, 90, 30_000)];
  const middle = (points[0]![0] + points[1]![0]) / 2;
  const flown = flyRoute(
    points,
    13,
    options,
    country(([east]) => (east < middle ? over() : null))
  );
  const wingAt = (along: number | null): readonly number[] => {
    const svg = drawingText(routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W).wing(along));
    const [, x, y] = /translate\(([\d.]+) ([\d.]+)\) rotate\(6\)"><g class="wing"/.exec(svg) ?? [];
    return [Number(x), Number(y)];
  };
  const [aloft, below] = [wingAt(0.2 * flown.metres), wingAt(0.8 * flown.metres)];
  expect([aloft, below].map(([x]) => metresUnder(x!, W, 1))).toEqual([expect.closeTo(0.2, 2), expect.closeTo(0.8, 2)]);
  expect(below[1]! - aloft[1]!).toBeGreaterThan(20);
});
it('has the wind at several heights above the ground if the picture is high', () => {
  const START = xy(47.1, 11.3);
  const points = [START, step(START, 90, 30_000)];
  /* it grows with the height, and there is none beyond the middle */
  const middle = (points[0]![0] + points[1]![0]) / 2;
  const flown = flyRoute(
    points,
    13,
    options,
    country(([east]) => (east < middle ? over(noon({ speed: 20 })) : null))
  );
  const feet = (h?: number): readonly (readonly number[])[] => {
    const svg = drawingText(routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W, h).art);
    return [...svg.matchAll(/translate\(([\d.]+) ([\d.]+)\) rotate\([\d.-]+\)"><path class="barb halo"/g)].map(
      ([, x, y]) => [Number(x), Number(y)]
    );
  };
  const drawn = feet(220);
  expect(new Set(drawn.map(([, y]) => y)).size).toBeGreaterThan(2);
  expect(Math.max(...drawn.map(([x]) => metresUnder(x!, W, 1)))).toBeLessThan(0.5);
  expect(feet()).toEqual([]);
});
it('holds its ground and flight line in high mountains without lift', () => {
  const START = xy(34.2, 77.6);
  const points = [START, step(START, 90, 30_000)];
  /* from 3,450 m at the start to 4,300 m at the end */
  const groundAt = ([east]: Pos): number => 3450 + (850 * (east - START[0])) / (points[1]![0] - START[0]);
  const flown = flyRoute(points, 13, options, country(over(lift(null, null)), groundAt));
  const svg = drawingText(routeProfile(flown, { points, relief: { at: (...at) => groundAt(at) }, zones: [] }, W).art);
  const h = Number(/height="([\d.]+)"/.exec(svg)![1]);
  /* the points in the picture: the ground closes below it, left of x = 0 */
  const ys = [...svg.matchAll(/class="(?:ground|route-line)" d="([^"]+)"/g)].flatMap(([, d]) =>
    [...d!.matchAll(/[ML]([\d.]+) (-?[\d.]+)/g)].map(([, , y]) => Number(y))
  );
  expect(ys.length).toBeGreaterThan(100);
  expect(ys.filter(y => y < 0 || y > h)).toEqual([]);
});
