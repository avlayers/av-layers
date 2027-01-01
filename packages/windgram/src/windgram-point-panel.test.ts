// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { heights } from '@av/tokens';
import { SCALE_H } from '@av/charts';
import { disposePointWindgram, renderPointWindgram, showPointPanel, type PointCompareView } from './point-windgram.ts';
import type { ChartLaunch } from './view.ts';
import { resolveStitchedDayWindow } from './point-view-mode.ts';
import { soundingKeyMarkup, windgramKeyMarkup } from './windgram-key.ts';
import { add, fixture, merged, point } from '~tests/windgram-harness.ts';

/** Width and height of the drawn Windgram, px. */
const sizeOf = (host: Element) => { const svg = host.querySelector('.wg-drawing svg'); return svg && [svg.getAttribute('width'), svg.getAttribute('height')].map(Number); };
const keyHost = (el: Element) => (key: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));

describe('Point windgram panel', () => {
  it('keeps the chart hidden when only surface visibility is available', () => {
    const { build, profile } = fixture([14]);
    const root = document.createElement('div');
    const temperature = profile.frames[0]!.layers['sfc-temp-c']!;
    const visibility = { ...temperature, value: 2000 };
    const render = (cell: typeof temperature) => {
      const frame = { ...build.manifest.frames[0]!, layers: { visibility, 'sfc-temp-c': cell } };
      renderPointWindgram(root, { frames: [frame] }, build, {
        point, frameId: frame.id, unitSystem: 'metric', totalFrames: 1, loading: false, onFrame: vi.fn()
      });
      return root.querySelector<HTMLElement>('.av-windgram-host')!;
    };
    expect(showPointPanel(root, 'sounding')).toBeUndefined();
    expect(render({ ...temperature, status: 'unavailable', value: null }).hidden).toBe(true);
    expect(showPointPanel(root, 'meteogram')).toBe(false);
    expect(render(temperature).hidden).toBe(false);
    expect(showPointPanel(root, 'sounding')).toBe(false);
    expect(showPointPanel(root, 'models')).toBe(false);
    disposePointWindgram(root);
    expect(showPointPanel(root, 'windgram')).toBeUndefined();
  });

  it('is as high as wide up to its cap in the card, and fills the box under [data-wg-fit]', () => {
    const other = new Window();
    vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight: '400px' }) as never);
    const { build, sample, profile } = fixture([14, 15]);
    const container = other.document.createElement('div') as unknown as HTMLElement;
    const render = () => renderPointWindgram(container, { frames: merged({ sample, profile }) }, build, { point, frameId: 'f014', unitSystem: 'metric', viewMode: '1d', totalFrames: 2, onFrame: vi.fn() });
    const sized = (width: number) => {
      render();
      const host = container.querySelector<HTMLElement>('.av-windgram-host')!;
      Object.defineProperty(host, 'clientWidth', { configurable: true, value: width });
      render();
      const [w, h] = sizeOf(host)!;
      return [w, h! + heights.values + SCALE_H];
    };
    expect(sized(350)).toEqual([350, 350]);
    expect(sized(900)).toEqual([900, 400]);
    disposePointWindgram(container);
    container.setAttribute('data-wg-fit', '');
    expect(sized(350)).toEqual([350, 400]);
    disposePointWindgram(container);
  });

  it('draws the launch once its height arrives', () => {
    const { build, sample, profile } = fixture([14, 15]);
    const root = document.createElement('div');
    const render = (launch?: ChartLaunch) => renderPointWindgram(root, { frames: merged({ sample, profile }) }, build,
      { point, frameId: 'f014', unitSystem: 'metric', viewMode: '1d', totalFrames: 2, launch, onFrame: vi.fn() });
    render();
    const above = () => root.querySelector('.av-windgram-host [data-act="above"]');
    expect(above()).toBeNull();
    render({ name: 'Ridge', altitude: 1000, wind: 0b10 });
    expect(above()).not.toBeNull();
    expect(root.querySelector('.values b')!.textContent).toBe('1000 m MSL');
    disposePointWindgram(root);
  });

  it('keeps the drawing while later days load, draws again for another size, and steps on to the next day', async () => {
    // The panel lives in another window's document, so it must reach layout through its own container.
    const other = new Window();
    let resizeCallback: (() => void) | null = null;
    const disconnected = vi.fn();
    vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight: '50%' }) as never);
    Object.assign(other, {
      ResizeObserver: class {
        constructor(callback: () => void) { resizeCallback = callback; }
        observe(): void {}
        disconnect(): void { disconnected(); }
      },
    });
    const { build, sample, profile } = fixture([14, 15, 29, 38, 39]);
    const frames = merged({ sample, profile });
    const container = other.document.createElement('div') as unknown as HTMLElement;
    const onFrame = vi.fn();
    const render = (frameId: string, shown: typeof frames, loading = false) =>
      renderPointWindgram(container, { frames: shown }, build, { point, frameId, unitSystem: 'metric', viewMode: '1d', totalFrames: 5, loading, onFrame });

    render('f014', frames.slice(0, 2), true);
    const host = container.querySelector<HTMLElement>('.av-windgram-host')!;
    expect(host.ownerDocument).toBe(other.document);
    const sky = () => host.querySelector('.sky-days');
    const drawn = sky();
    expect(drawn).not.toBeNull();
    const update = render('f014', frames);
    expect(sky()).toBe(drawn);

    // An hour with no usable lift keeps the lift summary hidden.
    frames[1].layers['usable-lift-msl'] = { ...frames[1].layers['usable-lift-msl']!, value: null, status: 'no-usable-lift' };
    frames[1].layers['usable-lift-agl'] = { ...frames[1].layers['usable-lift-agl']!, value: 0, status: 'no-usable-lift' };
    render('f015', frames);
    expect(container.querySelector<HTMLElement>('.av-windgram-lift-summary')!.hidden).toBe(true);
    update('f014');

    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 640 });
    resizeCallback!();
    expect(sizeOf(host)![0]).toBe(640);

    const press = keyHost(host);
    let frameId = 'f014';
    for (let count = 0; count < 6 && frameId !== 'f038'; count++) {
      onFrame.mockClear();
      press('ArrowRight');
      frameId = String(onFrame.mock.calls.at(-1)?.[0] ?? frameId);
      update(frameId);
    }
    expect(frameId).toBe('f038');
    disposePointWindgram(container);
    expect(disconnected).toHaveBeenCalledOnce();
    await other.happyDOM.close();
  });

  it('names climb rates and winds in the pilot\'s units in both keys', () => {
    const key = (markup: string) => {
      const root = document.createElement('div');
      root.innerHTML = markup;
      return root;
    };
    const metric = key(windgramKeyMarkup('metric', 'navy', false)), mixed = key(windgramKeyMarkup({ system: 'metric', wind: 'mph' }, 'paper', true));
    expect([...metric.querySelectorAll('[role=listitem]')].map(step => step.textContent)).toEqual(['0', '0.8', '1.5', '2.5', '3.5', '4.5']);
    expect(metric.textContent).toContain('Climb (m/s)');
    expect(metric.textContent).toContain('Wind (km/h)');
    expect(mixed.textContent).toContain('Wind (mph)');
    expect(metric.querySelector('.windgram-legend')!.getAttribute('data-look')).toBe('dark');
    expect(mixed.querySelector('.windgram-legend')!.getAttribute('data-look')).toBe('light');
    expect(key(soundingKeyMarkup('imperial', 'window')).textContent).toContain('Wind (mph)');
    // The Guide can open over a card with a key: a shared id would leave its patterns empty.
    const ids = [metric, mixed].flatMap(part => [...part.querySelectorAll('[id]')].map(({ id }) => id));
    expect(ids.length).toBeGreaterThan(10);
    expect(new Set(ids).size).toBe(ids.length);
    // No quantity of an explanation is left without its unit.
    expect(metric.innerHTML).not.toMatch(/\{\w+\}/);
  });

  it('keeps a night hour selected, reads its own values and stops at the ends of the run', () => {
    // Asia/Yerevan (UTC+4): f001 05:00 (pre-sunrise), f006 10:00, f009 13:00, f012 16:00, f018 22:00 (post-sunset).
    const fix = fixture([1, 6, 9, 12, 18], 5), frames = merged(fix), armPoint = { lat: 40.18, lon: 44.51 };
    // Only f018 has a gust of 9 m/s, so another hour in its place shows.
    add(frames[4], { 'wind-10m-u': -3, 'wind-10m-v': 0, 'wind-gust-10m': 9 });
    const stepped: string[] = [], root = document.createElement('div');
    const handle = renderPointWindgram(root, { frames }, fix.build, {
      point: armPoint, frameId: 'f018', mapFrameId: 'f018', unitSystem: 'metric', viewMode: '1d', onFrame: id => stepped.push(id),
    });
    const timeLine = root.querySelector<HTMLElement>('.av-point-time')!, host = root.querySelector('.av-windgram-host')!;
    const readout = () => root.querySelector('.av-windgram-panel > .sr-only')!.textContent, press = keyHost(host);

    // The Windgram has no 22:00: no time line in it, the time on the values line and above it.
    expect([timeLine.hidden, timeLine.hasAttribute('data-split-time')]).toEqual([false, false]);
    expect(timeLine.textContent).toContain('22:00');
    expect(host.querySelector('.values time')!.textContent).toBe('22:00');
    expect(host.querySelector('.time-line')).toBeNull();
    expect(readout()).toContain('22:00');
    expect(readout()).toContain('Wind from E 11 gusts (33) km/h');
    press('ArrowRight');
    expect(stepped).toEqual([]);
    press('ArrowLeft');
    expect(stepped.splice(0)).toEqual(['f012']);
    // Before sunrise: nothing earlier, then the first hour of the day.
    handle('f001', 'metric', 'f018');
    expect(timeLine.hasAttribute('data-split-time')).toBe(true);
    handle('f001', 'metric', 'f001');
    expect([timeLine.hidden, timeLine.hasAttribute('data-split-time')]).toEqual([false, false]);
    expect(readout()).toContain('05:00');
    press('ArrowLeft');
    expect(stepped).toEqual([]);
    press('ArrowRight');
    expect(stepped).toEqual(['f006']);
    handle('f012', 'metric', 'f001');
    expect(timeLine.hidden).toBe(false);
    expect(timeLine.textContent).toMatch(/^GFS · Point .+ 16:00 · Map .+ 05:00$/);
    expect(host.querySelector('.time-line')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[data-point-view="meteogram"]')!.click();
    expect([timeLine.hidden, timeLine.hasAttribute('data-split-time')]).toEqual([false, true]);
    handle('f012', 'metric', 'f012');
    expect(timeLine.hidden).toBe(true);
    disposePointWindgram(root);
  });

  it('opens a day of three with its button, and names the best one', () => {
    const fix = fixture([14, 16, 18, 20, 38, 40, 42, 44, 62, 64, 66, 68], 12), frames = merged(fix);
    for (const [i, frame] of frames.entries()) add(frame, { 'star-rating': i > 3 && i < 8 ? 4 : 2, 'star-rating-reason': 3 });
    const root = document.createElement('div'), onViewModeChange = vi.fn(), onFrame = vi.fn();
    renderPointWindgram(root, { frames }, fix.build, { point, frameId: frames[0].id, unitSystem: 'metric', viewMode: '3d', onFrame, onViewModeChange });
    const days = [...root.querySelectorAll<HTMLButtonElement>('button.wg-day')];
    expect(days).toHaveLength(3);
    expect(days.map(day => day.getAttribute('aria-label')!.endsWith(', best day'))).toEqual([false, true, false]);
    expect([...root.querySelectorAll('.day-name')].filter(name => name.textContent!.startsWith('★'))).toHaveLength(1);
    days[1]!.click();
    expect(onViewModeChange).toHaveBeenCalledWith('1d');
    expect(frames.slice(4, 8).map(frame => frame.id)).toContain(onFrame.mock.calls[0]![0]);
    disposePointWindgram(root);
  });
});

