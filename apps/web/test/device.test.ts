/** What the device stores: places and settings, and that all of it can be deleted. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOADING } from '@av/feed';
import { act, S } from '@av/state/testing';
import { normalizePlace } from '@av/packs/places';
import { readLink } from '@av/state/link';
import { borrowSettings, restore, type Store } from '@av/state/store';
import { RECENT_SITES_KEY, WIPE_KEY } from '@av/versions';
import { follow } from '../src/places/follow.ts';
import { host as offline } from '../src/shell/offline.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { changed, feed, find, findAll, go, open, pass, press, root, said, settle, tap, textsOf, use } from './app.ts';
import { pointer } from './hand.ts';

let isFull = false;
const store: Store = {
  getItem: key => localStorage.getItem(key),
  setItem(key, text) {
    if (isFull) throw new Error('full');
    localStorage.setItem(key, text);
  },
  removeItem: key => localStorage.removeItem(key)
};
beforeAll(() => writeBack(root, store));
/** Longer than the delay before data are stored, ms. */
const REST_MS = 300;
const PLACES = 'av.places.v1';
const places = (): string => localStorage.getItem(PLACES) ?? '';
async function newPage(): Promise<void> {
  isFull = false;
  await open();
  // The shared test page stays alive even when a wipe would reload it.
  restore(store, { language: 'de-AT', zone: 'Europe/Vienna', now: 0 });
  await pass(REST_MS);
}
beforeEach(newPage);
afterEach(() => localStorage.clear());

