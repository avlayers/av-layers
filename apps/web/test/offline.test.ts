/** Areas saved for offline use: the page, the frame and the shade of the map. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { blank, LOADING, ready, valueOf, type Areas, type Extent, type Reading, type SavedArea } from '@av/feed';
import { createSampleFeed } from '@av/sample';
import type { Box } from '@av/pilot';
import { act, clockNow, S } from '@av/state/testing';
import { mapStyle } from '@av/tokens';
import { PACKS_KEY, POLICY_KEY } from '@av/versions';
import { createLiveAreas } from '../../../packages/feed/src/live/areas/index.ts';
import { NOW, session } from '../../../packages/feed/test/areas.ts';
import { host } from '../src/shell/offline.ts';
import { drawShade, mask } from '../src/map/shade.ts';
import {
  assets,
  changed,
  find,
  findAll,
  fullFeed,
  go,
  has,
  nameOf,
  NOON,
  open,
  settle,
  sheetOf,
  tap,
  textOf,
  use
} from './app.ts';

const all = valueOf(fullFeed.areas())!;
const byId = (id: string): SavedArea => all.list.find(area => area.id === id)!;
/** The sample's areas, with some of their parts replaced. */
const withAreas = (to: Partial<Areas>, more: Parameters<typeof changed>[0] = {}) =>
  changed({ savesAreas: true, areas: () => ready({ ...all, ...to }), ...more }, fullFeed);
const row = (id: string): string => `.line:has([data-act='area-refresh:${id}'], [data-act='area-drop:${id}'])`;
afterEach(() => localStorage.removeItem(PACKS_KEY));

describe('the offline page', () => {
  it('marks a refresh that stopped over a held run, with its age, Retry and that it has no map', async () => {
    use(fullFeed);
    await open('show:offline');
    const stopped = find('.line:has([data-act=area-retry])');
    expect([
      stopped.textContent?.startsWith('Zillertal'),
      !!stopped.querySelector('svg.progress, [data-act=area-stop]')
    ]).toEqual([true, false]);
    expect([
      /\d\d:\d\d/.test(stopped.querySelector('small')?.textContent ?? ''),
      [...stopped.querySelectorAll('[data-care]')].map(chip => chip.textContent)
    ]).toEqual([true, ['Stopped', 'No map']]);
  });
  it('shows a waiting area with a pulse and no Stop, and a running one with its share and Stop', async () => {
    const waits = { ...byId('stubai'), status: 'waiting', map: false } as const;
    const runs = { ...byId('achensee'), status: 'active', progress: 0.5, map: false } as const;
    use(withAreas({ list: [runs, waits] }));
    await open('show:offline');
    const rings = findAll('.line svg.progress').map(ring => [
      ring.hasAttribute('data-wait'),
      ring.getAttribute('aria-label')
    ]);
    expect(rings).toEqual([
      [false, '50 percent'],
      [true, 'Waiting']
    ]);
    expect(findAll('[data-act=area-stop]')).toHaveLength(1);
    /* a download stores the map last */
    expect(findAll('.line [data-care]')).toHaveLength(0);
  });
  it('marks the age as old once its last hour passed or it was kept past its run', async () => {
    const clock = clockNow();
    const now = clock.ms(clock.now);
    const area = (id: string, until: number, retained: boolean): SavedArea => ({
      ...byId('stubai'),
      id,
      until,
      retained
    });
    use(withAreas({ list: [area('new', now + 1, false), area('past', now, false), area('kept', now + 1, true)] }));
    await open('show:offline');
    expect(findAll('.line small > span:nth-child(3)').map(one => one.hasAttribute('data-old'))).toEqual([
      false,
      true,
      true
    ]);
  });
  it('deletes in two steps, and never an area that follows a launch or the route', async () => {
    use(fullFeed);
    await open('show:offline');
    const trash = `${row('stubai')} button:not([data-act])`;
    expect(has("[data-act='area-drop:stubai']")).toBe(false);
    await tap(trash);
    const update = "[data-act='area-refresh:stubai']";
    expect([nameOf(trash), has("[data-act='area-drop:stubai']"), has(update)]).toEqual(['Keep', true, false]);
    await tap(trash);
    expect([has("[data-act='area-drop:stubai']"), has(update)]).toEqual([false, true]);
    expect(findAll('.line .sign').map(sign => [sign.getAttribute('aria-label'), sign.textContent])).toEqual([
      ['Kept route', ''],
      ['Saved launch', '']
    ]);
    expect(find(row('karwendel')).querySelector('small')?.textContent).not.toContain('Windgram');
  });
  it('shows Manual for a stored Wi-Fi setting where the browser cannot tell Wi-Fi', async () => {
    const chosen = () =>
      findAll('.setting [role=radio]').map(one => [one.textContent, one.getAttribute('aria-checked')]);
    use(withAreas({ knowsWifi: false }));
    await open('show:offline');
    expect(chosen()).toEqual([
      ['Manual', 'true'],
      ['Any', 'false']
    ]);
    use(withAreas({ knowsWifi: true }));
    await open('show:offline');
    expect(chosen().map(([name, on]) => on === 'true' && name)).toContain('Wi-Fi');
  });
  it('applies Auto update in this tab through the visible control', async () => {
    const { calls, packs } = session();
    const areas = createLiveAreas({
      api: 'https://api.test',
      airspaceTag: '',
      host,
      foreground: () => false,
      isOnline: () => true,
      onChange: () => {},
      shown: new Promise(() => {}),
      now: () => NOW,
      packs
    });
    try {
      use(changed({ savesAreas: true, areas: () => ready(areas.read()) }));
      await open('show:offline');
      await tap('[data-act="area-policy:any"]');
      expect(calls.sync).toHaveBeenCalledTimes(1);
      await tap('[data-act="area-policy:manual"]');
      expect(find('[data-act="area-policy:manual"]').getAttribute('aria-checked')).toBe('true');
      expect(calls.cancel.mock.calls).toEqual([[true]]);
    } finally {
      areas.dispose();
      localStorage.removeItem(POLICY_KEY);
    }
  });
  it('says why it has no areas', async () => {
    const page = async (reading: Reading<Areas>) => {
      use(changed({ savesAreas: true, areas: () => reading }, fullFeed));
      await open('show:offline');
      return nameOf('.page [data-scroll] [aria-label]') ?? textOf('.page [data-scroll] .loading') ?? null;
    };
    expect([await page(blank('failed')), await page(LOADING)]).toEqual([
      "Couldn't read offline areas. Retry",
      'Loading'
    ]);
  });
});

