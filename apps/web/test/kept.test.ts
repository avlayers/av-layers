// @vitest-environment happy-dom
/** What the app keeps: drawings between two draws, answers of the feed, and what a pilot leaves on the phone. */
import { afterEach, expect, it } from 'vitest';
import { LOADING, type Feed } from '@av/feed';
import { kmh } from '@av/pilot';
import { S } from '../src/core/state.ts';
import { phone as shelfHere } from '../src/core/store/index.ts';
import { connect } from '../src/core/world.ts';
import { sky } from '../src/paint/sky/index.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { changed, NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});

it('never shows a kept day that was painted for something else', async () => {
  await phone.walk(['open:elfer', 'page:sky']);
  const day = (h = 280): string => sky(S.site!, { zoom: 1, t: NOON, w: 390, h, pan: 0 });
  const first = day();
  const { limits } = S;
  S.limits = { ...limits, wind: kmh(8), gust: kmh(10) };
  const strict = day();
  S.limits = limits;
  const tall = day(360);
  connect(changed(feed, { relief: () => LOADING }));
  const flat = day();
  connect(feed);
  expect(new Set([first, strict, tall, flat]).size).toBe(4);
  expect(day()).toBe(first);
});
it('asks for the forecast of a few places in 3D, not for one under every streak of wind', async () => {
  const places = new Set<string>();
  const week: Feed['week'] = (place, ...how) => {
    places.add(`${place.lat.toFixed(3)},${place.lon.toFixed(3)}`);
    return feed.week(place, ...how);
  };
  connect(changed(feed, { week }));
  S.map.height = { kind: 'top' };
  await phone.walk(['open:elfer', 'relief', 'over:wind']);
  S.map.height = { kind: 'top' };
  await phone.settle();
  expect([S.relief, S.map.wind]).toEqual([true, true]);
  expect(places.size).toBeLessThan(8);
});
it('leaves nothing on the phone once it is cleared, and stays where it was', async () => {
  const shelf = shelfHere()!;
  writeBack(root, shelf);
  await phone.walk([]);
  S.still = true;
  await phone.go('open:elfer', 'save', 'close', 'show:privacy');
  dispatchEvent(new Event('pagehide'));
  expect(shelf.getItem('av.places.v1')).toContain('47.0986');
  const { x, y } = S.map;
  await phone.go('wipe');
  expect(shelf.getItem('av.places.v1')).toBeNull();
  expect([S.saved, S.full, S.map.x, S.map.y]).toEqual([[], null, x, y]);
});
