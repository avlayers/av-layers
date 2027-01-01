/** What the device stores: places and settings, and that all of it can be deleted. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOADING } from '@av/feed';
import { S } from '@av/state';
import type { Store } from '@av/state/store';
import { WIPE_KEY } from '@av/versions';
import { host as offline } from '../src/shell/offline.ts';
import { writeBack } from '../src/shell/writeback.ts';
import { changed, feed, find, findAll, go, open, pass, press, root, said, settle, tap, textsOf, use } from './app.ts';

let isFull = false;
const store: Store = {
  getItem: key => localStorage.getItem(key),
  setItem(key, text) {
    if (isFull) throw new Error('full');
    localStorage.setItem(key, text);
  },
  removeItem: key => localStorage.removeItem(key)
};
writeBack(root, store);
/** Longer than the delay before data are stored, ms. */
const REST_MS = 300;
const PLACES = 'av.places.v1';
const places = (): string => localStorage.getItem(PLACES) ?? '';
beforeEach(async () => {
  await open();
  await pass(REST_MS);
});
afterEach(() => localStorage.clear());

describe('the storage', () => {
  it('receives saved places, and the app those of other windows', async () => {
    await go('open:elfer', 'save', 'close');
    await pass(REST_MS);
    expect(places()).toContain('47.0986');
    localStorage.setItem(PLACES, JSON.stringify([{ name: 'Theirs', lat: 47.2, lon: 11.4, own: true }]));
    dispatchEvent(new Event('storage'));
    await settle();
    expect(S.saved.map(({ name }) => name)).toEqual(['Theirs']);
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

/* nothing is stored after this, so it comes last */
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
  it('discards pending saves when another window clears the device', async () => {
    const reopen = vi.spyOn(location, 'replace').mockImplementation(() => {});
    await go('open:elfer', 'save');
    expect(S.saved).toHaveLength(1);
    localStorage.clear();
    dispatchEvent(new StorageEvent('storage', { key: null }));
    dispatchEvent(new Event('pagehide'));
    await pass(REST_MS);
    expect([S.saved, places()]).toEqual([[], '']);
    expect(reopen).toHaveBeenCalledWith(location.pathname);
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
        deleteDatabase: (name: string) => void deleted.push(name),
        ...(databases && { databases })
      });
      vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistrations: async () => [{ unregister }] } });
      localStorage.setItem('av.install', 'from v1');
      await open('open:elfer', 'save', 'close', 'wipe');
      await pass(REST_MS);
      expect([deleted, localStorage.getItem('av.install')]).toEqual([[], 'from v1']);
      stopped();
      await pass(REST_MS);
      dispatchEvent(new Event('pagehide'));
      expect(reopen).toHaveBeenCalledWith(location.pathname);
      expect([localStorage.length, places()]).toEqual([2, '[]']);
      expect(localStorage.getItem(WIPE_KEY)).toBeTruthy();
      expect([deleted, unregister.mock.calls.length]).toEqual([['av-forecast', expected], 1]);
    }
    offline.stopWith(async () => {});
  });
});
