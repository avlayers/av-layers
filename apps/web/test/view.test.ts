// @vitest-environment happy-dom
/** What the map keeps in view while a pane is open, and until when. */
import { afterEach, expect, it } from 'vitest';
import { LOADING } from '@av/feed';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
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
