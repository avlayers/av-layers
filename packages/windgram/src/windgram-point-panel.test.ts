// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { disposePointWindgram, renderPointWindgram, type PointCompareView } from './point-windgram.ts';
import { readWindgram } from './windgram-inspector.ts';
import { resolveStitchedDayWindow } from './point-view-mode.ts';
import { localDateKey } from './internal-meteo.ts';
import { renderWindgramKey, windgramKeyMarks } from './windgram-key.ts';
import { CLIMB_BANDS } from '@av/contracts/units';
import { analyzeHourCloudLayers } from './windgram-clouds.ts';
import { hourSampling } from './windgram-sampling.ts';
import { add, dayView, fixture, forecastOf, level, merged, point, set, stitchedView, tile } from '~tests/windgram-harness.ts';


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
    expect(render({ ...temperature, status: 'unavailable', value: null }).hidden).toBe(true);
    expect(render(temperature).hidden).toBe(false);
    disposePointWindgram(root);
  });

  it('keeps the natural shape under [data-wg-fit], narrower than the host when height-bound', () => {
    const other = new Window();
    vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight: '400px' }) as never);
    const { build, sample, profile } = fixture([14, 15]);
    const container = other.document.createElement('div') as unknown as HTMLElement;
    const render = () => renderPointWindgram(container, { frames: merged({ sample, profile }) }, build, { point, frameId: 'f014', unitSystem: 'metric', viewMode: '1d', totalFrames: 2, onFrame: vi.fn() });
    render();
    const host = container.querySelector<HTMLElement>('.av-windgram-host')!;
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 900 });
    render();
    // Height-bound in an ordinary host: the plot squashes to the 400 px cap.
    expect(host.innerHTML).toContain('viewBox="0 0 800 400"');
    disposePointWindgram(container);
    container.setAttribute('data-wg-fit', '');
    render();
    const fitted = container.querySelector<HTMLElement>('.av-windgram-host')!;
    Object.defineProperty(fitted, 'clientWidth', { configurable: true, value: 900 });
    render();
    // Fitted: the widest chart whose natural height is 400 px.
    expect(fitted.innerHTML).toContain('viewBox="0 0 402 400"');
    disposePointWindgram(container);
  });

  it('reveals clipped tops on a panned day without changing the hour, days or units', () => {
    const other = new Window();
    vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight: '620px', maxWidth: 'none' }) as never);
    const container = other.document.createElement('div') as unknown as HTMLElement;
    container.setAttribute('data-wg-fit', '');
    const { build, sample, profile } = fixture([14, 15, 38, 39]);
    const frames = merged({ sample, profile });
    set(frames[1], { 'thermal-top-msl': 7300 });
    frames[1].profile.levels.push(level(300, 9000, -36, -45, 8, 5));
    const onFrame = vi.fn(), onRequestFullHorizon = vi.fn(), onVisibleDaysChange = vi.fn();
    const update = renderPointWindgram(container, { frames }, build, {
      point, frameId: 'f015', unitSystem: 'imperial', viewMode: '1d', onFrame, onRequestFullHorizon, onVisibleDaysChange,
    });
    const host = container.querySelector<HTMLElement>('.av-windgram-host')!;
    const toggle = container.querySelector<HTMLButtonElement>('.wg-height')!;
    expect(toggle.ariaLabel).toBe('Full height');
    const head = () => host.querySelector('[data-selected-head]')!.getAttribute('cx');
    const x = head();
    expect(x).not.toBeNull();
    expect(toggle.hidden).toBe(false);
    expect(host.querySelector('[data-cloud-overflow]')).not.toBeNull();
    host.scrollLeft = 97;
    toggle.click();
    expect([toggle.ariaPressed, toggle.hidden, head(), host.scrollLeft]).toEqual(['true', false, x, 97]);
    expect(host.querySelector('[data-cloud-overflow]')).toBeNull();
    expect(host.textContent).toContain('ft MSL');
    toggle.click();
    expect(host.querySelector('[data-cloud-overflow]')).not.toBeNull();
    expect([toggle.ariaPressed, head(), host.scrollLeft]).toEqual(['false', x, 97]);
    expect(onFrame).not.toHaveBeenCalled();
    expect(onRequestFullHorizon).not.toHaveBeenCalled();
    expect(onVisibleDaysChange).toHaveBeenCalledTimes(1);
    update('f038');
    expect(toggle.hidden).toBe(true);
    disposePointWindgram(container);
  });

  it('reuses .wg-axis-pin when scrubbing hours within the same day and view', () => {
    const other = new Window();
    vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight: '620px', maxWidth: 'none' }) as never);
    const container = other.document.createElement('div') as unknown as HTMLElement;
    container.setAttribute('data-wg-fit', '');
    const { build, sample, profile } = fixture([14, 15, 16]);
    const frames = merged({ sample, profile });
    const update = renderPointWindgram(container, { frames }, build, {
      point, frameId: 'f014', unitSystem: 'metric', viewMode: '1d', onFrame: vi.fn(),
    });
    const host = container.querySelector<HTMLElement>('.av-windgram-host')!;
    const pin = host.querySelector('.wg-axis-pin');
    expect(pin).not.toBeNull();

    // Scrubbing to another hour on the same day keeps the exact same .wg-axis-pin element.
    update('f015');
    expect(host.querySelector('.wg-axis-pin')).toBe(pin);
    update('f016');
    expect(host.querySelector('.wg-axis-pin')).toBe(pin);

    // Changing theme recreates .wg-axis-pin with the new theme.
    update('f016', 'metric', undefined, undefined, undefined, 'navy');
    const nextPin = host.querySelector('.wg-axis-pin');
    expect(nextPin).not.toBeNull();
    expect(nextPin).not.toBe(pin);
    expect(nextPin?.getAttribute('data-wg-theme')).toBe('navy');
    disposePointWindgram(container);
  });

  it('draws a launch elevation that arrives after the first draw on a full-screen chart', () => {
    const other = new Window();
    vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight: '400px', maxWidth: '900px' }) as never);
    const { build, sample, profile } = fixture([14, 15]);
    const container = other.document.createElement('div') as unknown as HTMLElement;
    container.setAttribute('data-wg-fit', '');
    const render = (launchM?: number) => renderPointWindgram(container, { frames: merged({ sample, profile }) }, build, { point, frameId: 'f014', unitSystem: 'metric', viewMode: '1d', totalFrames: 2, launchM, onFrame: vi.fn() });
    render();
    const host = container.querySelector<HTMLElement>('.av-windgram-host')!;
    expect(host.innerHTML).not.toContain('wg-launch');
    // The search index lands: the session redraws the same host with the launch's elevation.
    render(1000);
    expect(host.innerHTML).toContain('wg-launch');
    disposePointWindgram(container);
  });

  it('reuses the mounted day chart across later-day progress pages and updates on resize or mode change', async () => {
    // The panel lives in another window's document, so it must reach layout through its own container.
    const other = new Window();
    let resizeCallback: (() => void) | null = null;
    const disconnected = vi.fn();
    let maxHeight = '50%';
    vi.spyOn(other, 'getComputedStyle').mockImplementation(() => ({ maxHeight }) as never);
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
    // happy-dom has no layout: the host lays out 420 px wide, the width the first render assumed.
    const width = (px: number) => Object.defineProperty(host, 'clientWidth', { configurable: true, value: px });
    width(420);
    // An unresolved percentage max-height keeps the chart's natural height.
    expect(Number(/viewBox="0 0 420 (\d+)"/.exec(host.innerHTML)?.[1])).toBeGreaterThan(286);
    maxHeight = '286px';
    resizeCallback!();
    expect(host.innerHTML).toContain('viewBox="0 0 420 286"');
    const htmlSpy = vi.spyOn(host, 'innerHTML', 'set');

    // Appending later-day frames keeps Day 1's mounted SVG untouched.
    const update = render('f014', frames);
    expect(htmlSpy).not.toHaveBeenCalled();

    // Magnetic TOL mounts with no mode checkbox, a one-line telemetry strip and a chart key popover.
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(host.getAttribute('aria-label')).toContain('magnetic snap on Top of Lift');
    const bar = container.querySelector('.av-windgram-bar')!;
    expect(bar).not.toBeNull();
    expect(bar.querySelector('.av-windgram-key-btn')!.ariaLabel).toBe('Windgram key');
    const keyCard = bar.querySelector('.av-windgram-key')!;
    expect(keyCard.innerHTML).toContain('Strong Thermal');
    expect(keyCard.innerHTML).toContain('Inversion');

    // An hour with no usable lift keeps the lift summary hidden.
    frames[1].layers['usable-lift-msl'] = { ...frames[1].layers['usable-lift-msl']!, value: null, status: 'no-usable-lift' };
    frames[1].layers['usable-lift-agl'] = { ...frames[1].layers['usable-lift-agl']!, value: 0, status: 'no-usable-lift' };
    render('f015', frames);
    expect(container.querySelector<HTMLElement>('.av-windgram-lift-summary')!.hidden).toBe(true);
    expect(bar.textContent).not.toContain('no usable lift');
    update('f014');

    // Resizing the host recomputes the chart width.
    width(640);
    resizeCallback!();
    expect(htmlSpy).toHaveBeenCalledOnce();
    expect(host.innerHTML).toContain('viewBox="0 0 640');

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

  it('shows the climb bands, wind units and only the marks in use in the chart key', () => {
    const key = (markup: string) => {
      const root = document.createElement('div');
      root.innerHTML = markup;
      return root;
    };
    const metric = key(renderWindgramKey('metric', { usesDsm: true, airspace: true, noGo: true, night: true, storms: true }, 'navy'));
    const imperial = key(renderWindgramKey('imperial'));
    const stops = [...metric.querySelectorAll('[role=listitem]')];
    expect(stops.map(stop => stop.textContent)).toEqual(['0', '0.75', '1.5', '2.5', '3.5', '4.5+']);
    expect(stops.map(stop => stop.querySelector<HTMLElement>('[style]')?.style.getPropertyValue('--swatch-bg'))).toEqual(CLIMB_BANDS.map(band => band.color));
    expect(stops.map(stop => stop.getAttribute('aria-label'))).toContain('Strong Thermal: 3.5–4.5 m/s');
    expect(metric.textContent).toContain('after 1.2 sink');
    expect(imperial.textContent).toContain('after 236 sink');
    expect(metric.textContent).toContain('Wind (km/h)');
    expect(imperial.textContent).toContain('Wind (mph)');
    const labels = (key: HTMLElement) => [...key.querySelectorAll('span')].map(span => span.textContent);
    const marked = labels(metric), plain = labels(imperial);
    const missing = [...metric.querySelectorAll('span')].find(span => span.textContent === 'No data');
    const hatch = missing?.querySelector('pattern')?.id;
    expect(hatch).toBeTruthy();
    expect(missing?.querySelector('svg > rect')?.getAttribute('fill')).toBe(`url(#${hatch})`);
    expect(marked).toEqual(expect.arrayContaining(['Calm', '< 23', '23–32', '32–51', '51–88', '88+']));
    for (const mark of ['Ground', 'Airspace', 'No-go airspace', 'Night', 'Storm']) {
      expect(marked).toContain(mark);
      expect(plain).not.toContain(mark);
    }
    expect(new Set([...metric.querySelectorAll('svg')].map(svg => svg.getAttribute('data-wg-theme')))).toEqual(new Set(['navy']));
    expect(new Set([...metric.querySelectorAll('[id]')].map(node => node.id)).size).toBe(metric.querySelectorAll('[id]').length);
    expect(renderWindgramKey('metric', { southernHemisphere: true })).toContain('translate(19 2.5)');
    expect(renderWindgramKey('metric')).toContain('translate(19 9.5)');
    expect(renderWindgramKey({ system: 'metric', wind: 'mph' })).toContain('/windgram-fixtures.html?units=metric&wunit=mph');
    expect(renderWindgramKey({ system: 'imperial', climb: 'm/s', wind: 'km/h' })).toContain('/windgram-fixtures.html?units=imperial&climb=ms&wunit=kmh');
    const css = readFileSync(`${import.meta.dirname}/styles/windgram-chart.css`, 'utf8').replace(/\s+/g, '');
    for (const band of CLIMB_BANDS) expect(css).toContain(`.${band.className}{fill:${band.color.toLowerCase()};}`);
  });

  it('reads the key marks off the drawn chart', () => {
    expect(windgramKeyMarks({})).toEqual({ airspace: false, caution: false, noGo: false, night: false });
    const zone = (kind: 'ctl' | 'nogo' | 'danger') => ({ tag: 'X', kind, cls: 'D', floor: null, ceiling: null });
    expect(windgramKeyMarks({ airspace: [zone('ctl')] })).toEqual({ airspace: true, caution: false, noGo: false, night: false });
    expect(windgramKeyMarks({ airspace: [zone('danger')] })).toEqual({ airspace: false, caution: true, noGo: false, night: false });
    expect(windgramKeyMarks({ airspace: [zone('nogo')] })).toEqual({ airspace: false, caution: false, noGo: true, night: false });
    expect(windgramKeyMarks({ airspace: [{ ...zone('nogo'), equipment: 'TMZ' }] })).toMatchObject({ airspace: true, caution: false, noGo: false });
    expect(windgramKeyMarks({ airspace: [{ ...zone('danger'), equipment: 'TMZ' }] })).toMatchObject({ airspace: true, caution: false, noGo: false });
    expect(renderWindgramKey('metric', { caution: true })).toContain('Caution airspace');
    expect(renderWindgramKey('metric', { caution: true })).toContain('data-caution=""');
    expect(windgramKeyMarks({ dayPanels: [{ seamX: null, seamWidth: 0 }, { seamX: 40, seamWidth: 6 }] as never })).toMatchObject({ night: true });
    expect(windgramKeyMarks({ dayPanels: [{ seamX: 40, seamWidth: 0 }] as never })).toMatchObject({ night: false });
  });

  it('keeps nighttime selection authoritative without daytime hour substitution, prevents wraparound on horizon stepping, clips stitched panel symbols, and enforces exact scientific callout/shear/key rules', () => {
    // 1) F01 & F04: a night selection on a daylight-cropped chart never substitutes a daytime hour or wraps on arrow keys.
    // Asia/Yerevan (UTC+4): f001 05:00 (pre-sunrise), f006 10:00, f009 13:00, f012 16:00, f018 22:00 (post-sunset).
    const fix = fixture([1, 6, 9, 12, 18], 5);
    const frames = merged(fix);
    const armPoint = { lat: 40.18, lon: 44.51 };
    // f012 is wet and convective, f018 dry and calm, so any hour substitution shows.
    add(frames[3], { 'precipitation-mm-hr': 0.3, 'cape-jkg': 43 });
    add(frames[4], { 'precipitation-mm-hr': 0, 'cape-jkg': 0 });
    set(frames[4], { 'usable-lift-msl': 1500, 'usable-lift-agl': 0, 'thermal-velocity': 0 });

    const stepped: string[] = [];
    const container = document.createElement('div');
    const handle = renderPointWindgram(container, { frames }, fix.build, {
      point: armPoint, frameId: 'f018', mapFrameId: 'f018', unitSystem: 'metric', viewMode: '1d', onFrame: id => stepped.push(id),
    });
    const timeLine = container.querySelector<HTMLElement>('.av-point-time')!;
    const srReadout = container.querySelector('.windgram-readout')!;
    const press = keyHost(container.querySelector('.av-windgram-host')!);

    // The clock line shows at night even when the point frame is the map frame; the readout announces 22:00 with CAPE 0.
    expect(timeLine.hidden).toBe(false);
    expect(timeLine.textContent).toContain('22:00');
    expect(timeLine.hasAttribute('data-split-time')).toBe(false);
    for (const text of ['22:00 (18:00 UTC)', 'CAPE 0 J/kg']) expect(srReadout.textContent).toContain(text);
    for (const text of ['16:00', 'CAPE 43 J/kg']) expect(srReadout.textContent).not.toContain(text);
    // ArrowRight at the end of the horizon is a no-op; ArrowLeft steps to f012.
    press('ArrowRight');
    expect(stepped).toEqual([]);
    press('ArrowLeft');
    expect(stepped).toEqual(['f012']);
    // Pre-sunrise f001: ArrowLeft is a no-op, ArrowRight advances to f006.
    stepped.length = 0;
    handle('f001', 'metric', 'f018');
    expect(timeLine.hasAttribute('data-split-time')).toBe(true);
    handle('f001', 'metric', 'f001');
    expect(timeLine.hasAttribute('data-split-time')).toBe(false);
    expect(timeLine.hidden).toBe(false);
    expect(srReadout.textContent).toContain('05:00 (01:00 UTC)');
    press('ArrowLeft');
    expect(stepped).toEqual([]);
    press('ArrowRight');
    expect(stepped).toEqual(['f006']);
    handle('f012', 'metric', 'f001');
    expect(timeLine.hidden).toBe(false);
    expect(timeLine.textContent).toMatch(/^GFS · Point .+ 16:00 · Map .+ 05:00$/);
    container.querySelector<HTMLButtonElement>('[data-point-view="meteogram"]')!.click();
    expect(timeLine.hidden).toBe(false);
    expect(timeLine.hasAttribute('data-split-time')).toBe(true);
    handle('f012', 'metric', 'f012');
    expect(timeLine.hidden).toBe(true);
    disposePointWindgram(container);

    // 2) F02: the peak-climb fallback never labels a column peak as "▲ Cu base".
    const t = tile();
    const site = forecastOf(fix.build, armPoint, frames);
    const view = dayView(site, { heightRange: 'soaring' });
    const baseR = readWindgram(view, 1, 2000);
    const below = { ...baseR, cloudCapped: true, cloudBaseM: 2000, nativeThermalTopM: 2600, heightM: 2000, estimatedClimbMps: 0.07999, peakClimbMps: 1.7 };
    t.paint(below, '500 m AGL', '2,000 m MSL', { tol: true });
    expect(t.texts('tile-climb-val', 'tile-climb-sub')).toEqual(['+1.7 m/s', '▲ Peak lift']);
    const above = { ...below, estimatedClimbMps: 0.08 };
    t.paint(above, '500 m AGL', '2,000 m MSL', { tol: true });
    expect(t.texts('tile-climb-val', 'tile-climb-sub')).toEqual(['+0.1 m/s', '▲ Cu base']);

    // 3) F03: stitched panels keep barbs, freezing marks and cloud glyphs inside their own bounds.
    const multiFix = fixture([6, 9, 12, 15, 18, 30, 33, 36, 39, 42], 10);
    const multiFrames = merged(multiFix);
    for (const f of multiFrames) {
      add(f, { 'surface-lcl-msl': 2100 });
      f.profile.levels = [level(880, 1700, 6, 5.8, 6, 3), level(800, 2300, -2, -2.2, 8, 4)];
    }
    const multiSite = forecastOf(multiFix.build, armPoint, multiFrames);
    const dateKeys = [...new Set(multiSite.hours.map(h => localDateKey(h.validAt, multiSite.site.timeZone)))];
    const stitched = stitchedView(multiSite, { dateKeys });
    for (const mark of [...stitched.barbs, ...stitched.freezing, ...stitched.clouds]) {
      const p = stitched.dayPanels!.find(panel => mark.hourIndex >= panel.startHourIndex && mark.hourIndex <= panel.endHourIndex)!;
      expect(mark.x).toBeGreaterThanOrEqual(p.left);
      expect(mark.x).toBeLessThanOrEqual(p.left + p.width);
    }

    // 4) F05A: 0.5% cloud cover with a 95% RH moist layer does not add a cloud base.
    const hour = site.hours[1];
    const f05aSurface = { ...hour.surface, cloudCoverTotalPercent: 0.5, cloudCoverLowPercent: 0.5 };
    const f05a = { ...hour, surface: f05aSurface, levels: [level(880, 1700, 10, 9.3, 3, 2), level(850, 2000, 8, 7.3, 4, 2)] };
    t.paint({
      ...baseR, heightM: 1600, cloudCoverTotalPercent: 0.5, cloudCoverLowPercent: 0.5, relativeHumidityPercent: 70, cloudHumidityPercent: 70, cloud: null,
      cloudLayers: analyzeHourCloudLayers(f05a, hourSampling(f05a), 4000).layers, activeCloudLayer: null, nearestCloudBaseAboveM: null,
    }, '100 m AGL', '1,600 m MSL');
    expect(t.texts('tile-sky-code', 'tile-cloud-text')).toEqual(['CLR', 'Clear · RH 70%']);

    // F05B: 80% total cover with no humidity renders SKY 80% and Local RH — (never HI 80% / High cirrus).
    const f05bSurface = { ...hour.surface, cloudCoverTotalPercent: 80, cloudCoverLowPercent: null };
    const f05b = { ...hour, surface: f05bSurface, levels: hour.levels.map(l => ({ ...l, dewPointC: null })) };
    const f05bAnalysis = analyzeHourCloudLayers(f05b, hourSampling(f05b), 4000);
    expect(f05bAnalysis.highCloudOnly).toBe(false);
    t.paint({
      ...baseR, cloudCoverTotalPercent: 80, cloudCoverLowPercent: null, relativeHumidityPercent: null, cloudHumidityPercent: null, cloud: null,
      cloudLayers: [], activeCloudLayer: null, highCloudOnly: f05bAnalysis.highCloudOnly,
    }, '500 m AGL', '2,000 m MSL');
    expect(t.texts('tile-sky-code', 'tile-cloud-text')).toEqual(['SKY 80%', 'Local RH — · Sky 80%']);

    // F06: a dry parcel top exactly at the LCL (1,800 m) with zero Cu potential has zero cloud depth.
    const f06 = {
      ...hour, surfaceLclM: 1800, effectiveCloudLimitM: 1800, thermalTopM: 1800, cuPotentialM: 0, cloudCapped: true, overdeveloped: false,
      levels: hour.levels.map(l => ({ ...l, dewPointC: l.temperatureC !== null ? l.temperatureC - 12 : null })),
    };
    const f06Layer = analyzeHourCloudLayers(f06, hourSampling(f06), 4000).convectiveLayer;
    expect(f06Layer?.depthM).toBe(0);
    expect(f06Layer?.topM).toBe(1800);

    // F07: the icing row at -10 °C (14 °F).
    const hazardAt = (rh: number, precipMmHr: number) => {
      t.paint({
        ...baseR, temperatureF: 14, dewPointC: -10.5, relativeHumidityPercent: rh, cloudHumidityPercent: rh, cloud: rh >= 94 ? 'humidity' : null,
        precipitationMmHr: precipMmHr, capeJkg: 0, windShear: null,
      }, '900 m AGL', '2,400 m MSL');
      return t.text('tile-hazard');
    };
    expect([hazardAt(93.49, 0), hazardAt(93.51, 0), hazardAt(94.0, 0), hazardAt(96.0, 1.0)])
      .toEqual(['Dry', 'Dry', '❄ Icing risk', '1.0 mm/h · ❄ Icing risk']);
    expect(t.cls('tile-rain-bg')).toContain('is-danger');

    // 5) F08: a low-level jet at 15 m and 20 m model AGL counts in maxDepartureFromSurfaceMps.
    for (const aglM of [15, 20, 21]) {
      const jetFix = fixture([12], 1);
      const [jf] = merged(jetFix);
      jf.profile.modelTerrainM = 100;
      set(jf, { 'usable-lift-msl': 1000, 'thermal-top-msl': 1000, 'thermal-velocity': 2.0 });
      add(jf, { 'wind-10m-u': 2, 'wind-10m-v': 0 });
      jf.profile.levels = [level(990, 100 + aglM, 15, 5, 25, 0), level(900, 1000, 6, 0, 2, 0)];
      const jetView = dayView(forecastOf(jetFix.build, armPoint, [jf]), { heightRange: 'soaring' });
      expect(readWindgram(jetView, 0, 500).publishedLayerWind?.maxDepartureFromSurfaceMps).toBeCloseTo(23, 5);
    }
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
    const draws = vi.spyOn(view.chart, 'innerHTML', 'set');
    view.render();
    expect(draws).not.toHaveBeenCalled();
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ maxHeight: '320px' } as CSSStyleDeclaration);
    view.render();
    expect(draws).toHaveBeenCalledOnce();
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

  it('swaps the chart for the selected hour\'s sounding and back, with its own key', async () => {
    const view = panel();
    expect([view.sounding.hidden, view.button('sounding').ariaPressed, view.key.ariaLabel]).toEqual([true, 'false', 'Windgram key']);
    view.button('sounding').click();
    await vi.dynamicImportSettled();
    expect([view.chart.hidden, view.chart.inert, view.sounding.hidden, view.button('sounding').ariaPressed]).toEqual([true, true, false, 'true']);
    expect(view.sounding.querySelector('svg.wg-sounding')?.getAttribute('aria-label')).toMatch(/^Sounding, \w{3} \d{2}:00$/);
    expect(view.key.ariaLabel).toBe('Sounding key');
    // A redraw (a new chunk, a theme) keeps it open; the steps move the hour.
    view.render();
    await vi.dynamicImportSettled();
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
    expect(view.root.querySelector('.windgram-readout')?.textContent).toMatch(/^\w{3} \d{2}:00, (temperature|precipitation|cloud|wind)/);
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
    root.querySelector('[data-windgram-day="2026-11-01"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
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
    const readout = () => root.querySelector('.windgram-readout')?.textContent;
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

  it('excludes Models, and leaves for a day view picked elsewhere', async () => {
    const compare = compareView(), view = panel(compare);
    const key = view.key.closest('details')!;
    key.open = true;
    view.button('models').click();
    expect([key.hidden, key.open]).toEqual([true, false]);
    view.button('sounding').click();
    await vi.dynamicImportSettled();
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
    const view = panel();
    view.button('sounding').click();
    disposePointWindgram(view.root);
    await vi.dynamicImportSettled();
    expect(view.sounding.querySelector('svg')).toBeNull();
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

  it('routes Sounding and Meteogram lazy imports through options.importModule with matching scopes', async () => {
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
      root.querySelector<HTMLButtonElement>('[data-point-view="sounding"]')!.click();
      await vi.dynamicImportSettled();
      root.querySelector<HTMLButtonElement>('[data-point-view="meteogram"]')!.click();
      await vi.dynamicImportSettled();
      expect(scopes).toEqual(['sounding', 'meteogram']);
    } finally {
      freshDispose(root);
    }
  });
});
