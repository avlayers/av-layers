import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import type { SavedPlace } from '../sites/saved-places';
import type { Site, SiteCatalog } from '../sites/site-catalog';
import * as siteSearch from '../sites/site-search';
import { LaunchDirectory, type DirectoryReturn } from './launch-directory';
import { parseLaunchRoute } from './launch-route';

function makeSites(count: number, country: string, regions: readonly string[], startId = 0): Site[] {
  const sites: Site[] = [];
  for (let i = 0; i < count; i++) {
    const id = startId + i;
    const region = regions[i % regions.length]!;
    sites.push({
      name: `${country} Launch ${String(id).padStart(5, '0')}`,
      country,
      region,
      lat: 40 + (id % 500) * 0.01,
      lon: -120 + Math.floor(id / 500) * 0.01,
      altitude: 1000 + (i % 800)
    });
  }
  return sites;
}

function makeCatalog(sites: readonly Site[], places: readonly Site[] = []): SiteCatalog {
  return {
    worldLoaded: true,
    loadWorld: () => Promise.resolve(),
    loadTile: () => Promise.resolve(),
    at: () => null,
    launchAt: () => null,
    named: () => sites,
    places: () => places
  } as unknown as SiteCatalog;
}

async function flush(turns = 3): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await vi.advanceTimersByTimeAsync(100);
    await Promise.resolve();
  }
}

