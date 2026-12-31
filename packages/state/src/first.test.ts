import { beforeEach, expect, it } from 'vitest';
import { clockAt, type Feed } from '@av/feed';
import { latLon } from '@av/pilot';
import { setStartHour } from './clock.ts';
import { connect } from './feed.ts';
import { firstPlace } from './first.ts';
import { middle, reset, S } from './state.ts';

beforeEach(() => {
  reset();
});
/** Opens the app at this time in Austria. */
const at = (utc: string, first = false): number => {
  firstPlace('Europe/Vienna');
  connect({ subscribe: () => () => {}, clock: () => clockAt('Europe/Vienna', Date.parse(utc)) } as unknown as Feed);
  setStartHour(first);
  return S.t;
};

it('starts at the home region of the time zone, or at its longitude', () => {
  firstPlace('America/Denver');
  expect([middle().lat, middle().lon, S.map.k]).toEqual([
    expect.closeTo(39.75, 6),
    expect.closeTo(-105.25, 6),
    expect.closeTo((512 * 2 ** 9) / 368_640, 6)
  ]);
  firstPlace('Asia/Calcutta');
  expect([middle().lat, middle().lon]).toEqual([expect.closeTo(32.05, 6), expect.closeTo(76.7, 6)]);
  firstPlace('Africa/Nairobi', -180);
  expect([latLon([S.map.x, S.map.y]).lon, S.map.k < 0.02]).toEqual([expect.closeTo(45, 6), true]);
});
it('starts at the current hour', () => {
  expect([at('2026-08-13T08:20Z'), at('2026-08-13T15:59Z')]).toEqual([10, 17]);
});
it('starts at noon before sunrise', () => {
  expect([at('2026-08-13T01:00Z'), at('2026-12-24T05:30Z')]).toEqual([13, 13]);
});
it('starts tomorrow after dark', () => {
  expect([at('2026-08-13T19:00Z'), at('2026-12-24T15:40Z'), at('2026-12-24T14:20Z')]).toEqual([37, 37, 15]);
});
it('starts at noon on a first visit in the morning', () => {
  expect([at('2026-08-13T06:00Z', true), at('2026-08-13T13:00Z', true), at('2026-08-13T17:00Z', true)]).toEqual([
    13, 15, 37
  ]);
});
