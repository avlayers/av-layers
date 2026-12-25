// @vitest-environment happy-dom
/** Everything else waits for the first look: the launches in view with their verdicts. */
import { afterEach, expect, it, vi } from 'vitest';
import { blank, LOADING, ready, type Feed } from '@av/feed';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { firstLook } from '../src/shell/firstlook.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed } = phone;
afterEach(() => {
  connect(feed);
});
/** Starts to wait with this feed on the map of the Stubai valley. */
async function begin(source: Feed): Promise<{ readonly isDone: () => boolean }> {
  await phone.walk([]);
  S.map.layer = 'call';
  connect(source);
  await phone.settle();
  let isDone = false;
  void firstLook().then(() => {
    isDone = true;
  });
  await phone.settle();
  return { isDone: () => isDone };
}
const unjudged = changed(feed, { week: () => LOADING, launchHours: () => LOADING });

it('is complete when every launch in view has a verdict', async () => {
  const look = await begin(unjudged);
  expect(look.isDone()).toBe(false);
  connect(feed);
  await phone.settle();
  expect(look.isDone()).toBe(true);
});
it('waits for the list of launches', async () => {
  expect((await begin(changed(feed, { launches: () => LOADING }))).isDone()).toBe(false);
});
it('is complete where there are no launches, or no list of them', async () => {
  expect((await begin(changed(feed, { launches: () => ready([]) }))).isDone()).toBe(true);
  expect((await begin(changed(feed, { launches: () => blank('failed') }))).isDone()).toBe(true);
});
it('ends after 5 s without a verdict', async () => {
  const timers = vi.spyOn(globalThis, 'setTimeout');
  const look = await begin(unjudged);
  const [end] = timers.mock.calls.find(([, ms]) => ms === 5000)!;
  expect(look.isDone()).toBe(false);
  (end as () => void)();
  await phone.settle();
  expect(look.isDone()).toBe(true);
});
