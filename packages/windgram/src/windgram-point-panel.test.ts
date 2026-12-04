import { afterEach, describe, expect, it, vi } from 'vitest';
import { disposePointWindgram, renderPointWindgram, type PointCompareView } from './point-windgram.ts';
import { readWindgram } from './model.ts';
import { resolveStitchedDayWindow } from './point-view-mode.ts';
import { sceneData } from './scene-store.ts';
import { localDateKey } from './internal-meteo.ts';
import { renderWindgramKey } from './svg.ts';
import { buildWindgramTelemetry } from './windgram-readout.ts';
import { analyzeHourCloudLayers } from './windgram-clouds.ts';
import { hourSampling } from './windgram-sampling.ts';
import { FakeElement, fixture, point, visit } from './windgram-test-fixture.ts';
import { add, dayView, fakeDocument, forecastOf, level, merged, set, stitchedView, tile } from '../../../tests/windgram-harness.ts';

afterEach(() => vi.unstubAllGlobals());

const keyHost = (el: FakeElement) => (key: string) => el.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));

describe('Point windgram panel', () => {
  it('reuses the mounted day chart across later-day progress pages and updates on resize or mode change', () => {
    const otherHead = new FakeElement('head');
    vi.stubGlobal('document', { head: otherHead, createElement: (tag: string) => new FakeElement(tag) });
    let resizeCallback: (() => void) | null = null;
    const disconnected = vi.fn();
    let maxHeight = '50%';
    const owner = fakeDocument(Object.assign(new EventTarget(), {
      getComputedStyle: () => ({ maxHeight }),
      ResizeObserver: class {
        constructor(callback: () => void) { resizeCallback = callback; }
        observe(): void {}
        disconnect(): void { disconnected(); }
      },
    }));
    const { build, sample, profile } = fixture([14, 15, 29, 38, 39]);
    const frames = merged({ sample, profile });
    const root = owner.createElement('div');
    const container = root as unknown as HTMLElement;
    const onFrame = vi.fn();
    const render = (frameId: string, shown: typeof frames, loading = false) =>
      renderPointWindgram(container, { frames: shown }, build, { point, frameId, unitSystem: 'metric', viewMode: '1d', totalFrames: 5, loading, onFrame });

    render('f014', frames.slice(0, 2), true);
    const host = visit(root).find(el => el.className === 'av-windgram-host')!;
    expect(host.ownerDocument).toBe(owner);
    expect(owner.head.children).toHaveLength(2);
    expect(otherHead.children).toHaveLength(0);
    // An unresolved percentage max-height keeps the chart's natural height.
    expect(Number(/viewBox="0 0 420 (\d+)"/.exec(host.innerHTML)?.[1])).toBeGreaterThan(286);
    maxHeight = '286px';
    resizeCallback!();
    expect(host.innerHTML).toContain('viewBox="0 0 420 286"');
    const htmlSpy = vi.fn();
    let currentHtml = host.innerHTML;
    Object.defineProperty(host, 'innerHTML', { get: () => currentHtml, set: (next: string) => { htmlSpy(); currentHtml = next; } });

    // Appending later-day frames keeps Day 1's mounted SVG untouched.
    const update = render('f014', frames);
    expect(htmlSpy).not.toHaveBeenCalled();

    // Magnetic TOL mounts with no mode checkbox, a one-line telemetry strip and a chart key popover.
    expect(visit(root).some(el => el.tag === 'input' && el.type === 'checkbox')).toBe(false);
    expect(host.getAttribute('aria-label')).toContain('magnetic snap on Top of Lift');
    const bar = visit(root).find(el => el.className === 'av-windgram-bar')!;
    expect(bar).toBeDefined();
    expect(visit(bar).find(el => el.className === 'av-windgram-key-btn')!.ariaLabel).toBe('Windgram key');
    const keyCard = visit(bar).find(el => el.className === 'av-windgram-key')!;
    expect(keyCard.innerHTML).toContain('Strong Thermal');
    expect(keyCard.innerHTML).toContain('Inversion');

    // An hour with no usable lift keeps the lift summary hidden.
    frames[1].layers['usable-lift-msl'] = { ...frames[1].layers['usable-lift-msl']!, value: null, status: 'no-usable-lift' };
    frames[1].layers['usable-lift-agl'] = { ...frames[1].layers['usable-lift-agl']!, value: 0, status: 'no-usable-lift' };
    render('f015', frames);
    expect(visit(root).find(el => el.className === 'av-windgram-lift-summary')!.hidden).toBe(true);
    expect(visit(bar).map(el => el.textContent).join(' ')).not.toContain('no usable lift');
    update('f014');

    // Resizing the host recomputes the chart width.
    host.clientWidth = 640;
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
  });

  it('aligns Windgram Key swatches, ranges, 15 kt white lapse barb, 50 kt pennant, scientific wording, and trigger glyph', () => {
    const hybridMetric = renderWindgramKey('metric', true, 'hybrid-climb');
    const lapseMetric = renderWindgramKey('metric', false, 'lapse');
    // Hybrid: 6 climb swatches, sink stated in both units, sky and inversion separate.
    expect(hybridMetric.match(/class="wg-key-band"/g)).toHaveLength(6);
    expect(renderWindgramKey('imperial', false, 'hybrid-climb')).toContain('after 236 ft/min sink');
    for (const text of ['after 1.2 m/s sink', 'wg-key-backdrops', 'Neutral sky', 'Inversion']) expect(hybridMetric).toContain(text);
    // Lapse: 8 swatches, white 15 kt barb, filled 50 kt pennant.
    expect(lapseMetric.match(/class="wg-key-band"/g)).toHaveLength(8);
    const barb = (kt: number) => new RegExp(`data-key-barb="${kt}"[^>]*>([\\s\\S]*?)</g>`).exec(lapseMetric)?.[1];
    expect(barb(15)).toContain('stroke="#ffffff"');
    expect(barb(15)).not.toContain('#78ff78');
    expect(barb(50)).toContain('Z" fill="#ffffff"');
    expect(lapseMetric).toContain('data-key-hover-dial');
    // Wording: modeled ascent aloft, inferred moisture ranges, lift line samples, missing data, secondary disclosure.
    const wording = ['Ascent aloft', 'Moisture', 'RH 83 / 89 / 94%', 'Model lift top', 'No data', '<details class="wg-key-more">'];
    for (const text of wording) expect(hybridMetric).toContain(text);
    expect(hybridMetric).not.toContain('stable wave');
    expect(hybridMetric).not.toMatch(/SCT\/BKN/i);
  });

  it('adopts shared Constructable Stylesheets without DOM <style> nodes when supported, emits zero inline style attributes in keys/barbs, and keeps CSS band colors in sync', async () => {
    const { adoptDocumentStyleSheet } = await import('./style-registry.ts');
    const chartCss = (await import('./styles/windgram-chart.css?inline')).default;
    const panelCss = (await import('./styles/windgram-panel.css?inline')).default;
    const { CLIMB_BANDS } = await import('@av/contracts/units');
    const { WINDGRAM_STABILITY } = await import('./windgram-stability.ts');

    // One CSSStyleSheet is shared across documents in the same realm.
    let constructed = 0;
    class MockCSSStyleSheet {
      text = '';
      constructor() { constructed++; }
      replaceSync(css: string) { this.text = css; }
    }
    const win = { CSSStyleSheet: MockCSSStyleSheet };
    const doc = () => ({ defaultView: win, adoptedStyleSheets: [] as MockCSSStyleSheet[], head: new FakeElement('head') });
    const docA = doc(), docB = doc();
    for (const target of [docA, docA, docB]) adoptDocumentStyleSheet(target as unknown as Document, 'test-sheet', '.x{color:red}');
    expect(constructed).toBe(1);
    expect(docA.adoptedStyleSheets).toHaveLength(1);
    expect(docB.adoptedStyleSheets[0]).toBe(docA.adoptedStyleSheets[0]);
    expect(docA.head.children).toHaveLength(0);

    // Keys carry no inline style, and the panel CSS has no host #app selector.
    expect(renderWindgramKey('metric', true, 'hybrid-climb')).not.toContain('style=');
    expect(renderWindgramKey('imperial', false, 'lapse')).not.toContain('style=');
    expect(panelCss).not.toContain('#app');

    // TS band colors match the stylesheets.
    for (const band of CLIMB_BANDS) {
      expect(chartCss).toContain(`.${band.className} { fill: ${band.color.toLowerCase()}; }`);
      expect(panelCss).toContain(`.wg-key-seg.${band.className} { background: ${band.color.toLowerCase()}; }`);
    }
    for (const stab of WINDGRAM_STABILITY) {
      expect(chartCss).toContain(`.meteo-gram-stab-${stab.className} { fill: ${stab.color.toLowerCase()}; }`);
      expect(panelCss).toContain(`.wg-key-seg.meteo-gram-stab-${stab.className} { background: ${stab.color.toLowerCase()}; }`);
    }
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
    const container = fakeDocument().createElement('div') as unknown as HTMLElement;
    const handle = renderPointWindgram(container, { frames }, fix.build, {
      point: armPoint, frameId: 'f018', mapFrameId: 'f018', unitSystem: 'metric', viewMode: '1d', onFrame: id => stepped.push(id),
    });
    const nodes = visit(container as unknown as FakeElement);
    const timeLine = nodes.find(el => el.className === 'av-point-time')!;
    const srReadout = nodes.find(el => el.className === 'windgram-readout')!;
    const press = keyHost(nodes.find(el => el.className === 'av-windgram-host')!);

    // The clock line shows at night even when the point frame is the map frame; the readout announces 22:00 with CAPE 0.
    expect(timeLine.hidden).toBe(false);
    expect(timeLine.textContent).toContain('22:00');
    for (const text of ['22:00 (18:00 UTC)', 'CAPE 0 J/kg']) expect(srReadout.textContent).toContain(text);
    for (const text of ['16:00', 'CAPE 43 J/kg']) expect(srReadout.textContent).not.toContain(text);
    // ArrowRight at the end of the horizon is a no-op; ArrowLeft steps to f012.
    press('ArrowRight');
    expect(stepped).toEqual([]);
    press('ArrowLeft');
    expect(stepped).toEqual(['f012']);
    // Pre-sunrise f001: ArrowLeft is a no-op, ArrowRight advances to f006.
    stepped.length = 0;
    handle('f001', 'metric', 'f001');
    expect(timeLine.hidden).toBe(false);
    expect(srReadout.textContent).toContain('05:00 (01:00 UTC)');
    press('ArrowLeft');
    expect(stepped).toEqual([]);
    press('ArrowRight');
    expect(stepped).toEqual(['f006']);
    disposePointWindgram(container);

    // 2) F02: the peak-climb fallback never labels a column peak as "▲ Cu base".
    const t = tile();
    const site = forecastOf(fix.build, armPoint, frames);
    const view = dayView(site, { heightRange: 'soaring' });
    const baseR = readWindgram(view, 1, 2000);
    const lift = site.hours[1].mapLift;
    const below = { ...baseR, cloudCapped: true, nativeThermalTopM: 2600, heightM: 2000, estimatedClimbMps: 0.07999, peakClimbMps: 1.7 };
    const belowTel = buildWindgramTelemetry(sceneData(view), below, lift, true, true);
    expect(belowTel.calloutSoar).toContain('Peak +1.7 m/s');
    t.paint(below, '500 m AGL', '2,000 m MSL', { tol: true, telemetry: belowTel });
    expect(t.texts('tile-climb-val', 'tile-climb-sub')).toEqual(['+1.7 m/s', '▲ Peak lift']);
    const above = { ...below, estimatedClimbMps: 0.08 };
    const aboveTel = buildWindgramTelemetry(sceneData(view), above, lift, true, true);
    expect(aboveTel.calloutSoar).toContain('Climb +0.1 m/s');
    t.paint(above, '500 m AGL', '2,000 m MSL', { tol: true, telemetry: aboveTel });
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
    const stitched = sceneData(stitchedView(multiSite, { dateKeys }));
    for (const mark of [...stitched.barbs, ...stitched.freezing, ...stitched.clouds]) {
      const p = stitched.dayPanels!.find(panel => mark.hourIndex >= panel.startHourIndex && mark.hourIndex <= panel.endHourIndex)!;
      expect(mark.x).toBeGreaterThanOrEqual(p.left);
      expect(mark.x).toBeLessThanOrEqual(p.left + p.width);
    }

    // 4) F05A: 0.5% cloud cover with a 95% RH moist layer keeps SKY 1% and reports Moist RH.
    const hour = site.hours[1];
    const f05aSurface = { ...hour.surface, cloudCoverTotalPercent: 0.5, cloudCoverLowPercent: 0.5 };
    const f05a = { ...hour, surface: f05aSurface, levels: [level(880, 1700, 10, 9.3, 3, 2), level(850, 2000, 8, 7.3, 4, 2)] };
    t.paint({
      ...baseR, heightM: 1600, cloudCoverTotalPercent: 0.5, cloudCoverLowPercent: 0.5, relativeHumidityPercent: 70, cloudHumidityPercent: 70, cloud: null,
      cloudLayers: analyzeHourCloudLayers(f05a, hourSampling(f05a), 4000).layers, activeCloudLayer: null, nearestCloudBaseAboveM: 1700,
    }, '100 m AGL', '1,600 m MSL', { telemetry: belowTel });
    expect(t.texts('tile-sky-code', 'tile-cloud-text')).toEqual(['SKY 1%', 'Moist RH · Base +100 m']);

    // F05B: 80% total cover with no humidity renders SKY 80% and Local RH — (never HI 80% / High cirrus).
    const f05bSurface = { ...hour.surface, cloudCoverTotalPercent: 80, cloudCoverLowPercent: null };
    const f05b = { ...hour, surface: f05bSurface, levels: hour.levels.map(l => ({ ...l, dewPointC: null })) };
    const f05bAnalysis = analyzeHourCloudLayers(f05b, hourSampling(f05b), 4000);
    expect(f05bAnalysis.highCloudOnly).toBe(false);
    t.paint({
      ...baseR, cloudCoverTotalPercent: 80, cloudCoverLowPercent: null, relativeHumidityPercent: null, cloudHumidityPercent: null, cloud: null,
      cloudLayers: [], activeCloudLayer: null, highCloudOnly: f05bAnalysis.highCloudOnly,
    }, '500 m AGL', '2,000 m MSL', { telemetry: belowTel });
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
      }, '900 m AGL', '2,400 m MSL', { telemetry: belowTel });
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

    // 6) F16 & F17: southern-hemisphere key barbs mirror; lapse key says "Weak inv".
    expect(renderWindgramKey('metric', false, 'hybrid-climb', true)).not.toBe(renderWindgramKey('metric', false, 'hybrid-climb', false));
    const lapseKey = renderWindgramKey('metric', false, 'lapse', false);
    expect(lapseKey).toContain('Weak inv');
    expect(lapseKey).not.toContain('Very stbl');
  });
});

