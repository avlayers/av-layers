import { expect, it } from 'vitest';
import { flyRoute, step, xy, type Pos } from '@av/pilot';
import { noon } from '../../../../packages/pilot/test/noon.ts';
import { country, GROUND, options, over } from '../../../../packages/pilot/test/routes.ts';
import { routeProfile } from './profile.ts';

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
it('has an outline as the mark of a stretch that is unsure', () => {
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
