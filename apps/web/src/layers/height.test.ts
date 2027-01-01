import { beforeEach, expect, it } from 'vitest';
import type { WindHeight } from '@av/feed';
import { S } from '@av/state/testing';
import { slope } from '../../../../packages/pilot/test/noon.ts';
import { heightBeside, turnHeights } from './height.ts';
import { positionOf } from './heightslider.ts';

const SURFACE: WindHeight = { kind: 'surface' };
const TOP: WindHeight = { kind: 'top' };
const sea = (metres: number): WindHeight => ({ kind: 'sea', metres });
const ground = (metres: number): WindHeight => ({ kind: 'ground', metres });
beforeEach(() => {
  /* without a feed the lowest altitude with wind is unknown: test/wind-height.test.ts has it */
  Object.assign(S, { above: false, map: { ...S.map, wind: false } });
});
it('steps from the surface to the top of the lift, and back', () => {
  /** The heights from one end to the other. */
  const all = (from: WindHeight, by: 1 | -1): readonly WindHeight[] => {
    const seen = [from];
    for (let next = heightBeside(from, by); next !== seen.at(-1); next = heightBeside(next, by)) seen.push(next);
    return seen;
  };
  const up = all(SURFACE, 1);
  expect([up.slice(0, 3), up.slice(-2)]).toEqual([
    [SURFACE, sea(100), sea(200)],
    [sea(5500), TOP]
  ]);
  expect(all(TOP, -1)).toEqual([...up].reverse());
  S.above = true;
  const above = all(SURFACE, 1);
  expect([above.slice(0, 2), above.slice(-2)]).toEqual([
    [SURFACE, ground(50)],
    [ground(4000), TOP]
  ]);
});
it('keeps a high MSL link altitude when stepping down or up', () => {
  expect([heightBeside(sea(5000), -1), heightBeside(sea(5000), 1)]).toEqual([sea(4900), sea(5100)]);
});
it('gives 800 to 3800 m MSL more than half of the slider travel, with every 100 m step reachable on the tall column', () => {
  const high = 236;
  const span = positionOf(sea(100), high) - positionOf(sea(5500), high);
  const usual = positionOf(sea(800), high) - positionOf(sea(3800), high);
  expect(usual / span).toBeGreaterThan(0.5);
  for (let m = 100; m < 5500; m += 100) {
    expect(positionOf(sea(m), high) - positionOf(sea(m + 100), high)).toBeGreaterThan(2);
  }
});
it('stays at the same wind over the open place when the reference changes', () => {
  Object.assign(S, { pane: 'launch', site: slope({ alt: 1000 }) });
  const turned = (height: WindHeight): WindHeight => {
    S.map.height = height;
    turnHeights();
    return S.map.height;
  };
  expect([turned(sea(2500)), turned(ground(1500))]).toEqual([ground(1500), sea(2500)]);
  expect([turned(SURFACE), turned(TOP)]).toEqual([SURFACE, TOP]);
});
it('is the same altitude after two switches, also at another place', () => {
  Object.assign(S, { pane: 'launch', site: slope({ alt: 1000 }) });
  S.map.height = sea(1700);
  turnHeights();
  const above = S.map.height;
  S.site = slope({ alt: 2200 });
  turnHeights();
  expect([above, S.map.height]).toEqual([ground(700), sea(1700)]);
});
