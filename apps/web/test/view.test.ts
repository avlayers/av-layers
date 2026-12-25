// @vitest-environment happy-dom
/** What the map keeps in view while a pane is open, and until when. */
import { afterEach, expect, it } from 'vitest';
import { LOADING } from '@av/feed';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { inSight } from '../src/map/camera.ts';
import { barHeight } from '../src/parts/pane/index.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed } = phone;
const groundless = changed(feed, { relief: () => LOADING });
afterEach(() => {
  connect(feed);
});
const view = (): readonly number[] => [S.map.x, S.map.y, S.map.k];
/** A glide from Elfer without any ground yet; the camera jumps, so a test sees where it goes. */
async function openGlide(): Promise<void> {
  await phone.walk(['open:elfer']);
  S.still = true;
  await phone.settle();
  connect(groundless);
  await phone.go('glide');
}

it('shows how far a glide goes as soon as the ground is known, however late', async () => {
  await openGlide();
  const before = view();
  await phone.settle();
  expect(view()).toEqual(before);
  connect(feed);
  await phone.settle();
  expect(view()).not.toEqual(before);
});
it('stays where the pilot moved it in the meantime', async () => {
  await openGlide();
  S.map.x += 20;
  S.frame = null;
  const his = view();
  connect(feed);
  await phone.settle();
  expect(view()).toEqual(his);
});
it('forgets what one pane kept in view when another opens', async () => {
  await openGlide();
  connect(feed);
  await phone.settle();
  expect(S.frame).not.toBeNull();
  await phone.go('board');
  expect(S.frame).toBeNull();
});
it('keeps the open launch in sight when its pane grows, and leaves the map alone while it is', async () => {
  await phone.walk([]);
  S.still = true;
  await phone.go('open:elfer');
  const { at } = S.site!;
  S.map.y = at[1] - 200 / S.map.k;
  const his = view();
  await phone.settle();
  expect([inSight(at), view()]).toEqual([true, his]);
  await phone.go('page:sky');
  expect(inSight(at)).toBe(true);
});
it('covers nothing under a pane without a bar of time', async () => {
  await phone.walk(['frame']);
  expect(barHeight()).toBe(0);
});
it('writes the time at a turnpoint where no other mark lies', async () => {
  await phone.walk(['route']);
  S.still = true;
  await phone.go('route-load:stubai');
  S.map.k = 1;
  const [x, y] = [S.map.x, S.map.y];
  S.route.points = [
    [x - 150, y + 90],
    [x, y],
    [x + 40, y]
  ];
  S.frame = null;
  await phone.settle();
  const side = (id: string) => phone.root.querySelector(`[data-id=${id}]`)?.getAttribute('data-side');
  expect([side('turn-1'), side('turn-2')]).toEqual(['left', 'right']);
});
