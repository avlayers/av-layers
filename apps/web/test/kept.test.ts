// @vitest-environment happy-dom
/** Cached drawings, requests for the 3D view, and the storage of the device. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOADING, type Feed } from '@av/feed';
import { kmh } from '@av/pilot';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { sky } from '../src/paint/sky/index.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { changed, eventually, NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});

it('does not reuse the picture of a day for other data', async () => {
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
it('requests only a few places for the 3D view', async () => {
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
describe('the storage', () => {
  const store = localStorage;
  const PLACES = 'av.places.v1';
  beforeAll(() => writeBack(root, store));
  beforeEach(async () => {
    S.still = true;
    await phone.walk([]);
  });
  const rest = (): Promise<void> =>
    new Promise(done => {
      setTimeout(done, 300);
    });

  it('receives saved data and changes of other windows', async () => {
    await phone.go('open:elfer', 'save', 'close');
    await rest();
    expect(store.getItem(PLACES)).toContain('47.0986');
    store.setItem(PLACES, JSON.stringify([{ name: 'Theirs', lat: 47.2, lon: 11.4, own: true }]));
    dispatchEvent(new Event('storage'));
    await phone.settle();
    expect(S.saved.map(({ name }) => name)).toEqual(['Theirs']);
  });
  it.each([
    ['', { databases: async () => [{ name: 'packs' }] }, 'packs'],
    [', also in a browser that cannot list its databases', {}, 'av-packs']
  ])('stays empty after it was cleared, until the app is loaded again%s', async (_where, list, database) => {
    const deleted: string[] = [];
    const again = vi.fn();
    const deleteDatabase = (name: string): void => void deleted.push(name);
    vi.stubGlobal('caches', { keys: async () => ['av-shell'], delete: async (name: string) => deleted.push(name) });
    vi.stubGlobal('indexedDB', { ...list, deleteDatabase });
    const unregister = vi.fn(async () => true);
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistrations: async () => [{ unregister }] } });
    vi.spyOn(location, 'replace').mockImplementation(again);
    store.setItem('av.install', 'theirs');
    await phone.go('open:elfer', 'save', 'close', 'show:privacy');
    await rest();
    await phone.go('wipe');
    await eventually(() => {
      expect(again).toHaveBeenCalledWith(location.pathname);
    });
    dispatchEvent(new Event('pagehide'));
    expect([store.length, deleted, unregister.mock.calls.length]).toEqual([0, ['av-shell', database], 1]);
  });
});