describe('Point windgram Models view', () => {
  function panel(compare?: PointCompareView, viewMode?: '1d' | '3d') {
    // Four days of daylight hours at a point in New York's zone.
    const fix = fixture([14, 16, 18, 20, 38, 40, 42, 44, 62, 64, 66, 68, 86, 88, 90], 15);
    const frames = merged(fix);
    const days = [...new Set(fix.forecast(frames).hours.map(hour => hour.validAt.slice(0, 10)))];
    const owner = fakeDocument(Object.assign(new EventTarget(), { getComputedStyle: () => ({ maxHeight: '300px' }) }));
    const root = owner.createElement('div'), onViewModeChange = vi.fn();
    const render = () => renderPointWindgram(root as unknown as HTMLElement, { frames }, fix.build,
      { point, frameId: frames[0].id, unitSystem: 'metric', onFrame: vi.fn(), onViewModeChange, compare, viewMode });
    render();
    const find = (predicate: (el: FakeElement) => boolean) => visit(root).find(predicate)!;
    const chart = find(el => el.className === 'av-windgram-host');
    return {
      render, onViewModeChange, days, chart, models: find(el => el.className === 'av-windgram-compare'),
      button: (view: string) => find(el => el.getAttribute('data-point-view') === view),
      text: (text: string) => visit(chart.parent!).find(el => el.textContent === text)!,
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
    view.button('models').dispatchEvent(new Event('click'));
    // Models reads the 3-day window but keeps 1-Day as the pilot's day view.
    expect(view.onViewModeChange).not.toHaveBeenCalled();
    expect(compare.show).toHaveBeenLastCalledWith(view.models, win.windowDays, 'America/New_York');
    expect([view.chart.hidden, view.models.hidden]).toEqual([true, false]);
    expect(view.button('models').ariaPressed).toBe('true');
    // Models toggles: a second press brings the chart back.
    view.button('models').dispatchEvent(new Event('click'));
    expect(compare.close).toHaveBeenCalledOnce();
    expect([view.chart.hidden, view.models.hidden]).toEqual([false, true]);
    expect(view.button('models').ariaPressed).toBe('false');
    expect(view.onViewModeChange).not.toHaveBeenCalled();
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
    const owner = { createElement: (tag: string) => new FakeElement(tag, owner as unknown as Document) };
    const parts = (multiDay: boolean) => buildPointPanel(owner as unknown as Document, owner.createElement('div') as unknown as HTMLElement, 'x', multiDay, true);
    expect([parts(false).bar.getAttribute('data-day-views'), parts(false).compareBtn.hidden]).toEqual([null, false]);
    expect(parts(true).bar.getAttribute('data-day-views')).toBe('');
  });

  it('places the bar in the host it is given and takes it back when the panel goes', () => {
    const fix = fixture([14, 16, 18], 3);
    const frames = merged(fix);
    const owner = fakeDocument(Object.assign(new EventTarget(), { getComputedStyle: () => ({ maxHeight: '300px' }) }));
    const root = owner.createElement('div'), barHost = owner.createElement('div');
    renderPointWindgram(root as unknown as HTMLElement, { frames }, fix.build,
      { point, frameId: frames[0].id, unitSystem: 'metric', onFrame: vi.fn(), barHost: barHost as unknown as HTMLElement });
    expect(barHost.children.map(el => el.className)).toEqual(['av-windgram-bar']);
    expect(visit(root).some(el => el.className === 'av-windgram-bar')).toBe(false);
    disposePointWindgram(root as unknown as HTMLElement);
    expect(barHost.children).toHaveLength(0);
  });
});