describe('the frame', () => {
  const download = '.head [data-act=area-keep]';
  const state = (): readonly [string | null, boolean] => [nameOf(download), find<HTMLButtonElement>(download).disabled];
  it('keeps the area inside it', async () => {
    const boxes: Box[] = [];
    const keep = (_name: string, extent: Extent): void => {
      if ('box' in extent) boxes.push(extent.box);
    };
    use(withAreas({ keep, covering: () => null }));
    await open('frame');
    const { x, y, k } = S.map;
    await go('area-keep');
    const [[x0, y0, x1, y1]] = boxes as [Box];
    expect([(x1 - x0) * k, (y1 - y0) * k, (x0 + x1) / 2, (y0 + y1) / 2]).toEqual(
      [S.areaSize, S.areaSize, x, y].map(value => expect.closeTo(value, 6) as number)
    );
  });
  it('can download while the size loads or could not be estimated', async () => {
    for (const weight of [LOADING, blank('failed')]) {
      use(withAreas({ weigh: () => weight, covering: () => null }));
      await open('frame');
      expect(state()).toEqual(['Download', false]);
    }
  });
  it('shows why it cannot download: offline, over what covers it, without room, or past 250 km', async () => {
    const covered = (covering: Areas['covering'], more = {}) =>
      withAreas({ covering, weigh: () => ready({ bytes: 9e6, fits: true }) }, more);
    use(covered(() => null, { online: false }));
    await open('frame');
    expect([find('.sizer output').textContent, state()[1]]).toEqual(['Offline', true]);
    use(covered(() => 'whole'));
    await open('frame');
    expect([find('.sizer output').textContent, state()[1]]).toEqual(['Saved', true]);
    use(withAreas({ covering: () => null, weigh: () => ready({ bytes: 9e8, fits: false }) }));
    await open('frame');
    expect([find('.sizer [data-care]').textContent, state()[1]]).toEqual(['900 MB', true]);
    use(covered(() => null));
    await open('frame');
    S.map.k = 0.05;
    await go('area-size:0');
    expect([find('.sizer [data-care]').textContent?.endsWith(' km'), state()[1]]).toEqual([true, true]);
  });
  it('makes one area for a second press before the first one downloaded', async () => {
    const sample = createSampleFeed({ assets });
    use(sample);
    const count = () => valueOf(sample.areas())!.list.length;
    const before = count();
    await open('frame', 'area-keep', 'frame', 'area-keep');
    expect(count()).toBe(before + 1);
  });
});

