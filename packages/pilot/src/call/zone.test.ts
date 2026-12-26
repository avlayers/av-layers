import { expect, it } from 'vitest';
import { inWords } from '../../test/noon.ts';
import { ground, KREUZJOCH, sea, square, zoneOn } from '../../test/zones.ts';
import type { AirZone } from '../airspace.ts';
import { settle } from './judge.ts';
import { reachCheck } from './zone.ts';

/** A zone from 3,000 m over ground at 1,000 m, for a pilot in lift up to `top`. */
const say = (top: number | null | undefined, change: Partial<AirZone> = {}): string => {
  const zone = zoneOn(square(KREUZJOCH, 1), { floor: sea(3000), ceiling: sea(5000), ...change });
  return inWords(settle([reachCheck(zone, [1000, 1100], top)]));
};
it('counts from 100 m above the lift, whatever its kind', () => {
  expect([2900, 2901].map(top => say(top))).toEqual(['ok', 'care airspace']);
  expect([2900, 2901].map(top => say(top, { kind: 'nogo' }))).toEqual(['ok', 'no airspace']);
  expect(say(4000, { kind: 'notice' })).toBe('ok');
  expect([say(null), say(undefined)]).toEqual(['ok', 'unknown missing']);
});
it('counts at the ground without any lift', () => {
  expect(say(null, { floor: ground(0) })).toBe('care airspace');
  expect(say(undefined, { floor: sea(1050), kind: 'nogo' })).toBe('no airspace');
});
