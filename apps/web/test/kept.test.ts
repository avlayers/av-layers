// @vitest-environment happy-dom
/** Cached drawings, requests for the 3D view, and the storage of the device. */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LOADING, type Feed } from '@av/feed';
import { kmh } from '@av/pilot';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import type { Store } from '../src/core/store/index.ts';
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
  await phone.walk(['open:elfer', 'page:windgram']);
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
  expect([S.relief, S.map.wind]).toEqual(['open', true]);
  expect(places.size).toBeLessThan(8);
});
describe('the storage of the device', () => {
  let isFull = false;
  const store: Store = {
    getItem: key => localStorage.getItem(key),
    setItem(key, text) {
      if (isFull) throw new Error('full');
      localStorage.setItem(key, text);
    },
    removeItem: key => localStorage.removeItem(key)
  };
  const PLACES = 'av.places.v1';
  beforeAll(() => writeBack(root, store));
  beforeEach(async () => {
    S.still = true;
    await phone.walk([]);
  });
  it('receives saved data and changes of other windows', async () => {
    await phone.go('open:elfer', 'save', 'close');
    await eventually(() => {
      expect(store.getItem(PLACES)).toContain('47.0986');
    });
    store.setItem(PLACES, JSON.stringify([{ name: 'Theirs', lat: 47.2, lon: 11.4, own: true }]));
    dispatchEvent(new Event('storage'));
    await phone.settle();
    expect(S.saved.map(({ name }) => name)).toEqual(['Theirs']);
  });
  it('reports each launch that it has no room for, and stores them once there is room', async () => {
    const FAILED = 'Saving failed on this device';
    const saved = (): string => store.getItem(PLACES) ?? '';
    const save = async (id: string, said: readonly string[]): Promise<void> => {
      await phone.go(`open:${id}`, 'save');
      await eventually(() => {
        expect(phone.said.map(({ words }) => words)).toEqual(said);
      });
    };
    await phone.go('later:1');
    await eventually(() => {
      expect(saved()).not.toContain('Theirs');
    });
    isFull = true;
    await save('elfer', ['Saved', FAILED]);
    await save('kreuzjoch', ['Saved', FAILED, 'Saved', FAILED]);
    expect(saved()).not.toContain('47.0986');
    isFull = false;
    await phone.go('later:1');
    await eventually(() => {
      expect(saved()).toContain('47.0986');
    });
  });
  it('has the last change if the page closes at once', async () => {
    await phone.go('open:kreuzjoch', 'save');
    dispatchEvent(new Event('pagehide'));
    expect(store.getItem(PLACES)).toContain(S.site!.lat.toFixed(4));
  });
  it('leaves the address of an opened link as it is', async () => {
    const saveNow = async (): Promise<string> => {
      await phone.go('layer:climb');
      dispatchEvent(new Event('pagehide'));
      return location.search;
    };
    history.replaceState(null, '', '?their=link');
    S.full = 'pickup';
    expect(await saveNow()).toBe('?their=link');
    S.full = null;
    expect(await saveNow()).not.toBe('?their=link');
  });
});
