// @vitest-environment happy-dom
import { SCENARIOS, scenarioNote } from '@av/windgram/guide-examples';
import { act } from 'preact/test-utils';
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDismissStack } from '../../app/dismiss-stack';
import { installShortcuts } from '../../app/shortcuts';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import {
  accuracySummary,
  EXAMPLE_GROUPS,
  GUIDE_TABS,
  launchMarkerRows,
  mapFieldRows,
  mapOverlayRows,
  pointSymbolRows
} from './guide-content';
import { fieldRampCss } from './guide-visuals';
import { GuideView } from './guide-view';

describe('guide-content unit formatting and single-owner thresholds', () => {
  it('formats launch, point, field, and overlay thresholds cleanly in metric, imperial, and mixed units', () => {
    const metricLaunches = launchMarkerRows({ system: 'metric' });
    const impLaunches = launchMarkerRows({ system: 'imperial' });
    const mixedLaunches = launchMarkerRows({ system: 'imperial', wind: 'km/h', climb: 'm/s' });

    expect(metricLaunches[0]!.detail).toContain('30 km/h');
    expect(metricLaunches[0]!.detail).toContain('35 km/h');
    expect(metricLaunches[3]!.detail).toContain('Surface wind ≥ 28 km/h');
    expect(metricLaunches[3]!.detail).toContain('750 m AGL');
    expect(impLaunches[0]!.detail).toContain('19 mph');
    expect(impLaunches[3]!.detail).toContain('Surface wind ≥ 17 mph');
    expect(impLaunches[3]!.detail).toContain('2,460 ft AGL');
    expect(impLaunches[3]!.detail).not.toContain('30 ft');
    expect(mixedLaunches[0]!.detail).toContain('30 km/h');

    // Point-card gust caution is 36 km/h (23 mph, matching client-assessment.ts), hard hazard 50 km/h (32 mph).
    const metricPoints = pointSymbolRows({ system: 'metric' });
    const impPoints = pointSymbolRows({ system: 'imperial' });
    const byId = (rows: typeof metricPoints, id: string) => rows.find(r => r.id === id)!;
    expect(byId(metricPoints, 'stars').title).toBe('Stars (½–5★)');
    expect(byId(metricPoints, 'gust').body).toContain('36 km/h');
    expect(byId(metricPoints, 'gust').body).toContain('50 km/h');
    expect(byId(impPoints, 'gust').body).toContain('23 mph');
    expect(byId(impPoints, 'gust').body).toContain('32 mph');
    expect(byId(metricPoints, 'wind-low').detail).toContain('38 km/h');
    expect(byId(metricPoints, 'wind-low').detail).toContain('50 km/h');
    expect(byId(metricPoints, 'wind-aloft').title).toBe('Wind aloft / Rough aloft');
    expect(byId(metricPoints, 'wind-aloft').body).toContain('500 m AGL');
    expect(byId(metricPoints, 'wind-aloft').detail).toContain('50 km/h');
    expect(byId(metricPoints, 'wind-aloft').detail).toContain('45 km/h');
    expect(byId(metricPoints, 'wind-aloft').detail).toContain('60 km/h');
    expect(byId(metricPoints, 'shear').body).toContain('Vertical wind shear');
    expect(byId(metricPoints, 'storm').body).toContain('1★ cap');
    expect(byId(impPoints, 'storm').detail).toContain('≤ 4.5 km (2.8 mi) grids');
    expect(byId(metricPoints, 'rain').title).toBe('Precip / Showers');
    expect(byId(metricPoints, 'rain').body).toContain('0.5 mm/h');
    expect(byId(metricPoints, 'rain').detail).toContain('tapers stars down to 1★');
    expect(byId(metricPoints, 'airspace').detail).toContain('both dashed for caution');
    expect(byId(metricPoints, 'no-storm-data').title).toBe('No storm data');
    expect(byId(metricPoints, 'incomplete').detail).toContain('3★');
    expect(byId(metricPoints, 'grid-edge').title).toBe('Grid edge');
    expect(byId(metricPoints, 'grid-edge').body).toContain('15 km');

    // Visibility thresholds match the live key without "10+ km" or "6.2+ mi" double comparators.
    const metricFields = mapFieldRows({ system: 'metric' });
    const impFields = mapFieldRows({ system: 'imperial' });
    const visMetric = metricFields.find(f => f.id === 'visibility')!;
    const visImp = impFields.find(f => f.id === 'visibility')!;
    expect(visMetric.detail).toContain('Clear ≥ 10 km');
    expect(visMetric.detail).not.toContain('10+');
    expect(visImp.detail).toContain('Reduced < 3.1 mi');
    expect(visImp.detail).toContain('Clear ≥ 6.2 mi');
    expect(visImp.detail).not.toContain('6.2+');

    // Dry top imperial sink matches Windgram key (236 ft/min); Ridge matches Ridge key (200 ft/min).
    expect(impFields.find(f => f.id === 'lift')!.body).toContain('236 ft/min');
    const ridgeImp = impFields.find(f => f.id === 'ridge');
    if (ridgeImp) expect(ridgeImp.body).toContain('200 ft/min');
    const xcImp = impFields.find(f => f.id === 'xc-distance')!;
    expect(xcImp.detail).toContain('6 mi');

    // Isobars document both 2/4 hPa and synoptic 4/8 hPa steps; Convergence notes HRDPS exception.
    const overlays = mapOverlayRows({ system: 'metric' });
    const iso = overlays.find(o => o.id === 'isobars')!;
    expect(iso.body).toContain('2 hPa');
    expect(iso.body).toContain('4 / 8 hPa');
    expect(overlays.find(o => o.id === 'convergence')!.detail).toContain('except HRDPS');
    const airspace = overlays.find(o => o.id === 'airspace');
    if (airspace) expect(airspace.detail).toContain('point card airspace badge');
  });

  it('formats validated accuracy metrics and unit-aware scenario notes without knots, Celsius, or mile altitudes in imperial', () => {
    const metricAcc = accuracySummary({ system: 'metric' });
    const impAcc = accuracySummary({ system: 'imperial' });
    expect(metricAcc.cloudLead).toContain('Cloud observed');
    expect(metricAcc.cloudBase).toContain('median error 378 m, median bias +242 m high');
    expect(metricAcc.stormsDetail).toContain('unscored');
    expect(impAcc.gridNote).toContain('7 km (4.3 mi)');
    expect(impAcc.cloudBase).toContain('median error 1,240 ft, median bias +790 ft high');
    expect(impAcc.cloudBase).not.toContain('794 ft');
    expect(impAcc.cloudBase).not.toMatch(/\d\s+m\b/);

    for (const scenario of SCENARIOS) {
      const mNote = scenarioNote(scenario, { system: 'metric' });
      const iNote = scenarioNote(scenario, { system: 'imperial' });
      expect(mNote.length, scenario.id).toBeGreaterThan(10);
      expect(iNote.length, scenario.id).toBeGreaterThan(10);
      expect(mNote.endsWith('.'), scenario.id).toBe(false);
      expect(iNote.endsWith('.'), scenario.id).toBe(false);
      expect(mNote, scenario.id).not.toMatch(/\bkt\b/);
      expect(iNote, scenario.id).not.toMatch(/\bkt\b|°C|\bmi\b/);
    }
  });

  it('matches EXAMPLE_GROUPS bidirectionally against all SCENARIOS without duplicates', () => {
    const groupIds = EXAMPLE_GROUPS.flatMap(([, ids]) => ids);
    const scenarioIds = SCENARIOS.map(s => s.id);
    expect(new Set(groupIds).size).toBe(groupIds.length);
    expect(new Set(groupIds)).toEqual(new Set(scenarioIds));
  });

  it('renders distinct Visibility ramps for light Stone vs dark Slate themes', () => {
    const stone = fieldRampCss('visibility', 'stone');
    const slate = fieldRampCss('visibility', 'slate');
    expect(stone).not.toBe(slate);
  });
});

