import { expect, it } from 'vitest';
import { flyRoute, step, xy, type Pos } from '@av/pilot';
import { noon } from '../../../../packages/pilot/test/noon.ts';
import { country, GROUND, options, over } from '../../../../packages/pilot/test/routes.ts';
import { routeProfile, routeWing } from './profile.ts';

const W = 390;
/** Free space at both ends, px. */
const EDGE = 15;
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
  const svg = routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W);
  const end = EDGE + (3000 / flown.metres) * (W - 2 * EDGE);
  const [, left, width] = /class="warning" data-verdict="no" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/.exec(svg)!;
  expect(Number(left) + Number(width)).toBeCloseTo(end, 0);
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
    const svg = routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W);
    return [...svg.matchAll(/class="climb-band" data-lift="(\d)"/g)].map(([, lift]) => lift!);
  };
  expect([bandsAt(0.5), bandsAt(2.4)]).toEqual([['1'], ['1', '2', '3']]);
});
it('has an outline as the mark of an incomplete stretch', () => {
  const START = xy(47.1, 11.3);
  const points = [START, step(START, 90, 30_000)];
  const markOf = (rough: boolean): string => {
    const weak = noon({ speed: 0, rough, lift: { ...noon().lift, climb: 0.4 } });
    const flown = flyRoute(
      points,
      13,
      options,
      country(() => over(weak))
    );
    return /<svg[^>]*class="mark"[^>]*>/.exec(
      routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W)
    )![0];
  };
  expect([false, true].map(rough => markOf(rough).includes('data-soft'))).toEqual([false, true]);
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
    const svg = routeProfile(flown, { points, relief: { at: () => GROUND }, zones: [] }, W);
    return ['class="route-line"', 'fill="url(#route-blank', 'No data'].map(part => svg.split(part).length - 1);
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
    const svg = routeWing(flown, { points, relief: { at: () => GROUND }, zones: [] }, along, W);
    const [, x, y] = /translate\(([\d.]+) ([\d.]+)\) rotate\(6\)"><g class="wing"/.exec(svg) ?? [];
    return [Number(x), Number(y)];
  };
  const [aloft, below] = [wingAt(0.2 * flown.metres), wingAt(0.8 * flown.metres)];
  expect([aloft[0], below[0]]).toEqual([0.2, 0.8].map(share => expect.closeTo(EDGE + share * (W - 2 * EDGE), 0)));
  expect(below[1]! - aloft[1]!).toBeGreaterThan(20);
});
