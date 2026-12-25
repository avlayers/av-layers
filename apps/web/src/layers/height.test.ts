import { beforeEach, expect, it } from 'vitest';
import { LOWEST_WIND, type WindHeight } from '@av/feed';
import { reset, S } from '../core/state.ts';
import { heightBeside, turnHeights } from './height.ts';

const TOP: WindHeight = { kind: 'top' };
const sea = (metres: number): WindHeight => ({ kind: 'sea', metres });
const ground = (metres: number): WindHeight => ({ kind: 'ground', metres });
beforeEach(() => {
  reset();
});
it('steps from the lowest height over the ruler to the top of the lift, and back', () => {
  /** The heights from one end to the other. */
  const all = (from: WindHeight, by: 1 | -1): readonly WindHeight[] => {
    const seen = [from];
    for (let next = heightBeside(from, by); next !== seen.at(-1); next = heightBeside(next, by)) seen.push(next);
    return seen;
  };
  const up = all(LOWEST_WIND, 1);
  expect([up.slice(0, 3), up.slice(-2)]).toEqual([
    [LOWEST_WIND, sea(800), sea(900)],
    [sea(3800), TOP]
  ]);
  expect(all(TOP, -1)).toEqual([...up].reverse());
  S.above = true;
  const above = all(ground(100), 1);
  expect([above.slice(0, 2), above.slice(-2)]).toEqual([
    [ground(100), ground(150)],
    [ground(3000), TOP]
  ]);
});
it('stays at the same wind when the reference changes', () => {
  const turned = (height: WindHeight): WindHeight => {
    S.map.height = height;
    turnHeights();
    return S.map.height;
  };
  /* without an open place the ground is at 1,000 m */
  expect([turned(sea(2500)), turned(ground(1500))]).toEqual([ground(1500), sea(2500)]);
  expect([turned(LOWEST_WIND), turned(TOP)]).toEqual([LOWEST_WIND, TOP]);
});