describe('the storage', () => {
  it.each(['sync', 'merge'])('keeps the wing of an XC link through a settings %s', async how => {
    const key = 'wm.pilot.v1';
    localStorage.setItem(key, JSON.stringify({ xcPolar: 'pg-sport', words: false }));
    await newPage();
    borrowSettings(() => follow(readLink('?xcWing=hang-glider')));
    expect(S.xc.polar).toBe('hang-glider');
    if (how === 'merge') act('words');
    localStorage.setItem(key, JSON.stringify({ xcPolar: 'pg-club', hasNoLetterKeys: true, words: false }));
    dispatchEvent(new StorageEvent('storage', { key }));
    await pass(REST_MS);
    expect([S.xc.polar, S.hasNoLetterKeys, S.words]).toEqual(['hang-glider', true, how === 'merge']);
    await go('words');
    await pass(REST_MS);
    await newPage();
    expect(S.xc.polar).toBe('pg-club');
  });
  it('updates the address when a fling reaches another chart after pointer release', async () => {
    await go('open:elfer', 'page:info', 'step');
    await pass(REST_MS);
    expect(location.search).toContain('view=info');
    const story = find('.story[data-scroll]');
    findAll('.story > [data-section]').forEach((part, i) =>
      Object.defineProperty(part, 'offsetTop', { value: 500 * i })
    );
    story.scrollTop = 1100;
    story.dispatchEvent(new Event('scroll'));
    await pass(REST_MS);
    expect(location.search).toContain('view=sounding');
  });
  it('receives saved places, and the app those of other windows', async () => {
    await go('open:elfer', 'save', 'close');
    await pass(REST_MS);
    expect(places()).toContain('47.0986');
    localStorage.setItem(PLACES, JSON.stringify([{ name: 'Theirs', lat: 47.2, lon: 11.4, own: true }]));
    dispatchEvent(new Event('storage'));
    await settle();
    expect(S.saved.map(({ name }) => name)).toEqual(['Theirs']);
  });
  it('gives offline areas the stars as v1 reads them, and the launches opened lately', async () => {
    const stop = offline.watch({ link: () => {}, front: () => {}, saved: () => {} });
    await go('open:elfer', 'save', 'close', 'open:kreuzjoch', 'save');
    await pass(REST_MS);
    stop();
    const stored: unknown[] = JSON.parse(places());
    const { launches, recent, route } = offline.saved();
    expect(launches).toEqual(stored.map(normalizePlace));
    /* latest first, as the stars */
    expect([recent.map(({ lat }) => lat), route]).toEqual([launches.map(({ lat }) => lat), null]);
    expect(localStorage.getItem(RECENT_SITES_KEY)).toContain('Elfer');
  });
  it('keeps saving after a rejected address change', async () => {
    const blocked = vi.spyOn(history, 'replaceState').mockImplementation(() => {
      throw new DOMException('limited', 'SecurityError');
    });
    await go('open:elfer', 'save');
    await pass(REST_MS);
    expect(blocked).toHaveBeenCalled();
    expect(places()).toContain('47.0986');
    blocked.mockRestore();
  });
  it.each([
    ['pointercancel', false],
    ['pagehide', false],
    ['owner first', true],
    ['other first', true],
    ['pagehide', true]
  ] as const)('rolls back the slider after %s, second finger=%s', async (end, two) => {
    await go('show:settings');
    const el = find('[data-slide="limit:wind"]');
    vi.spyOn(el, 'clientWidth', 'get').mockReturnValue(360);
    const before = S.limits.wind;
    const saved = () => localStorage.getItem('wm.pilot.v1');
    const initial = saved();
    pointer(el, 'pointerdown', 18, 120);
    pointer(el, 'pointermove', 68, 121);
    expect(S.limits.wind).not.toBe(before);
    const other = { pointerId: 2, pointerType: 'touch' };
    if (two) pointer(root, 'pointerdown', 10, 445, other);
    await pass(REST_MS);
    const during = saved();
    if (end === 'other first') pointer(root, 'pointercancel', 10, 445, other);
    if (end === 'pagehide') dispatchEvent(new Event('pagehide'));
    else pointer(el, 'pointercancel', 68, 121);
    if (end === 'owner first') pointer(root, 'pointercancel', 10, 445, other);
    await pass(REST_MS);
    expect(S.limits.wind).toBe(before);
    expect([during, saved()]).toEqual([initial, initial]);
  });
  it('picks up a concurrent change when a limit drag is cancelled', async () => {
    await go('show:settings');
    const el = find('[data-slide="limit:wind"]');
    vi.spyOn(el, 'clientWidth', 'get').mockReturnValue(360);
    const limits = S.limits;
    pointer(el, 'pointerdown', 18, 120);
    pointer(el, 'pointermove', 68, 121);
    expect(S.limits).not.toEqual(limits);
    localStorage.setItem('wm.pilot.v1', JSON.stringify({ limits, words: true, hasLimits: true }));
    dispatchEvent(new StorageEvent('storage', { key: 'wm.pilot.v1' }));
    pointer(el, 'pointercancel', 68, 121);
    await pass(REST_MS);
    expect([S.limits, S.words, S.hasLimits]).toEqual([limits, true, true]);
  });
  it('gives offline areas the places that v1 stored as v1 reads them', async () => {
    /* this window has written its own places, so it takes those of another one */
    await go('open:elfer', 'save', 'close');
    await pass(REST_MS);
    const stored = [
      { name: 'Elfer', lat: 47.098_612_3, lon: 11.35, wind: 12 },
      { name: '47.250°, 11.400°', lat: 47.250_04, lon: 11.4, own: true },
      { name: '  Kreuzjoch  ', lat: 47.2, lon: 11.5 }
    ];
    localStorage.setItem(PLACES, JSON.stringify(stored));
    dispatchEvent(new Event('storage'));
    await settle();
    const fields = ({ name, lat, lon, own }: { name: string; lat: number; lon: number; own?: true }) => ({
      name,
      lat,
      lon,
      own
    });
    expect(offline.saved().launches.map(fields)).toEqual(stored.map(place => fields(normalizePlace(place)!)));
  });
  it('receives a limit that was set with the arrow keys', async () => {
    const limits = (): unknown => JSON.parse(localStorage.getItem('wm.pilot.v1') ?? '{}').limits;
    await go('show:settings');
    await pass(REST_MS);
    find('[aria-label="Max wind"]').focus();
    await press('ArrowRight');
    document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
    await pass(REST_MS);
    expect(limits()).toEqual(S.limits);
  });
  it('without room is reported, and gets everything once there is room', async () => {
    isFull = true;
    await go('open:elfer', 'save');
    await pass(REST_MS);
    expect([said.map(({ words }) => words), places()]).toEqual([
      ['Saved', 'Saving failed on this device'],
      expect.not.stringContaining('47.0986')
    ]);
    isFull = false;
    await go('close');
    await pass(REST_MS);
    expect(places()).toContain('47.0986');
  });
  it('has the last change if the page closes at once', async () => {
    await go('open:kreuzjoch', 'save');
    dispatchEvent(new Event('pagehide'));
    expect(places()).toContain(S.site!.lat.toFixed(4));
  });
  it('keeps the original address while a linked schedule waits for its forecast', async () => {
    await go('route', 'route-page:xc', 'route-xc:fai');
    await pass(REST_MS);
    const sent = location.search;
    expect(sent).toContain('routeSchedule=');
    use(changed({ week: () => LOADING }));
    await go('route-page:legs');
    await pass(REST_MS);
    expect(location.search).toBe(sent);
    use(feed);
    await settle();
    await pass(REST_MS);
    expect(location.search).toContain('routeSchedule=');
  });
  it('keeps the sender’s link while reading Symbols and its child pages', async () => {
    const url = '?site=47.09860,11.32430&sent=2026-08-12T18:00Z&limits=15,20';
    history.replaceState(null, '', url);
    S.hasLimits = true;
    await go(url);
    await tap('[data-act="guide:symbols"]');
    await pass(REST_MS);
    await go('show:sources');
    await pass(REST_MS);
    await go('back', 'back');
    await pass(REST_MS);
    expect([S.full, location.search]).toEqual(['shared', url]);
    await open(location.search);
    expect([S.full, S.senderLimits?.wind]).toEqual(['shared', 15 / 3.6]);
    await go('shared-open');
    await pass(REST_MS);
    expect(location.search).not.toContain('sent=');
  });
  it('leaves the address of an opened link as it is', async () => {
    const addressAfter = async (full: typeof S.full): Promise<string> => {
      history.replaceState(null, '', '?their=link');
      S.full = full;
      await go('layer:climb');
      dispatchEvent(new Event('pagehide'));
      return location.search;
    };
    expect(await addressAfter('pickup')).toBe('?their=link');
    expect(await addressAfter(null)).not.toBe('?their=link');
  });
});

