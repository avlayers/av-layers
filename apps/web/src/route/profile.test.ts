import { expect, it } from 'vitest';
import { flyRoute, kmh, PILOTS, step, xy, type Pos } from '@av/pilot';
import { read } from '@av/sky';
import { noon } from '../../../../packages/pilot/test/noon.ts';
import { routeProfile } from './profile.ts';

const W = 390;
/** Free space at both ends, px. */
const EDGE = 15;
it('has the weather at its place, also between legs of different lengths', () => {
  const START = xy(47.1, 11.3);
  const points = [0, 1000, 2000, 3000, 20_000].map((metres): Pos => step(START, 90, metres));
  /* rain over the three short legs */
  const [rainEnds] = points[3]!;
  const [dry, wet] = [noon(), noon({ rain: 2 })].map(hour => ({ air: read(hour), dark: false }));
  const flown = flyRoute(
    points,
    13,
    {
      ...{ speed: kmh(24), overGround: true, limits: PILOTS.xc, zones: [], hasAllZones: true },
      launch: { verdict: 'ok', reason: null, soft: false }
    },
    { groundAt: () => 1500, airAt: ([x]) => (x < rainEnds ? wet! : dry!) }
  );
  const svg = routeProfile(flown, { points, relief: { at: () => 1500 }, zones: [] }, W);
  const end = EDGE + (3000 / flown.metres) * (W - 2 * EDGE);
  const [, left, width] = /class="warning" data-verdict="no" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/.exec(svg)!;
  expect(Number(left) + Number(width)).toBeCloseTo(end, 0);
});