describe('the map without a signal', () => {
  /** Whether it is shaded, and whether an area is cut out of the shade. */
  function shade(feed: Parameters<typeof use>[0], t = NOON): readonly boolean[] {
    const { stage, c } = sheetOf(47);
    const at = vi.spyOn(stage, 'at');
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    Object.assign(c, { drawImage, fillRect });
    use(feed);
    S.t = t;
    drawShade(stage, mapStyle.light);
    return [drawImage.mock.calls.length + fillRect.mock.calls.length > 0, at.mock.calls.length > 0];
  }
  const list = [byId('stubai')];
  it('keeps the whole map shaded while the offline renderer is loading', async () => {
    await open();
    localStorage.setItem(PACKS_KEY, '1');
    const loading = vi.spyOn(mask, 'prepare').mockReturnValue(null);
    try {
      expect(shade(withAreas({ list }, { online: false }))).toEqual([true, false]);
      expect(loading).toHaveBeenLastCalledWith(true);
      expect(shade(withAreas({ list }, { online: true }))).toEqual([false, false]);
      expect(loading).toHaveBeenLastCalledWith(false);
    } finally {
      loading.mockRestore();
    }
  });
  it('is shaded outside what the device holds for the hour, once it saved areas', async () => {
    await open();
    localStorage.setItem(PACKS_KEY, '1');
    await mask.load();
    expect([
      shade(withAreas({ list }, { savesAreas: false, online: false })),
      shade(withAreas({ list }, { online: true })),
      shade(changed({ savesAreas: true, online: false, areas: () => LOADING }, fullFeed)),
      shade(withAreas({ list }, { online: false })),
      shade(withAreas({ list }, { online: false }), 4 * 24 + NOON)
    ]).toEqual([
      [false, false],
      [false, false],
      [true, false],
      [true, true],
      [true, false]
    ]);
    localStorage.removeItem(PACKS_KEY);
    expect(shade(withAreas({ list }, { online: false }))).toEqual([false, false]);
  });
  it('is shaded over an area that holds another model than the map', async () => {
    await open();
    localStorage.setItem(PACKS_KEY, '1');
    S.model = 'icon-eu';
    await mask.load();
    expect(shade(withAreas({ list: [byId('achensee')] }, { online: false }))).toEqual([true, false]);
  });
});

describe('a starred launch', () => {
  it('starts the engine of the areas on a first star', async () => {
    const areas = vi.fn(() => ready(all));
    use(changed({ savesAreas: true, areas }, fullFeed));
    S.saved = [];
    await open('open:kreuzjoch');
    areas.mockClear();
    /* before the star's label draws, which reads the areas too */
    act('save');
    expect(areas).toHaveBeenCalled();
  });
  it('says it is saved for offline use only when its area is whole', async () => {
    const label = async (status: SavedArea['status'] | null) => {
      use(withAreas({ forLaunch: () => (status ? { ...byId('stubai'), status } : null) }));
      await open('open:elfer', 'save');
      return nameOf('[data-act=save]');
    };
    expect([await label('whole'), await label('active'), await label('stopped'), await label(null)]).toEqual([
      'Saved for offline use',
      'Saved',
      'Saved',
      'Saved'
    ]);
  });
});

describe('the status line', () => {
  const stopped = { ...byId('stubai'), status: 'stopped' } as const;
  it('tells of an area that stopped short while nothing downloads, after every forecast status', async () => {
    localStorage.setItem(PACKS_KEY, '1');
    use(withAreas({ list: [stopped], busy: false }));
    await open();
    await tap('.signal button');
    expect(find('dialog[open] [data-act="area-retry"]').textContent).toBe('Download again');
    use(withAreas({ list: [stopped], busy: true }));
    await open();
    expect(document.querySelector('.signal')).toBeNull();
    use(withAreas({ list: [stopped], busy: false }, { online: false }));
    await open();
    await tap('.signal button');
    expect(document.querySelector('[data-act="area-retry"]')).toBeNull();
  });
  it('puts a forecast status first and lists the stopped area after it', async () => {
    localStorage.setItem(PACKS_KEY, '1');
    use(withAreas({ list: [stopped], busy: false }));
    await open();
    S.model = 'arome';
    await settle();
    expect(textOf('.signal')).not.toBe('Area');
    await tap('.signal button');
    expect(textOf('dialog[open] p')).toMatch(/^Selected model .*\. Saved area stopped$/);
  });
  it('reads no areas on a device that keeps none', async () => {
    const areas = vi.fn(() => ready({ ...all, list: [stopped], busy: false }));
    use(changed({ savesAreas: true, areas }, fullFeed));
    await open();
    expect([areas.mock.calls.length, document.querySelector('.signal')]).toEqual([0, null]);
  });
});
