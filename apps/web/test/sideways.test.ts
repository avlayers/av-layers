// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { leastBy } from '@av/sky/math';
import { S } from '../src/core/state.ts';
import { inSight } from '../src/map/camera.ts';
import { launchesInView } from '../src/map/launches.ts';
import { rests } from '../src/parts/pane/index.ts';
import { eventually, openPhone, quietly } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
/** A phone held sideways: the pane slides in beside the map. */
const phone = await openPhone({ w: 844, h: 390 });
const beside = (): number => rests()[1];

it('keeps the open launch in sight, in what the pane leaves of the map', async () => {
  await phone.walk([]);
  expect(phone.root.querySelector('.app')!.hasAttribute('data-landscape')).toBe(true);
  expect(beside()).toBe(0);
  const { spot: eastmost } = leastBy(launchesInView(), ({ spot }) => -spot.at[0])!;
  await phone.go(`open:${eastmost.id}`, 'page:sky');
  await eventually(() => {
    expect(inSight(eastmost.at)).toBe(true);
  });
  expect(beside()).toBe(405);
  await phone.go('lower', 'lower');
  expect([S.pane, beside()]).toEqual([null, 0]);
});
const overTheMap = Object.entries(SCREENS).filter(([, acts]) => !acts.some(act => act.startsWith('show:')));
it.each(overTheMap)('has a name for every button and a meaning for every tap: %s', async (_name, acts) => {
  expect(await phone.walk(acts)).toEqual([]);
});
