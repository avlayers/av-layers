// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { reset } from '../src/core/state.ts';
import { launchesInView } from '../src/map/scene.tsx';
import { inSight } from '../src/map/camera.ts';
import { rests } from '../src/shell/pane.ts';
import { faults, KEPT, NOON, openPhone, S, SCREENS } from './phone.ts';

/** A phone held sideways: the pane slides in beside the map. */
const phone = await openPhone({ w: 844, h: 390 });
const complaints = vi.spyOn(console, 'error');
afterEach(() => {
  expect(complaints).not.toHaveBeenCalled();
});
const walk = async (acts: readonly string[]): Promise<void> => {
  reset({ t: NOON, routes: KEPT });
  await phone.settle();
  await phone.go(...acts);
};

it('keeps the open launch in sight, in what the pane leaves of the map', async () => {
  await walk([]);
  expect([phone.root.querySelector('.app')!.hasAttribute('data-low'), rests()[1]]).toEqual([true, 0]);
  const last = [...launchesInView()].sort((a, b) => b.spot.at[0] - a.spot.at[0])[0]!.spot;
  await phone.go(`open:${last.id}`, 'page:sky');
  await vi.waitFor(() => {
    expect(inSight(last.at)).toBe(true);
  });
  expect(rests()[1]).toBe(405);
  await phone.go('lower', 'lower');
  expect([S.pane, rests()[1]]).toEqual([null, 0]);
});
it.each(Object.entries(SCREENS).filter(([, acts]) => !acts.some(one => one.startsWith('show:'))))(
  'has a name for every button and a meaning for every tap: %s',
  async (_name, acts) => {
    await walk(acts);
    expect(faults(phone.root)).toEqual([]);
  }
);
