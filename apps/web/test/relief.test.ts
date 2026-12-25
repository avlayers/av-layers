// @vitest-environment happy-dom
/** The view from the side: a ride and how it ends, what happens without ground, and on the way out. */
import { expect, it, vi } from 'vitest';
import { blank, LOADING } from '@av/feed';
import { shownT } from '../src/core/clockwork.ts';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { finger } from './hand.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
const relief = (): HTMLElement | null => root.querySelector<HTMLElement>('.relief');
const isLive = (): boolean => relief()?.hasAttribute('data-live') ?? false;
const wait = async (until: () => boolean): Promise<void> => {
  await vi.waitFor(() => {
    expect(until()).toBe(true);
  });
};

it('lets the hours go by along a route, and leaves its start where it was set', async () => {
  await phone.walk(['route', 'route-load:stubai', 'relief']);
  await wait(isLive);
  const { t } = S;
  await phone.go('ride');
  await wait(() => shownT() > t);
  expect(S.t).toBe(t);
  relief()!.getBoundingClientRect = () => new DOMRect(0, 0, 390, 500);
  finger(relief()!).down(195, 300).up();
  await new Promise(done => setTimeout(done, 320));
  expect([shownT(), S.t, S.pane, S.want]).toEqual([t, t, 'route', null]);
  await phone.go('ride');
  await wait(() => shownT() > t);
  await phone.go('ride');
  expect(shownT()).toBe(t);
});
it('leaves the map its fingers until there is a picture, and says when there will be none', async () => {
  connect(changed(phone.feed, { relief: () => LOADING }));
  await phone.walk(['open:elfer', 'relief']);
  expect([S.relief, isLive(), relief()!.hasAttribute('data-waits')]).toEqual([true, false, true]);
  connect(changed(phone.feed, { relief: () => blank('failed') }));
  await phone.settle();
  expect([S.relief, S.message?.done]).toEqual([false, false]);
  connect(phone.feed);
});
it('goes back down whatever a finger does meanwhile', async () => {
  await phone.walk(['open:elfer', 'relief']);
  await wait(isLive);
  await phone.go('relief');
  expect(isLive()).toBe(false);
  finger(relief()!).down(195, 300).to(230, 300).up();
  await wait(() => !S.relief);
});
