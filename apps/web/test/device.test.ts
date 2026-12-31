/** What the device stores: places, settings and areas for offline use, and that all of it can be deleted. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clockAt, LOADING, ready, valueOf, type Extent } from '@av/feed';
import type { Box } from '@av/pilot';
import { endScrub, msOf, remembered, S, scrubTo, setStartHour, startScrub } from '@av/state';
import { readLink } from '@av/state/link';
import type { Store } from '@av/state/store';
import { WIPE_KEY } from '@av/versions';
import { follow } from '../src/places/follow.ts';
import { writeBack } from '../src/shell/writeback.ts';
import {
  changed,
  feed,
  find,
  findAll,
  fullFeed,
  go,
  open,
  pass,
  press,
  root,
  said,
  settle,
  tap,
  textsOf,
  use
} from './app.ts';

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
  it.each([false, true])('waits for the local hour before writing the address (cancel drag: %s)', async drag => {
    const now = Date.UTC(2026, 7, 13, 11);
    const before = '?layer=wind';
    history.replaceState(null, '', before);
    use(changed({ clock: () => ({ ...clockAt('America/New_York', now), lack: LOADING }) }));
    setStartHour(false);
    await go('layer:climb');
    await pass(REST_MS);
    expect(location.search).toBe(before);
    const cancel = remembered();
    if (drag) {
      startScrub();
      scrubTo(0, 10);
    }
    use(changed({ clock: () => clockAt('Europe/Vienna', now) }));
    if (drag) {
      await pass(2 * REST_MS);
      expect(location.search).toBe(before);
      cancel();
      endScrub();
    }
    await settle();
    await pass(REST_MS);
    expect(readLink(location.search).at).toBe(now);
  });
  it('restores the linked departure before writing a cancelled scrub across a zone change', async () => {
    await go('route', 'route-page:xc', 'route-xc:fai');
    await pass(REST_MS);
    const sent = location.search;
    const departure = S.route.scheduledStartMs;
    expect(sent).toContain('routeSchedule=');
    await open();
    use(changed({ clock: () => ({ ...clockAt('America/New_York', departure!), lack: LOADING }) }));
    follow(readLink(sent));
    await settle();
    const cancel = remembered();
    startScrub();
    scrubTo(0, 16);
    use(feed);
    await settle();
    cancel();
    endScrub();
    root.dispatchEvent(new Event('pointercancel'));
    await settle();
    await pass(REST_MS);
    expect(msOf(S.t)).toBe(departure);
    expect(location.search).toContain('routeSchedule=');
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

describe('an area for offline use', () => {
  it('is the one inside the frame', async () => {
    const boxes: Box[] = [];
    const keep = (_name: string, extent: Extent): void => {
      if ('box' in extent) boxes.push(extent.box);
    };
    use(changed({ areas: () => ready({ ...valueOf(fullFeed.areas())!, keep }) }));
    await open('frame');
    const { x, y, k } = S.map;
    await go('area-keep');
    const [[x0, y0, x1, y1]] = boxes as [Box];
    expect([(x1 - x0) * k, (y1 - y0) * k, (x0 + x1) / 2, (y0 + y1) / 2]).toEqual(
      [S.areaSize, S.areaSize, x, y].map(value => expect.closeTo(value, 6) as number)
    );
  });
  it('is marked as old if its forecast is from before today', async () => {
    const all = valueOf(fullFeed.areas())!;
    const area = (id: string, hours: number) => ({
      ...all.list[0]!,
      ...{ id, share: 1, stopped: false, made: feed.clock({ lat: 47, lon: 11 }).ms(13 - hours) }
    });
    use(changed({ areas: () => ready({ ...all, list: [area('new', 2), area('old', 24)] }) }));
    await open('show:offline');
    const marks = findAll('.line[data-size=tall] small > span').map(one => one.hasAttribute('data-old'));
    expect(marks).toEqual([false, true]);
  });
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
      dispatchEvent(new Event('pagehide'));
      expect(reopen).toHaveBeenCalledWith(location.pathname);
      expect([localStorage.length, places()]).toEqual([2, '[]']);
      expect(localStorage.getItem(WIPE_KEY)).toBeTruthy();
      expect([deleted, unregister.mock.calls.length]).toEqual([['av-forecast', expected], 1]);
    }
  });
});