describe('LaunchDirectory pagination and search pre-warm', () => {
  let win: Window;
  let host: HTMLDivElement;
  let prevWindow: typeof globalThis.window;
  let prevDocument: typeof globalThis.document;
  let prevNavigator: typeof globalThis.navigator;

  beforeEach(() => {
    vi.useFakeTimers();
    win = new Window({ url: 'https://windmark.test/launches?country=FR' });
    win.setTimeout = globalThis.setTimeout.bind(globalThis) as typeof win.setTimeout;
    win.clearTimeout = globalThis.clearTimeout.bind(globalThis) as typeof win.clearTimeout;
    prevWindow = globalThis.window;
    prevDocument = globalThis.document;
    prevNavigator = globalThis.navigator;
    globalThis.window = win as unknown as typeof globalThis.window;
    const doc = win.document as unknown as Document;
    globalThis.document = doc;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });
    host = doc.createElement('div');
    doc.body.appendChild(host);
  });

  afterEach(() => {
    render(null, host);
    vi.useRealTimers();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
    win.close();
  });

  function mountDirectory(catalog: SiteCatalog, opts: { savedPlaces?: readonly SavedPlace[]; initialCountry?: string | null; initialRegion?: string | null; initialQuery?: string; resume?: DirectoryReturn; onNavigate?: (url: string, origin: DirectoryReturn) => void } = {}) {
    render(
      <LaunchDirectory
        catalog={catalog}
        savedPlaces={opts.savedPlaces ?? []}
        route={{ ...parseLaunchRoute('/launches', win.location.search), country: opts.initialCountry ?? 'FR',
          region: opts.initialRegion ?? null, query: opts.initialQuery ?? '' }}
        theme="chart"
        wgTheme="paper"
        units="metric"
        onThemeChange={() => {}}
        onWgThemeChange={() => {}}
        onUnitsChange={() => {}}
        resume={opts.resume}
        onNavigate={opts.onNavigate ?? (() => {})}
      />,
      host
    );
  }

  it('keeps an unmapped hour for a new site and withholds map links on the way', async () => {
    win.history.replaceState(null, '', '?model=gfs&run=pinned&t=2026-12-26T06:00Z&map=off');
    mountDirectory(makeCatalog(makeSites(1, 'FR', ['Savoie'])));
    await flush();
    expect(host.querySelectorAll('a[aria-disabled="true"]:not([href])')).toHaveLength(2);
    expect(new URLSearchParams(win.location.search).get('map')).toBe('off');
    const target = new URL(host.querySelector<HTMLAnchorElement>('.launch-card-link')!.href);
    expect(Object.fromEntries(target.searchParams)).toMatchObject({ model: 'gfs', run: 'pinned', t: '2026-12-26T06:00:00.000Z' });
    expect(target.searchParams.has('map')).toBe(false);
  });

  it('shows the restored model and date before opening a result, with a separate stamp across midnight', async () => {
    const sites = [{ name: 'Crown Terrace', lat: -44.98, lon: 168.86, country: 'NZ' }];
    const catalog = makeCatalog(sites);
    const savedPlaces = [{ name: 'Mt. Wilson', lat: 34.22, lon: -118.065 }];
    for (const day of [22, 23]) {
      const t = `2026-12-${day}T01:00:00.000Z`;
      win.history.replaceState(null, '', `?model=gfs&t=${t}`);
      mountDirectory(catalog, { savedPlaces, initialCountry: 'NZ' });
      await flush();
      await vi.dynamicImportSettled();
      await flush();
      const header = host.querySelector('[aria-label="Forecast time"]')!;
      expect(header.textContent).toContain('GFS');
      expect(header.querySelector('time')?.textContent).toContain(`Dec ${day} 14:00`);
      expect(host.querySelector('[aria-label="Saved places"] time')?.textContent).toContain(`Dec ${day - 1} 17:00`);
      for (const link of host.querySelectorAll<HTMLAnchorElement>('.launch-card-link')) {
        expect(new URL(link.href).searchParams.get('t')).toBe(t);
      }
    }
  });

  it('keeps saved launches ahead of the compact region selector and out of unrelated results', async () => {
    win.history.replaceState(null, '', '?country=FR&model=gfs&t=2026-12-22T12:00Z');
    const regions = Array.from({ length: 92 }, (_, i) => `Region ${i}`);
    mountDirectory(makeCatalog(makeSites(1500, 'FR', regions)), {
      savedPlaces: [{ name: 'Valley', lat: 45.78, lon: 6.22, own: true }]
    });
    await flush();
    const groups = host.querySelectorAll('[aria-label="Saved places"], .launches-region-bar');
    expect(groups).toHaveLength(2);
    expect(groups[0]!.getAttribute('aria-label')).toBe('Saved places');
    const link = groups[0]!.querySelector<HTMLAnchorElement>('.launch-card-link')!;
    expect(link.textContent).toContain('Valley');
    expect(Object.fromEntries(new URL(link.href).searchParams)).toMatchObject({ model: 'gfs', t: '2026-12-22T12:00:00.000Z' });
    expect(groups[1]!.querySelectorAll('option')).toHaveLength(93);
    const input = host.querySelector<HTMLInputElement>('.launches-search')!;
    input.value = 'Hatis';
    input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
    await flush();
    expect(host.querySelector('[aria-label="Saved places"], .launches-region-bar')).toBeNull();
  });

  it('filters saved places on-device without writing partial names to q or duplicating the public site', async () => {
    const place = { name: 'WestTow917', own: true as const, lat: 52.1452, lon: -9.9911 };
    const catalog = makeCatalog([{ ...place, name: 'WestTow917 Hill', country: 'IE' }]);
    mountDirectory(catalog, { savedPlaces: [place] });
    await flush();
    const field = host.querySelector<HTMLInputElement>('.launches-search')!;
    for (const value of ['west', 'WESTTOW917']) {
      field.value = value;
      field.dispatchEvent(new win.Event('input') as unknown as Event);
      await flush(5);
      expect(host.querySelectorAll('.launch-card')).toHaveLength(1);
      expect(host.querySelector('.launch-card-name')?.textContent).toBe(place.name);
      expect(host.textContent).not.toContain('No matching launches');
      expect(new URLSearchParams(win.location.search).has('q')).toBe(false);
      expect(host.querySelector<HTMLAnchorElement>('.launch-card-map')!.href).not.toContain(place.name);
    }
    render(null, host);
    mountDirectory(catalog, { savedPlaces: [], resume: { query: place.name, privateName: place.name } });
    const returned = host.querySelector<HTMLInputElement>('.launches-search')!;
    for (const value of ['WestTow917 ', 'WESTTOW917', 'WestTow', 'WestTow917 extra', '']) {
      returned.value = value;
      returned.dispatchEvent(new win.Event('input') as unknown as Event);
      await flush(5);
      expect(new URLSearchParams(win.location.search).has('q')).toBe(false);
    }
    returned.value = 'Boulder';
    returned.dispatchEvent(new win.Event('input') as unknown as Event);
    await flush(5);
    expect(new URLSearchParams(win.location.search).get('q')).toBe('Boulder');
  });

  it('allows a public search that starts like a private name', async () => {
    const savedPlaces = [{ name: 'WestTow917', lat: 44, lon: 6 }, { name: 'SouthTow485', lat: 45, lon: 6 }];
    mountDirectory(makeCatalog(makeSites(2, 'FR', ['Savoie'])), { savedPlaces });
    const field = host.querySelector<HTMLInputElement>('.launches-search')!;
    for (const char of 'Savoie') {
      field.value += char;
      field.dispatchEvent(new win.Event('input') as unknown as Event);
      await flush(5);
    }
    expect(host.querySelectorAll('.launch-card')).toHaveLength(2);
    expect(new URLSearchParams(win.location.search).get('q')).toBe('Savoie');
  });

  it('keeps symbol-only names private without hiding subsequent public searches', async () => {
    const pin = { name: '🏔️🔒', own: true as const, lat: 44, lon: 6 };
    const catalog = makeCatalog([]);
    const search = async (query: string) => {
      const input = host.querySelector<HTMLInputElement>('.launches-search')!;
      input.value = query;
      input.dispatchEvent(new win.Event('input') as unknown as Event);
      await flush(5);
      return new URLSearchParams(win.location.search).get('q');
    };
    mountDirectory(catalog, { savedPlaces: [pin, { ...pin, lat: 45, name: 'West' }] });
    expect(await search(pin.name)).toBeNull();
    expect(host.querySelectorAll('.launch-card')).toHaveLength(1);
    expect(host.querySelector('.launch-card-name')?.textContent).toBe(pin.name);
    expect(await search('Boulder')).toBe('Boulder');
    render(null, host);
    mountDirectory(catalog, { resume: { query: pin.name, privateName: pin.name } });
    expect(await search(pin.name + ' extra')).toBeNull();
    expect(await search('Boulder')).toBe('Boulder');
  });

  it('restores the expanded results and focuses the launch left on the second page', async () => {
    const catalog = makeCatalog(makeSites(130, 'FR', ['Savoie']));
    const open = vi.fn();
    mountDirectory(catalog, { onNavigate: open });
    await flush();
    host.querySelector<HTMLButtonElement>('.launches-more-btn')!.click();
    await flush();
    host.querySelectorAll<HTMLAnchorElement>('.launch-card-link')[65]!.click();
    render(null, host);
    mountDirectory(catalog, { resume: open.mock.calls[0]![1] });
    await flush();
    const links = host.querySelectorAll('.launch-card-link');
    expect(links).toHaveLength(120);
    expect(document.activeElement).toBe(links[65]);
    render(null, host);
    mountDirectory(catalog, { resume: open.mock.calls[0]![1], initialRegion: 'Savoie' });
    await flush();
    expect(host.querySelectorAll('.launch-card-link')).toHaveLength(60);
  });

  it('bounds initial render for a 1,500-launch country while showing full totals and all region choices', async () => {
    const regions = ['Auvergne', 'Isere', 'Savoie', 'Haute-Savoie', 'Drome', 'Hautes-Alpes'];
    const frSites = makeSites(1500, 'FR', regions);
    const catalog = makeCatalog(frSites);

    mountDirectory(catalog, { initialCountry: 'FR' });
    await flush();

    const cards = host.querySelectorAll('.launch-card');
    expect(cards.length).toBe(60);

    const totalNodes = host.querySelectorAll('*').length;
    expect(totalNodes).toBeLessThan(2000);

    // Accurate country total and region count in hero
    const heroStat = host.querySelector('.launches-hero-stat')?.textContent ?? '';
    expect(heroStat).toContain('1,500 launches');
    expect(heroStat).toContain('6 regions');

    const options = [...host.querySelectorAll<HTMLOptionElement>('.launches-region-bar option')];
    expect(options.length).toBe(regions.length + 1);
    for (const region of regions) {
      expect(options.find(option => option.value === region)?.textContent).toBe(`${region} (250)`);
    }

    // Group heading displays full region count even when sliced
    const firstGroupCount = host.querySelector('[data-directory-group] .launches-group-title .launches-count');
    expect(firstGroupCount?.textContent).toBe('250');

    // Terse Show more button with remaining count
    const showMore = host.querySelector<HTMLButtonElement>('.launches-more-btn');
    expect(showMore).toBeTruthy();
    expect(showMore?.textContent).toBe('Show more+1,440');
  });

  it('expands batches on Show more, moves focus without scroll jump, and preserves URL state', async () => {
    const sites = makeSites(130, 'FR', ['Savoie', 'Isere']);
    const catalog = makeCatalog(sites);

    mountDirectory(catalog, { initialCountry: 'FR' });
    await flush();
    await vi.advanceTimersByTimeAsync(300);
    const urlBefore = `${window.location.pathname}${window.location.search}`;

    const focusSpy = vi.spyOn(win.HTMLElement.prototype, 'focus');

    // First expansion: 60 -> 120
    const showMore = host.querySelector<HTMLButtonElement>('.launches-more-btn')!;
    expect(showMore.textContent).toBe('Show more+70');
    showMore.click();
    await flush();

    const cardsAfterFirst = host.querySelectorAll('.launch-card');
    expect(cardsAfterFirst.length).toBe(120);
    const linksAfterFirst = host.querySelectorAll<HTMLAnchorElement>('[data-directory-group] .launch-card-link');
    expect(document.activeElement).toBe(linksAfterFirst[60]);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

    const showMoreSecond = host.querySelector<HTMLButtonElement>('.launches-more-btn')!;
    expect(showMoreSecond.textContent).toBe('Show more+10');

    // Final expansion: 120 -> 130 (button disappears, focus moves to 121st card without losing focus)
    focusSpy.mockClear();
    showMoreSecond.click();
    await flush();

    expect(host.querySelectorAll('.launch-card').length).toBe(130);
    expect(host.querySelector('.launches-more-btn')).toBeNull();
    const linksAfterSecond = host.querySelectorAll<HTMLAnchorElement>('[data-directory-group] .launch-card-link');
    expect(document.activeElement).toBe(linksAfterSecond[120]);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

    // URL state unchanged across expansions
    await vi.advanceTimersByTimeAsync(300);
    expect(`${window.location.pathname}${window.location.search}`).toBe(urlBefore);
  });

  it('resets and bounds pagination when selecting a region or changing country', async () => {
    const frSites = [
      ...makeSites(150, 'FR', ['Savoie'], 0),
      ...makeSites(40, 'FR', ['Drome'], 150)
    ];
    const usSites = makeSites(120, 'US', ['California', 'Utah'], 300);
    const catalog = makeCatalog([...frSites, ...usSites]);

    mountDirectory(catalog, { initialCountry: 'FR' });
    await flush();

    // Expand FR to 120 cards
    host.querySelector<HTMLButtonElement>('.launches-more-btn')!.click();
    await flush();
    expect(host.querySelectorAll('.launch-card').length).toBe(120);

    // Click Savoie (150 sites) -> resets to 60 with +90 remaining
    const region = host.querySelector<HTMLSelectElement>('.launches-region-bar')!;
    const choose = (name: string) => {
      region.value = name;
      region.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
    };
    choose('Savoie');
    await flush();

    expect(host.querySelectorAll('.launch-card').length).toBe(60);
    expect(host.querySelector('.launches-more-btn')?.textContent).toBe('Show more+90');

    // Click Drome (40 sites) -> shows all 40 with no Show more button
    choose('Drome');
    await flush();

    expect(host.querySelectorAll('.launch-card').length).toBe(40);
    expect(host.querySelector('.launches-more-btn')).toBeNull();

    // Expand Savoie to 120, round-trip to Drome without expanding, then back to Savoie -> resets to 60
    choose('Savoie');
    await flush();
    host.querySelector<HTMLButtonElement>('.launches-more-btn')!.click();
    await flush();
    expect(host.querySelectorAll('.launch-card').length).toBe(120);

    choose('Drome');
    await flush();
    choose('Savoie');
    await flush();
    expect(host.querySelectorAll('.launch-card').length).toBe(60);
    expect(host.querySelector('.launches-more-btn')?.textContent).toBe('Show more+90');

    // Expand Savoie to 120, then switch country to US -> resets to 60
    host.querySelector<HTMLButtonElement>('.launches-more-btn')!.click();
    await flush();
    expect(host.querySelectorAll('.launch-card').length).toBe(120);

    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Country"]')!;
    select.value = 'US';
    select.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
    await flush();

    expect(host.querySelector('.launches-h1')?.textContent).toBe('United States');
    expect(host.querySelectorAll('.launch-card').length).toBe(60);
    expect(host.querySelector('.launches-more-btn')?.textContent).toBe('Show more+60');
  });

  it('pages Armenia before Colombian town hits, keeping the query on a country change', async () => {
    const displayName = Intl.DisplayNames.prototype.of;
    vi.spyOn(Intl.DisplayNames.prototype, 'of').mockImplementation(function (this: Intl.DisplayNames, code: string) {
      return code === 'AM' && this.resolvedOptions().locale !== 'en' ? 'Arménie' : displayName.call(this, code);
    });
    const armenia = makeSites(35, 'AM', ['Kotayk']);
    const colombia = { name: 'Calarcá', country: 'CO', lat: 4.5, lon: -75.6 };
    const towns = ['Armenia', 'Armenia Norte'].map(name => ({ ...colombia, name }));
    const catalog = makeCatalog([colombia, ...armenia], towns);
    Object.assign(catalog, {
      worldLoaded: false,
      async loadWorld() { Object.assign(catalog, { worldLoaded: true }); }
    });
    mountDirectory(catalog, { initialCountry: 'AM', initialQuery: 'Armenia' });
    await flush();

    expect(host.querySelectorAll('.launch-card')).toHaveLength(24);
    host.querySelector<HTMLButtonElement>('.launches-more-btn')!.click();
    await flush();
    const groups = host.querySelectorAll('[data-directory-group]');
    expect(groups[0]?.querySelectorAll('.launch-card')).toHaveLength(35);
    expect(groups[1]?.textContent).toContain('Worldwide');
    expect(groups[1]?.querySelectorAll('.launch-card')).toHaveLength(1);
    expect(document.activeElement).toBe(host.querySelectorAll('.launch-card-link')[24]);

    const country = host.querySelector<HTMLSelectElement>('select[aria-label="Country"]')!;
    country.value = 'CO';
    country.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
    await flush();
    expect(host.querySelector('.launch-card-name')?.textContent).toBe('Calarcá');
    expect(host.querySelectorAll('.launch-card')).toHaveLength(24);
    expect(new URLSearchParams(window.location.search).get('q')).toBe('Armenia');
  });

  it('paginates all 34 Otago launches and finds Hatis worldwide from the US', async () => {
    const sites = [...makeSites(34, 'NZ', ['Otago']), ...makeSites(1, 'US', ['Nevada'], 40),
      { name: 'Hatis', country: 'AM', lat: 40.3, lon: 44.7 }];
    mountDirectory(makeCatalog(sites), { initialCountry: 'US', initialQuery: 'Otago' });
    await flush();
    host.querySelector<HTMLButtonElement>('.launches-more-btn')!.click();
    await flush();
    expect(host.querySelectorAll('.launch-card')).toHaveLength(34);
    const input = host.querySelector<HTMLInputElement>('.launches-search')!;
    input.value = 'Hatis';
    input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
    await flush();
    expect(host.querySelector('.launch-card-name')?.textContent).toBe('Hatis');
    expect(host.querySelector('.launches-group-title')?.textContent).toContain('Worldwide');
  });

  it.each(['40.3, 44.7', 'https://www.google.com/maps/@40.3,44.7,14z'])('links %s to the point forecast', async initialQuery => {
    mountDirectory(makeCatalog([]), { initialQuery });
    await flush();
    expect(host.querySelector('.launch-card-link')?.getAttribute('href')).toContain('/launches/@40.30000,44.70000');
    expect(host.querySelector('.launch-card-name')?.textContent).toBe('@40.30000,44.70000');
  });

  it('searches all 14,627 catalog rows immediately regardless of pagination', async () => {
    const sites = makeSites(14_626, 'FR', ['Savoie', 'Isere', 'Drome']);
    const needle: Site = {
      name: 'Col du Galibier',
      country: 'CH',
      region: 'Valais',
      lat: 46.123,
      lon: 7.456,
      altitude: 2642
    };
    const allSites = [...sites, needle];
    expect(allSites.length).toBe(14_627);

    mountDirectory(makeCatalog(allSites), { initialCountry: 'FR' });
    await flush();

    // Initial browse view is bounded to 60 cards
    expect(host.querySelectorAll('.launch-card').length).toBe(60);

    // Typing finds the 14,627th row in another country immediately
    const input = host.querySelector<HTMLInputElement>('.launches-search')!;
    input.value = 'Galibier';
    input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
    await flush();

    const cards = [...host.querySelectorAll('.launch-card-name')].map(el => el.textContent);
    expect(cards).toContain('Col du Galibier');
    expect(host.querySelector('.launches-more-btn')).toBeNull();
  });

  it('pre-warms prepareSearch in an idle callback after mount and cancels on unmount', async () => {
    const sites = makeSites(80, 'FR', ['Savoie']);
    const places: Site[] = [{ name: 'Annecy', country: 'FR', region: 'Haute-Savoie', lat: 45.9, lon: 6.12 }];
    const prepareSpy = vi.spyOn(siteSearch, 'prepareSearch');

    let idleCb: (() => void) | null = null;
    const cancelIdle = vi.fn();
    Object.defineProperty(window, 'requestIdleCallback', {
      value: vi.fn((cb: () => void) => {
        idleCb = cb;
        return 42;
      }),
      configurable: true
    });
    Object.defineProperty(window, 'cancelIdleCallback', {
      value: cancelIdle,
      configurable: true
    });

    mountDirectory(makeCatalog(sites, places), { initialCountry: 'FR' });
    await flush();

    // Not called synchronously during initial render
    expect(prepareSpy).not.toHaveBeenCalled();
    expect(idleCb).toBeTypeOf('function');

    // Fires when idle callback runs
    idleCb!();
    expect(prepareSpy).toHaveBeenCalledWith(sites, expect.any(Function));
    expect(prepareSpy).toHaveBeenCalledWith(places);

    // Unmount cancels scheduled idle callback
    render(null, host);
    expect(cancelIdle).toHaveBeenCalledWith(42);
  });

  it('clears pending Show more focus when search is typed immediately and keeps focus on search after clearing', async () => {
    const sites = makeSites(130, 'FR', ['Savoie']);
    mountDirectory(makeCatalog(sites), { initialCountry: 'FR' });
    await flush();

    const showMore = host.querySelector<HTMLButtonElement>('.launches-more-btn')!;
    const input = host.querySelector<HTMLInputElement>('.launches-search')!;

    // Click Show more and immediately type into search before flushing
    showMore.click();
    input.focus();
    input.value = '00001';
    input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
    await flush();

    expect(document.activeElement).toBe(input);

    // Clear search -> focus remains on search input and is not stolen by a stale pendingFocusRef
    const clearBtn = host.querySelector<HTMLButtonElement>('.launches-search-clear')!;
    clearBtn.click();
    await flush();

    expect(document.activeElement).toBe(input);
  });

  it('falls back to a 300ms timer for prepareSearch when requestIdleCallback is unavailable and cancels on unmount', async () => {
    const sites = makeSites(80, 'FR', ['Savoie']);
    const places: Site[] = [{ name: 'Annecy', country: 'FR', region: 'Haute-Savoie', lat: 45.9, lon: 6.12 }];
    const prepareSpy = vi.spyOn(siteSearch, 'prepareSearch');

    Object.defineProperty(window, 'requestIdleCallback', { value: undefined, configurable: true });
    Object.defineProperty(window, 'cancelIdleCallback', { value: undefined, configurable: true });

    let nextTimerId = 100;
    const timers = new Map<number, { fn: () => void; ms: number }>();
    const setTimerSpy = vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const id = ++nextTimerId;
      timers.set(id, { fn, ms: ms ?? 0 });
      return id;
    }) as unknown as typeof window.setTimeout);
    const clearTimerSpy = vi.spyOn(window, 'clearTimeout').mockImplementation((id?: unknown) => {
      if (typeof id === 'number') timers.delete(id);
    });

    // Mount and unmount before firing -> 300ms timer is cancelled and prepareSearch does not run
    mountDirectory(makeCatalog(sites, places), { initialCountry: 'FR' });
    await flush();
    const warmEntry = [...timers.entries()].find(([, t]) => t.ms === 300);
    expect(warmEntry).toBeDefined();
    expect(prepareSpy).not.toHaveBeenCalled();

    const [firstTimerId] = warmEntry!;
    render(null, host);
    expect(clearTimerSpy).toHaveBeenCalledWith(firstTimerId);
    expect(timers.has(firstTimerId)).toBe(false);
    expect(prepareSpy).not.toHaveBeenCalled();

    // Mount again and fire the 300ms fallback timer
    setTimerSpy.mockClear();
    mountDirectory(makeCatalog(sites, places), { initialCountry: 'FR' });
    await flush();
    const secondWarm = [...timers.entries()].find(([, t]) => t.ms === 300);
    expect(secondWarm).toBeDefined();
    secondWarm![1].fn();
    expect(prepareSpy).toHaveBeenCalledWith(sites, expect.any(Function));
    expect(prepareSpy).toHaveBeenCalledWith(places);
  });

  it('restores initialRegion and syncs selectedRegion to ?region= via replaceState before navigating', async () => {
    const sites = makeSites(10, 'FR', ['Savoie', 'Haute-Savoie']);
    const onNavigate = vi.fn();
    const replaceSpy = vi.spyOn(win.history, 'replaceState');
    mountDirectory(makeCatalog(sites), { initialCountry: 'FR', initialRegion: 'Haute-Savoie', onNavigate });
    await flush();

    const region = host.querySelector<HTMLSelectElement>('.launches-region-bar')!;
    expect(region.value).toBe('Haute-Savoie');
    region.value = 'Savoie';
    region.dispatchEvent(new win.Event('change') as unknown as Event);
    await flush();
    host.querySelector<HTMLAnchorElement>('.launch-card-link')!.click();
    expect(replaceSpy).toHaveBeenCalled();
    expect(new URLSearchParams(win.location.search).get('region')).toBe('Savoie');
    expect(onNavigate).toHaveBeenCalledOnce();
  });
});