it('writes the address once the map has come to rest', async () => {
  const [before, section] = [location.search, { x: S.map.x, y: S.map.y, k: S.map.k }];
  await go('layer:climb');
  S.returnsTo = section;
  await pass(3 * REST_MS);
  expect(location.search).toBe(before);
  S.returnsTo = null;
  await pass(REST_MS);
  expect(location.search).toContain('layer=thermal-velocity');
});

describe('deleting all data', () => {
  it('asks at another place, so a double tap deletes nothing', async () => {
    const buttons = '.words .button';
    await open('show:privacy');
    await tap(buttons);
    expect([textsOf(buttons), findAll(buttons)[1]!.dataset['act']]).toEqual([
      ['Keep data', 'Delete permanently'],
      'wipe'
    ]);
    await tap(buttons);
    expect(textsOf(buttons)).toEqual(['Delete all data']);
  });
  it('prevents a pagehide before the storage event from restoring private data', async () => {
    await go('open:elfer', 'save', 'close');
    await pass(REST_MS);
    expect(places()).toContain('47.0986');
    await go('open:kreuzjoch', 'save');
    localStorage.clear();
    localStorage.setItem(WIPE_KEY, 'wipe');
    localStorage.setItem(PLACES, '[]');
    dispatchEvent(new Event('pagehide'));
    expect([localStorage.length, places()]).toEqual([2, '[]']);
  });
  it('discards pending saves and blocks further writes until reload when another window clears the device', async () => {
    const reopen = vi.spyOn(location, 'replace').mockImplementation(() => {});
    await go('open:elfer', 'save');
    expect(S.saved).toHaveLength(1);
    localStorage.clear();
    dispatchEvent(new StorageEvent('storage', { key: null }));
    dispatchEvent(new Event('pagehide'));
    await pass(REST_MS);
    expect([S.saved, places()]).toEqual([[], '']);
    expect(reopen).toHaveBeenCalledWith(location.pathname);
    await go('open:elfer', 'save');
    await pass(REST_MS);
    expect(places()).toBe('');
    await newPage();
    await go('open:elfer', 'save');
    await pass(REST_MS);
    expect(places()).toContain('47.0986');
  });
  it('waits for IndexedDB and offers a retry after a blocked deletion, even when unregister fails', async () => {
    const reopen = vi.spyOn(location, 'replace').mockImplementation(() => {});
    const ask = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    vi.stubGlobal('confirm', ask);
    const unregister = vi.fn().mockRejectedValueOnce(new Error('worker')).mockResolvedValue(true);
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistrations: async () => [{ unregister }] } });
    const clear = vi.fn(async () => true);
    vi.stubGlobal('caches', { keys: async () => ['av-forecast'], delete: clear });
    const events: { onblocked?: () => void; onsuccess?: () => void }[] = [];
    const drop = vi.fn(() => {
      const request = {};
      events.push(request);
      return request;
    });
    vi.stubGlobal('indexedDB', {
      databases: vi
        .fn()
        .mockRejectedValueOnce(new Error('listing'))
        .mockResolvedValue([{ name: 'av-packs' }]),
      deleteDatabase: drop
    });
    await open('wipe');
    await pass(REST_MS);
    expect(drop).toHaveBeenCalledWith('av-packs');
    expect(clear).toHaveBeenCalledWith('av-forecast');
    expect(reopen).not.toHaveBeenCalled();
    events[0]!.onblocked!();
    await pass(REST_MS);
    expect(ask).toHaveBeenCalledOnce();
    expect(drop).toHaveBeenCalledTimes(2);
    expect(reopen).not.toHaveBeenCalled();
    events[1]!.onsuccess!();
    await pass(REST_MS);
    expect(reopen).toHaveBeenCalledOnce();
  });
  it('leaves only the wipe marker and an empty list for older tabs', async () => {
    for (const { databases, expected } of [
      { databases: async () => [{ name: 'packs' }], expected: 'packs' },
      /* a browser that cannot list its databases */
      { databases: undefined, expected: 'av-packs' }
    ]) {
      const deleted: string[] = [];
      const unregister = vi.fn(async () => true);
      const reopen = vi.spyOn(location, 'replace').mockImplementation(() => {});
      /* a running download would write the database and the caches again */
      let stopped = (): void => {};
      offline.stopWith(
        () =>
          new Promise(resolve => {
            stopped = resolve;
          })
      );
      vi.stubGlobal('caches', {
        keys: async () => ['av-shell-v1', 'av-forecast'],
        delete: async (name: string) => deleted.push(name)
      });
      vi.stubGlobal('indexedDB', {
        deleteDatabase(name: string) {
          deleted.push(name);
          const request = { onsuccess: () => {} };
          queueMicrotask(() => request.onsuccess());
          return request;
        },
        ...(databases && { databases })
      });
      vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistrations: async () => [{ unregister }] } });
      localStorage.setItem('av.install', 'from v1');
      localStorage.setItem('av.packs.paused:launch', '1');
      await open('open:elfer', 'save', 'close', 'wipe');
      await pass(REST_MS);
      expect([deleted, localStorage.getItem('av.install')]).toEqual([[], 'from v1']);
      stopped();
      await pass(REST_MS);
      dispatchEvent(new Event('pagehide'));
      expect(reopen).toHaveBeenCalledWith(location.pathname);
      expect([localStorage.length, places()]).toEqual([2, '[]']);
      expect(localStorage.getItem(WIPE_KEY)).toBeTruthy();
      expect(new Set(deleted)).toEqual(new Set(['av-forecast', expected]));
      expect(unregister).toHaveBeenCalledOnce();
    }
    offline.stopWith(async () => {});
  });
});
