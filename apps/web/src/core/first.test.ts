import { clockAt, type Feed } from '@av/feed';
import { latLon } from '@av/pilot';
import { beforeEach, expect, it } from 'vitest';
import { firstHour, firstPlace } from './first.ts';
import { reset, S } from './state.ts';
import { connect, middle } from './world.ts';

beforeEach(() => {
  reset();
});
/** Opens the app when a clock in Austria shows this. */
const at = (utc: string, first = false): number => {
  firstPlace('Europe/Vienna');
  connect({ subscribe: () => () => {}, clock: () => clockAt('Europe/Vienna', Date.parse(utc)) } as unknown as Feed);
  return firstHour(first);
};

it('opens over mountains the pilot may know, or far away over his longitude', () => {
  firstPlace('America/Denver');
  expect([middle().lat, middle().lon, S.map.k]).toEqual([
    expect.closeTo(39.75, 6),
    expect.closeTo(-105.25, 6),
    expect.closeTo((512 * 2 ** 9) / 368_640, 6)
  ]);
  firstPlace('Africa/Nairobi', -180);
  expect([latLon([S.map.x, S.map.y]).lon, S.map.k < 0.02]).toEqual([expect.closeTo(45, 6), true]);
});
it('opens now', () => {
  expect([at('2026-08-13T08:20Z'), at('2026-08-13T15:59Z'), at('2026-08-13T01:00Z')]).toEqual([10, 17, 6]);
});
it('opens tomorrow once the light is gone', () => {
  expect([at('2026-08-13T19:00Z'), at('2026-12-24T15:40Z'), at('2026-12-24T14:20Z')]).toEqual([37, 37, 15]);
});
it('shows a first visitor the middle of the day', () => {
  expect([at('2026-08-13T06:00Z', true), at('2026-08-13T13:00Z', true), at('2026-08-13T17:00Z', true)]).toEqual([
    13, 15, 37
  ]);
});