describe('Point windgram Models view', () => {
  function panel(compare?: PointCompareView, viewMode?: '1d' | '3d') {
    // Four days of daylight hours at a point in New York's zone.
    const fix = fixture([14, 16, 18, 20, 38, 40, 42, 44, 62, 64, 66, 68, 86, 88, 90], 15);
    const frames = merged(fix);
    const days = [...new Set(fix.forecast(frames).hours.map(hour => hour.validAt.slice(0, 10)))];
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ maxHeight: '300px' } as CSSStyleDeclaration);
    const root = document.createElement('div'), onViewModeChange = vi.fn();
    const render = () => renderPointWindgram(root, { frames }, fix.build,
      { point, frameId: frames[0].id, unitSystem: 'metric', onFrame: vi.fn(), onViewModeChange, compare, viewMode });
    render();
    const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
    return {
      render, onViewModeChange, days, chart: find('.av-windgram-host'), models: find('.av-windgram-compare'),
      button: (view: string) => find(`[data-point-view="${view}"]`),
    };
  }
  const compareView = (open = false) => {
    let isOpen = open;
    return { isOpen: () => isOpen, show: vi.fn(() => { isOpen = true; }), close: vi.fn(() => { isOpen = false; }) } satisfies PointCompareView;
  };

  it('has no Models button without a comparison', () => {
    expect(panel().button('models').hidden).toBe(true);
  });

  it('swaps the chart for the comparison of the 3-day window and back', () => {
    const compare = compareView(), view = panel(compare, '1d'), win = resolveStitchedDayWindow(view.days, { focusDayKey: view.days[0] });
    expect(view.button('models').hidden).toBe(false);
    expect(view.models.hidden).toBe(true);
    view.button('models').click();
    // Models reads the 3-day window but keeps 1-Day as the pilot's day view.
    expect(view.onViewModeChange).not.toHaveBeenCalled();
    expect(compare.show).toHaveBeenLastCalledWith(view.models, win.windowDays, 'America/New_York');
    expect([view.chart.hidden, view.models.hidden]).toEqual([true, false]);
    expect(view.button('models').ariaPressed).toBe('true');
    // Models toggles: a second press brings the chart back.
    view.button('models').click();
    expect(compare.close).toHaveBeenCalledOnce();
    expect([view.chart.hidden, view.models.hidden]).toEqual([false, true]);
    expect(view.button('models').ariaPressed).toBe('false');
    expect(view.onViewModeChange).not.toHaveBeenCalled();
  });

  it('lays Models over a fitted chart and keeps the card chart height across fit', () => {
    const view = panel(compareView(), '1d'), root = view.chart.closest('.av-point-series')!.parentElement!;
    const box = (height: number) => Object.defineProperty(view.chart, 'offsetHeight', { configurable: true, value: height });
    box(300);
    view.render();
    // Entering fit: the chart's box grows before the next draw.
    root.setAttribute('data-wg-fit', '');
    box(600);
    view.button('models').click();
    expect([view.chart.hidden, view.chart.inert, view.models.hidden, view.models.style.minHeight]).toEqual([false, true, false, '']);
    // Under Models the fitted chart redraws only for a new box.
    const drawn = view.chart.querySelector('.sky-days');
    view.render();
    expect(view.chart.querySelector('.sky-days')).toBe(drawn);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ maxHeight: '320px' } as CSSStyleDeclaration);
    view.render();
    expect(sizeOf(view.chart)![1]).toBe(320 - heights.values);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ maxHeight: '300px' } as CSSStyleDeclaration);
    // Leaving fit with Models open: the card keeps its own chart height, never the fitted one.
    root.removeAttribute('data-wg-fit');
    view.render();
    expect([view.chart.hidden, view.models.style.minHeight]).toEqual([true, '300px']);
  });

  it('reopens on the Models view the comparison says is open', () => {
    const compare = compareView(true), view = panel(compare, '3d');
    expect(compare.show).toHaveBeenCalledOnce();
    expect(view.chart.hidden).toBe(true);
    // Redrawing the same panel keeps it open.
    view.render();
    expect(compare.close).not.toHaveBeenCalled();
    expect(view.chart.hidden).toBe(true);
    // The host closing it, for a day view picked with a shortcut, brings the chart back on the next redraw.
    compare.close();
    view.render();
    expect([view.chart.hidden, view.models.hidden]).toEqual([false, true]);
  });

  it('offers day views only on a multi-day run, and keeps Models on a one-day run', async () => {
    const { buildPointPanel } = await import('./point-panel-dom.ts');
    const parts = (multiDay: boolean) => buildPointPanel(document, document.createElement('div'), 'x', multiDay, true);
    expect([parts(false).bar.getAttribute('data-day-views'), parts(false).compareBtn.hidden]).toEqual([null, false]);
    expect(parts(true).bar.getAttribute('data-day-views')).toBe('');
  });

  it('places the bar in the host it is given and takes it back when the panel goes', () => {
    const fix = fixture([14, 16, 18], 3);
    const frames = merged(fix);
    const root = document.createElement('div'), barHost = document.createElement('div');
    renderPointWindgram(root, { frames }, fix.build, { point, frameId: frames[0].id, unitSystem: 'metric', onFrame: vi.fn(), barHost });
    expect([...barHost.children].map(el => el.className)).toEqual(['av-windgram-bar']);
    expect(root.querySelector('.av-windgram-bar')).toBeNull();
    disposePointWindgram(root);
    expect(barHost.children).toHaveLength(0);
  });
});