describe('GuideView dialog', () => {
  let host: HTMLDivElement;
  let opener: HTMLButtonElement;

  beforeEach(() => {
    host = document.createElement('div');
    opener = document.createElement('button');
    opener.textContent = 'Open';
    document.body.replaceChildren(opener, host);
    opener.focus();
    window.dispatchEvent(new Event('online'));
  });

  afterEach(() => {
    render(null, host);
    document.body.replaceChildren();
    window.dispatchEvent(new Event('online'));
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function mountGuide(opts?: { lat?: number; imperial?: boolean; backLabel?: string }) {
    const store = createPreviewStore(createStartup('', null, false).initial);
    if (opts?.imperial) store.writer.intent({ units: { system: 'imperial' } });
    if (opts?.lat !== undefined) store.writer.forecast({ mapCenter: { lat: opts.lat, lng: 170 } });
    const onClose = vi.fn(() => render(null, host));
    const onBack = vi.fn();
    const onHelp = vi.fn();
    act(() => render(<GuideView store={store} onClose={onClose} onBack={onBack} onHelp={onHelp} backLabel={opts?.backLabel} />, host));
    return { store, onClose, onBack, onHelp };
  }

  it('opens as an accessible modal dialog, walks all 6 tabs with keyboard and click, and returns or closes cleanly', async () => {
    const controller = new AbortController();
    const stack = createDismissStack(document, controller.signal);
    const { onClose, onBack, onHelp } = mountGuide();

    const dialog = host.querySelector<HTMLElement>('#guide-sheet')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('gd-title');
    expect(host.querySelector('#gd-panel')!.getAttribute('tabindex')).toBe('0');

    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map(t => t.textContent)).toEqual(GUIDE_TABS.map(([, label]) => label));
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');

    // Alt+ArrowRight must NOT switch tabs (browser navigation chords pass through).
    tabs[0]!.focus();
    act(() => { tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true })); });
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');

    // Unmodified ArrowRight moves to Examples and mounts all 20 synthetic cards + live Windgram SVG.
    act(() => { tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
    await vi.waitFor(() => expect(host.querySelectorAll('.gd-example-card').length).toBe(20), { timeout: 6000 });

    const toggles = [...host.querySelectorAll<HTMLButtonElement>('.gd-example-toggle')];
    expect(toggles[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(toggles[0]!.getAttribute('aria-controls')).toBe('gd-ex-spring-thermic');
    expect(toggles[1]!.getAttribute('aria-controls')).toBeNull();
    await vi.waitFor(() => expect(host.querySelector('.gd-example-chart svg.windgram')).not.toBeNull(), { timeout: 3000 });
    expect(host.querySelector('#gd-ex-readout-spring-thermic')).not.toBeNull();

    // Switching Soaring / Full height updates aria-pressed cleanly.
    const fullBtn = [...host.querySelectorAll<HTMLButtonElement>('.gd-height-switch button')].find(b => b.textContent === 'Full')!;
    expect(fullBtn.getAttribute('aria-pressed')).toBe('false');
    act(() => { fullBtn.click(); });
    expect(fullBtn.getAttribute('aria-pressed')).toBe('true');

    // Offline hides the external recorded-days anchor and shows an honest offline notice.
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(host.querySelector('.gd-gallery-link')).toBeNull();
    expect(host.querySelector('.gd-offline-note')?.textContent).toContain('Offline');
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(host.querySelector('.gd-gallery-link')).not.toBeNull();

    // Expanding a second example collapses the first and mounts the new live Windgram SVG.
    act(() => { toggles[1]!.click(); });
    expect(toggles[1]!.getAttribute('aria-expanded')).toBe('true');
    expect(toggles[0]!.getAttribute('aria-expanded')).toBe('false');
    await vi.waitFor(() => expect(host.querySelector('.gd-example-chart svg.windgram')).not.toBeNull(), { timeout: 3000 });

    // Visit Symbols: WindRose shows clean on-wind fit (no LEE / hazard), Stars shows 4½★, Incomplete shows ?, Star ribbon paints 4 swatch cells.
    act(() => { tabs[2]!.click(); });
    const rose = host.querySelector('.point-rose');
    expect(rose).not.toBeNull();
    expect(rose!.hasAttribute('data-lee')).toBe(false);
    expect(rose!.querySelector('.rose-ring[data-hazard]')).toBeNull();
    expect(host.querySelector('.gd-star-sample')?.textContent).toBe('4½★');
    expect(host.querySelector('.gd-incomplete-ring')?.textContent).toBe('?');
    const noStormRow = [...host.querySelectorAll('.gd-row')].find(el => el.textContent?.includes('No storm data'))!;
    expect(noStormRow.querySelector('.gd-badge-icon')?.getAttribute('data-tone')).toBe('hazard');
    const ribbonCells = [...host.querySelectorAll<HTMLElement>('.gd-clock-mini i')];
    expect(ribbonCells).toHaveLength(4);
    expect(ribbonCells.every(cell => Boolean(cell.style.getPropertyValue('--swatch-bg')))).toBe(true);
    expect(host.querySelectorAll('.gd-sky-cell').length).toBe(20);

    // Visit Map (with all 4 Ridge hatches + Stars hatch + list-role airspace chips), Accuracy, and Controls.
    act(() => { tabs[3]!.click(); });
    expect(host.querySelectorAll('.gd-ramp').length).toBeGreaterThanOrEqual(9);
    const airspaceList = host.querySelector('.gd-airspace-chips');
    if (airspaceList) {
      expect(airspaceList.getAttribute('role')).toBe('list');
      expect(airspaceList.querySelectorAll('[role="listitem"]')).toHaveLength(3);
    }
    const hatchesText = host.querySelector('.gd-hatch-row')?.textContent ?? '';
    expect(hatchesText).toContain('Ridge unknown');
    expect(hatchesText).toContain('Ridge too strong');

    act(() => { tabs[4]!.click(); });
    expect(host.querySelectorAll('.gd-model-row').length).toBeGreaterThanOrEqual(8);
    expect(host.querySelectorAll('.gd-bar-row').length).toBe(4);
    expect(host.querySelector('.gd-closing')).toBeNull();

    act(() => { tabs[5]!.click(); });
    const shortcutsBtn = host.querySelector<HTMLButtonElement>('.gd-shortcuts-btn');
    expect(shortcutsBtn).not.toBeNull();
    act(() => { shortcutsBtn!.click(); });
    expect(onHelp).toHaveBeenCalledOnce();

    // Back button returns to Settings.
    const backBtn = host.querySelector<HTMLButtonElement>('[aria-label="Back to Settings"]')!;
    act(() => { backBtn.click(); });
    expect(onBack).toHaveBeenCalledOnce();

    // Escape closes and restores focus to opener.
    expect(stack.closeTop(document.activeElement)).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);
    controller.abort();
  });

  it('mounts Windgram key, Wind barbs, and scroll-deferred Sounding/Meteogram keys using #gd-panel as IntersectionObserver root', async () => {
    const observed: { cb: IntersectionObserverCallback; root: Element | Document | null | undefined }[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback, init?: IntersectionObserverInit) {
        observed.push({ cb, root: init?.root });
      }
      observe() {}
      disconnect() {}
    });
    // Place a hidden point-panel Windgram key earlier in DOM order to verify zero SVG ID collision.
    const pointKey = document.createElement('div');
    pointKey.innerHTML = '<svg><defs><linearGradient id="wg-key-cu"/></defs></svg>';
    document.body.prepend(pointKey);

    mountGuide({ lat: -45, imperial: true });
    const panel = host.querySelector('#gd-panel')!;
    // Sounding and Meteogram observers wait until the tall above-the-fold Windgram key finishes rendering.
    expect(observed).toHaveLength(0);

    // Windgram key and Wind barbs mount from one shared module load; once Windgram paints, deferred Sounding/Meteogram attach observers rooted on #gd-panel.
    await vi.waitFor(() => {
      const keys = [...host.querySelectorAll<HTMLElement>('.gd-key')];
      const barbs = host.querySelector<HTMLElement>('.gd-barbs-host')!;
      expect(keys).toHaveLength(3);
      expect(keys[0]!.hidden).toBe(false);
      expect(barbs.hidden).toBe(false);
      expect(barbs.querySelectorAll('.wg-barb-item')).toHaveLength(7);
      expect(keys[1]!.hidden).toBe(true);
      expect(keys[2]!.hidden).toBe(true);
      expect(observed).toHaveLength(2);
      expect(observed.every(entry => entry.root === panel)).toBe(true);
    }, { timeout: 6000 });

    // Deferred Sounding/Meteogram wrappers must NOT report aria-busy before entering viewport.
    const wraps = [...host.querySelectorAll<HTMLElement>('.gd-key-wrap')];
    expect(wraps[2]!.hasAttribute('aria-busy')).toBe(false);
    expect(wraps[3]!.hasAttribute('aria-busy')).toBe(false);

    act(() => {
      for (const { cb } of observed) cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });

    await vi.waitFor(() => {
      const keys = [...host.querySelectorAll<HTMLElement>('.gd-key')];
      expect(keys).toHaveLength(3);
      expect(keys.every(k => !k.hidden)).toBe(true);
      expect(keys[0]!.textContent).toContain('Net climb');
      expect(keys[0]!.textContent).toContain('ft/min');
      expect(keys[0]!.querySelector('.wg-key-examples')).toBeNull();
      expect(keys[0]!.innerHTML).toContain('id="gd-windgram-key-cu"');
      expect(keys[1]!.textContent).toContain('Dew point');
      expect(keys[2]!.textContent).toContain('Temperature');
      expect(keys[2]!.textContent).not.toContain('Gust, hour max');
    }, { timeout: 6000 });

    const ids = [...document.querySelectorAll('[id]')].map(el => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('traps Tab and Shift+Tab cleanly across first, last, container, outside focus, and leaves Ctrl+Tab alone', () => {
    mountGuide();
    const dialog = host.querySelector<HTMLElement>('#guide-sheet')!;
    const backBtn = dialog.querySelector<HTMLButtonElement>('[aria-label="Back to Settings"]')!;
    const panel = dialog.querySelector<HTMLElement>('#gd-panel')!;

    backBtn.focus();
    const shiftFromFirst = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(shiftFromFirst);
    expect(shiftFromFirst.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(panel);

    const tabFromLast = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(tabFromLast);
    expect(tabFromLast.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(backBtn);

    dialog.focus();
    const shiftFromDialog = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(shiftFromDialog);
    expect(document.activeElement).toBe(panel);

    opener.focus();
    const fromOutside = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(fromOutside);
    expect(document.activeElement).toBe(backBtn);

    backBtn.focus();
    const ctrlTab = new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(ctrlTab);
    expect(ctrlTab.defaultPrevented).toBe(false);
  });

  it('blocks map and route shortcuts whether focus is inside Guide or on document.body, while Escape still closes Guide', () => {
    const controller = new AbortController();
    const stack = createDismissStack(document, controller.signal);
    const { store, onClose } = mountGuide();
    const stepFrame = vi.fn(() => true);
    const stepDay = vi.fn(() => true);
    const routeKey = vi.fn(() => true);
    const commands = {
      setPeeking: vi.fn(),
      toggleWind: vi.fn(),
      selectLayer: vi.fn(),
      selectLift: vi.fn(),
      toggleWeatherLayer: vi.fn(),
      setUnits: vi.fn(),
      setTheme: vi.fn(),
      forecastAtCenter: vi.fn(),
      setPointViewMode: vi.fn(),
      focusSearch: vi.fn(),
      toggleHelp: vi.fn(),
      toggleRoute: vi.fn()
    };
    installShortcuts({
      root: document.documentElement,
      signal: controller.signal,
      store,
      commands: commands as never,
      popovers: stack,
      point: { isOpen: () => true, back: vi.fn() },
      stepFrame,
      stepDay,
      route: { escape: () => false, key: routeKey }
    });

    const dialog = host.querySelector<HTMLElement>('#guide-sheet')!;
    const chords: KeyboardEventInit[] = [
      { key: ' ' }, { key: 'ArrowRight' }, { key: 'PageDown' }, { key: 'l' }, { key: 'w' },
      { key: 'Enter' }, { key: '1' }, { key: '3' }, { key: '?' }, { key: '/' },
      { key: 'z', ctrlKey: true }, { key: 'Delete' }, { key: 'Backspace' }
    ];
    for (const target of [dialog, document.body]) {
      for (const init of chords) {
        target.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
      }
    }
    expect(stepFrame).not.toHaveBeenCalled();
    expect(stepDay).not.toHaveBeenCalled();
    expect(routeKey).not.toHaveBeenCalled();
    for (const spy of Object.values(commands)) expect(spy).not.toHaveBeenCalled();

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(onClose).toHaveBeenCalledOnce();
    controller.abort();
  });

  it('recovers cleanly from cold-start chart-key and Examples load failures via Retry without wedging, flashing, or dropping focus', async () => {
    vi.resetModules();
    const freshStyleImport = await import('../../platform/import-with-styles');
    const freshStartup = await import('../../app/startup');
    const freshStoreMod = await import('../../stores/app-store');
    const { GuideView: FreshGuideView } = await import('./guide-view');

    let failLoad = true;
    let failSounding = true;
    const orig = freshStyleImport.importWithStyles;
    const loadSpy = vi.spyOn(freshStyleImport, 'importWithStyles').mockImplementation(async (importer, scope, shared) => {
      if (failLoad || (failSounding && scope === 'sounding')) throw new Error('dropped');
      return orig(importer, scope, shared);
    });

    const store = freshStoreMod.createPreviewStore(freshStartup.createStartup('', null, false).initial);
    act(() => render(<FreshGuideView store={store} onClose={vi.fn()} onBack={vi.fn()} onHelp={vi.fn()} />, host));
    await vi.waitFor(() => {
      const retries = host.querySelectorAll<HTMLButtonElement>('.gd-retry-btn');
      expect(retries).toHaveLength(1);
      expect(host.textContent).toContain('Could not load keys');
    }, { timeout: 3000 });
    // WindgramTab issues only one shared guide-examples load and renders no blank Sounding/Meteogram voids while failed.
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll('#gd-panel h3')).toHaveLength(0);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(host.textContent).toContain('Keys unavailable offline');
    act(() => { window.dispatchEvent(new Event('online')); });

    // Switch to Examples while cold-start (cachedMod === null) is still failing: shows failure + offline copy, zero chart cards.
    act(() => { host.querySelector<HTMLButtonElement>('#gd-tab-examples')!.click(); });
    await vi.waitFor(() => {
      expect(host.textContent).toContain('Could not load examples');
    }, { timeout: 3000 });
    expect(host.querySelectorAll('.gd-example-card')).toHaveLength(0);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(host.textContent).toContain('Examples unavailable offline');
    act(() => { window.dispatchEvent(new Event('online')); });

    // Clicking Retry after network recovers restores focus to #gd-panel and mounts all 20 example cards.
    failLoad = false;
    const examplesRetry = host.querySelector<HTMLButtonElement>('.gd-retry-btn')!;
    examplesRetry.focus();
    act(() => { examplesRetry.click(); });
    expect(document.activeElement).toBe(host.querySelector('#gd-panel'));
    await vi.waitFor(() => expect(host.querySelectorAll('.gd-example-card').length).toBe(20), { timeout: 6000 });

    // Returning to Windgram mounts Windgram key cleanly; scrolling deferred Sounding key into view fails, shows offline copy, and recovers on Retry.
    const deferredObs: IntersectionObserverCallback[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback) { deferredObs.push(cb); }
      observe() {}
      disconnect() {}
    });
    act(() => { host.querySelector<HTMLButtonElement>('#gd-tab-windgram')!.click(); });
    await vi.waitFor(() => {
      const readyKeys = [...host.querySelectorAll<HTMLElement>('.gd-key')].filter(el => !el.hidden);
      expect(readyKeys.length).toBeGreaterThanOrEqual(1);
      expect(readyKeys[0]!.textContent).toContain('Net climb');
      expect(deferredObs.length).toBe(2);
    }, { timeout: 6000 });
    act(() => {
      for (const cb of deferredObs) cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    await vi.waitFor(() => {
      expect(host.textContent).toContain('Could not load key');
    }, { timeout: 3000 });
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(host.textContent).toContain('Key unavailable offline');
    act(() => { window.dispatchEvent(new Event('online')); });

    failSounding = false;
    const soundingRetry = host.querySelector<HTMLButtonElement>('.gd-retry-btn')!;
    soundingRetry.focus();
    act(() => { soundingRetry.click(); });
    expect(document.activeElement).toBe(host.querySelector('#gd-panel'));
    await vi.waitFor(() => {
      expect(host.textContent).toContain('Dew point');
      expect(host.querySelector('.gd-retry-btn')).toBeNull();
    }, { timeout: 6000 });
  });
});
