// @vitest-environment happy-dom
/** What the app keeps: drawings between two draws, answers of the feed, and what a pilot leaves on the phone. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOADING, type Feed } from '@av/feed';
import { kmh } from '@av/pilot';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { sky } from '../src/paint/sky/index.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { changed, eventually, NOON, openPhone, quietly } from './phone.ts';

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
describe('the phone', () => {
  const shelf = localStorage;
  const PLACES = 'av.places.v1';
  beforeAll(() => writeBack(root, shelf));
  beforeEach(async () => {
    S.still = true;
    await phone.walk([]);
  });
  const rest = (): Promise<void> =>
    new Promise(done => {
      setTimeout(done, 300);
    });

  it('hears what is saved here, and shows what another window has saved', async () => {
    await phone.go('open:elfer', 'save', 'close');
    await rest();
    expect(shelf.getItem(PLACES)).toContain('47.0986');
    shelf.setItem(PLACES, JSON.stringify([{ name: 'Theirs', lat: 47.2, lon: 11.4, own: true }]));
    dispatchEvent(new Event('storage'));
    await phone.settle();
    expect(S.saved.map(({ name }) => name)).toEqual(['Theirs']);
  });
  it('is empty once it is cleared, and stays so until the app starts anew', async () => {
    const deleted: string[] = [];
    const again = vi.fn();
    vi.stubGlobal('caches', { keys: async () => ['av-shell'], delete: async (name: string) => deleted.push(name) });
    vi.stubGlobal('indexedDB', {
      databases: async () => [{ name: 'packs' }],
      deleteDatabase: (name: string) => deleted.push(name)
    });
    const unregister = vi.fn(async () => true);
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistrations: async () => [{ unregister }] } });
    vi.spyOn(location, 'replace').mockImplementation(again);
    shelf.setItem('av.install', 'theirs');
    await phone.go('open:elfer', 'save', 'close', 'show:privacy');
    await rest();
    await phone.go('wipe');
    await eventually(() => {
      expect(again).toHaveBeenCalledWith(location.pathname);
    });
    dispatchEvent(new Event('pagehide'));
    expect([shelf.length, deleted, unregister.mock.calls.length]).toEqual([0, ['av-shell', 'packs'], 1]);
    vi.unstubAllGlobals();
  });
});