describe('Point windgram Sounding view', () => {
  function panel(compare?: PointCompareView, viewMode: '1d' | '3d' = '1d') {
    // The second day runs to 14:00: a run's last day needs 3 h of daylight to make a forecast day.
    const fix = fixture([14, 16, 18, 20, 38, 40, 42], 7);
    const frames = merged(fix);
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ maxHeight: '300px' } as CSSStyleDeclaration);
    const root = document.createElement('div'), onFrame = vi.fn();
    const render = (mode = viewMode) => renderPointWindgram(root, { frames }, fix.build,
      { point, frameId: frames[1].id, unitSystem: 'metric', onFrame, compare, viewMode: mode });
    render();
    const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
    return { root, render, onFrame, frames, chart: find('.av-windgram-host'), sounding: find('.av-windgram-sounding'),
      button: (view: string) => find(`[data-point-view="${view}"]`), key: find('.av-windgram-key-btn') };
  }
  const compareView = () => {
    let isOpen = false;
    return { isOpen: () => isOpen, show: vi.fn(() => { isOpen = true; }), close: vi.fn(() => { isOpen = false; }) } satisfies PointCompareView;
  };

  it('selects views directly, leaving the Models toggle to its button', () => {
    const compare = compareView(), view = panel(compare), click = vi.fn();
    view.root.addEventListener('click', click);
    expect(showPointPanel(view.root, 'models')).toBe(true);
    expect(showPointPanel(view.root, 'models')).toBe(true);
    expect(compare.show).toHaveBeenCalledTimes(1);
    expect(showPointPanel(view.root, 'sounding')).toBe(true);
    expect(compare.close).toHaveBeenCalledTimes(1);
    expect(view.sounding.hidden).toBe(false);
    expect(click).not.toHaveBeenCalled();
    expect(showPointPanel(view.root, 'models')).toBe(true);
    view.button('models').click();
    expect(view.chart.hidden).toBe(false);
    disposePointWindgram(view.root);
  });

  it('swaps the chart for the selected hour\'s sounding and back, with its own key', () => {
    const view = panel();
    expect([view.sounding.hidden, view.button('sounding').ariaPressed, view.key.ariaLabel]).toEqual([true, 'false', 'Windgram key']);
    view.button('sounding').click();
    expect([view.chart.hidden, view.chart.inert, view.sounding.hidden, view.button('sounding').ariaPressed]).toEqual([true, true, false, 'true']);
    expect(view.sounding.querySelector('.wg-sounding-hour')!.textContent).toMatch(/^\w{3} \d{2}:00$/);
    expect(view.sounding.querySelector('.curve')).not.toBeNull();
    expect(view.key.ariaLabel).toBe('Sounding key');
    // A redraw (a new chunk, a theme) keeps it open; the steps move the hour.
    view.render();
    expect(view.sounding.hidden).toBe(false);
    view.sounding.querySelector<HTMLElement>('.wg-sounding-head button:last-child')!.click();
    expect(view.onFrame).toHaveBeenCalledWith(view.frames[2].id);
    view.button('windgram').click();
    expect([view.chart.hidden, view.sounding.hidden, view.key.ariaLabel, view.button('windgram').ariaPressed]).toEqual([false, true, 'Windgram key', 'true']);
  });

  it('swaps the chart for the Meteogram of the day view, keeps it across day views, and steps every hour', async () => {
    const view = panel(), meteogram = view.root.querySelector<HTMLElement>('.av-windgram-meteogram')!;
    view.button('meteogram').click();
    await vi.dynamicImportSettled();
    expect([view.chart.hidden, meteogram.hidden, view.button('meteogram').ariaPressed, view.button('windgram').ariaPressed, view.key.ariaLabel])
      .toEqual([true, false, 'true', 'false', 'Meteogram key']);
    expect(meteogram.querySelector('svg.wg-meteogram')).not.toBeNull();
    expect(meteogram.querySelector('[data-mg-cursor] .wg-mg-cursor')).not.toBeNull();
    expect(view.root.querySelector('.av-windgram-panel > .sr-only')?.textContent).toMatch(/^\w{3} \d{2}:00, (temperature|precipitation|cloud|wind)/);
    meteogram.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(view.onFrame).toHaveBeenLastCalledWith(view.frames[2].id);
    meteogram.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    expect(view.onFrame).toHaveBeenLastCalledWith(view.frames[0].id);
    // Modified keys stay the browser's; a click picks the hour under it.
    view.onFrame.mockClear();
    meteogram.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true }));
    expect(view.onFrame).not.toHaveBeenCalled();
    const width = Number(meteogram.querySelector('svg')!.getAttribute('width'));
    // One day spans the day view's day; three days reach the next day's last hour.
    meteogram.dispatchEvent(new MouseEvent('click', { clientX: width - 40, bubbles: true }));
    expect(view.onFrame).toHaveBeenLastCalledWith(view.frames[3].id);
    view.render('3d');
    await vi.dynamicImportSettled();
    expect([meteogram.hidden, view.chart.hidden]).toEqual([false, true]);
    meteogram.dispatchEvent(new MouseEvent('click', { clientX: width - 40, bubbles: true }));
    expect(view.onFrame).toHaveBeenLastCalledWith(view.frames[6].id);
    view.button('sounding').click();
    expect([meteogram.hidden, view.sounding.hidden]).toEqual([true, false]);
  });

  it('requests a partial day before selecting the local hour, then navigates the repeated hour on refresh', async () => {
    const fix = fixture([14, 18, 22, 38, 42, 46, 53, 54, 63, 65, 67, 69, 71]);
    const frames = merged(fix), partial = frames.filter(f => f.id !== 'f067');
    const root = document.createElement('div'), events: string[] = [];
    const options = {
      point, timeZone: 'America/New_York', frameId: 'f018', unitSystem: 'metric', viewMode: '3d',
      onFrame: (id: string) => events.push(id), onRequestFullHorizon: () => events.push('request')
    } as const;
    renderPointWindgram(root, { frames: partial }, fix.build, options);
    root.querySelector<HTMLButtonElement>('.wg-day[aria-label^="Sun 1"]')!.click();
    expect(events.splice(0)).toEqual(['request', 'f067']);
    const update = renderPointWindgram(root, { frames }, fix.build, { ...options, frameId: 'f053', viewMode: '1d' });
    root.querySelector<HTMLButtonElement>('[data-point-view="meteogram"]')!.click();
    await vi.dynamicImportSettled();
    const host = root.querySelector<HTMLElement>('.av-windgram-meteogram')!;
    const press = (key: string) => host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const chart = host.firstElementChild, bubbled = vi.fn();
    root.addEventListener('keydown', bubbled);
    press('Home');
    press('ArrowRight');
    press('End');
    press('ArrowLeft');
    expect(events.splice(0)).toEqual(['f054', 'f071', 'f046']);
    expect(bubbled).toHaveBeenCalledTimes(4);
    update('f054');
    await vi.dynamicImportSettled();
    expect(host.firstElementChild).toBe(chart);
    press('ArrowLeft');
    update('f071');
    press('ArrowRight');
    disposePointWindgram(root);
    host.dispatchEvent(new MouseEvent('click', { clientX: 67, bubbles: true }));
    press('Home');
    expect(events).toEqual(['f053']);
  });

  it('distinguishes pending and failed hours and removes the gap after a successful retry', async () => {
    const fix = fixture([14, 15, 16]), frames = merged(fix);
    const root = document.createElement('div');
    const render = (shown: typeof frames, loading: boolean) => renderPointWindgram(root, { frames: shown }, fix.build,
      { point, frameId: 'f015', unitSystem: 'metric', viewMode: '1d', totalFrames: 3, loading, onFrame: vi.fn() });
    const partial = frames.filter(frame => frame.id !== 'f015');
    render(partial, true);
    root.querySelector<HTMLButtonElement>('[data-point-view="meteogram"]')!.click();
    await vi.dynamicImportSettled();
    const readout = () => root.querySelector('.av-windgram-panel > .sr-only')?.textContent;
    const gaps = () => root.querySelectorAll('[fill*="-mg-hatch"]').length;
    expect(gaps()).toBe(1);
    expect(readout()).toMatch(/loading$/);
    render(partial, false);
    await vi.dynamicImportSettled();
    expect(readout()).toMatch(/unavailable$/);
    render(frames, false);
    await vi.dynamicImportSettled();
    expect(readout()).toContain('temperature');
    expect(gaps()).toBe(0);
    disposePointWindgram(root);
  });

  it('re-renders the Meteogram when the next day midnight frame arrives progressively (#1942)', async () => {
    const fix = fixture([22, 23, 24]);
    const frames = merged(fix).map(frame => ({
      ...frame,
      layers: { ...frame.layers, 'precip-rate': { ...frame.layers['sfc-temp-c']!, status: 'valid' as const, value: frame.id === 'f024' ? 2.5 : 0 } },
    }));
    const root = document.createElement('div');
    const render = (shown: typeof frames) => renderPointWindgram(root, { frames: shown }, fix.build,
      { point, timeZone: 'UTC', frameId: 'f023', unitSystem: 'metric', viewMode: '1d', totalFrames: 3, loading: false, onFrame: vi.fn() });
    render(frames.slice(0, 2));
    root.querySelector<HTMLButtonElement>('[data-point-view="meteogram"]')!.click();
    await vi.dynamicImportSettled();
    const rainBars = () => root.querySelectorAll('.av-windgram-meteogram .wg-mg-rain').length;
    expect(rainBars()).toBe(0);
    render(frames);
    await vi.dynamicImportSettled();
    expect(rainBars()).toBe(1);
    disposePointWindgram(root);
  });

  it('excludes Models, and leaves for a day view picked elsewhere', () => {
    const compare = compareView(), view = panel(compare);
    const key = view.key.closest('details')!;
    key.open = true;
    view.button('models').click();
    expect([key.hidden, key.open]).toEqual([true, false]);
    view.button('sounding').click();
    expect([key.hidden, view.key.ariaLabel]).toEqual([false, 'Sounding key']);
    expect(compare.close).toHaveBeenCalledOnce();
    expect(view.sounding.hidden).toBe(false);
    view.button('models').click();
    expect([view.sounding.hidden, view.button('sounding').ariaPressed]).toEqual([true, 'false']);
    view.button('models').click();
    view.button('sounding').click();
    view.render('3d');
    expect([view.sounding.hidden, view.chart.hidden]).toEqual([true, false]);
    // Models leaves the Meteogram too.
    view.button('meteogram').click();
    view.button('models').click();
    expect(key.hidden).toBe(true);
    expect([view.root.querySelector<HTMLElement>('.av-windgram-meteogram')!.hidden, view.button('meteogram').ariaPressed]).toEqual([true, 'false']);
  });

  it('draws nothing once the panel is gone before the diagram loads', async () => {
    const view = panel(), meteogram = view.root.querySelector('.av-windgram-meteogram')!;
    view.button('meteogram').click();
    disposePointWindgram(view.root);
    await vi.dynamicImportSettled();
    expect(meteogram.querySelector('svg')).toBeNull();
  });

  it('shows one short Outside <coverage> label and hides No profile when outside the model domain', () => {
    const { build, sample } = fixture([14]);
    const frame = sample.frames[0]!;
    const outsideLayers = Object.fromEntries(
      Object.entries(frame.layers).map(([k, v]) => [k, { ...v, value: null, status: 'outside-domain' as const }])
    );
    const root = document.createElement('div');
    renderPointWindgram(root, { frames: [{ ...frame, layers: outsideLayers }] }, build, {
      point, frameId: 'f014', unitSystem: 'metric', viewMode: '1d', totalFrames: 1, onFrame: vi.fn()
    });
    const lift = root.querySelector<HTMLElement>('.av-windgram-lift-summary')!;
    const profileStatus = root.querySelector<HTMLElement>('.av-windgram-profile-status')!;
    expect(lift.hidden).toBe(false);
    expect(lift.textContent).toBe('Outside GFS');
    expect(profileStatus.hidden).toBe(true);
    disposePointWindgram(root);
  });

  it('keeps a newer Sounding when the Meteogram import fails, then retries the Meteogram', async () => {
    const fix = fixture([14, 15]);
    const root = document.createElement('div'), onPanelViewChange = vi.fn();
    let attempts = 0;
    renderPointWindgram(root, { frames: merged(fix) }, fix.build, {
      point, frameId: 'f014', unitSystem: 'metric', onFrame: vi.fn(), onPanelViewChange,
      importModule: load => ++attempts === 1 ? Promise.reject(new Error('offline')) : load()
    });
    const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-point-view="${id}"]`)!;
    button('meteogram').click();
    button('sounding').click();
    await vi.dynamicImportSettled();
    expect(onPanelViewChange).toHaveBeenLastCalledWith('sounding');
    expect(button('sounding').ariaPressed).toBe('true');
    button('meteogram').click();
    await vi.dynamicImportSettled();
    expect(root.querySelector('svg.wg-meteogram')).not.toBeNull();
    disposePointWindgram(root);
  });

  it('loads the Meteogram through options.importModule under its scope', async () => {
    vi.resetModules();
    const { renderPointWindgram: freshRender, disposePointWindgram: freshDispose } = await import('./point-windgram.ts');
    const { build, sample, profile } = fixture([14, 15]);
    const root = document.createElement('div');
    const scopes: string[] = [];
    const importModule = <T,>(load: () => Promise<T>, scope: string): Promise<T> => {
      scopes.push(scope);
      return load();
    };
    freshRender(root, { frames: merged({ sample, profile }) }, build, {
      point, frameId: 'f014', unitSystem: 'metric', viewMode: '1d', totalFrames: 2, onFrame: vi.fn(), importModule
    });
    try {
      root.querySelector<HTMLButtonElement>('[data-point-view="meteogram"]')!.click();
      await vi.dynamicImportSettled();
      expect(scopes).toEqual(['meteogram']);
    } finally {
      freshDispose(root);
    }
  });
});
