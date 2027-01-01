// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { options, render, type VNode } from 'preact';
import { act } from 'preact/test-utils';
import { renderToString } from 'preact-render-to-string';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild } from '~tests/forecast-fixture';
import { NORTHERN_LAMBERT } from '~tests/lambert-fixtures';
import { createDismissStack } from '../app/dismiss-stack';
import type { PreviewCommands } from '../app/preview-commands';
import { firstVisitArea } from '../app/first-visit';
import { installShortcuts } from '../app/shortcuts';
import { createStartup } from '../app/startup';
import { otherRowLayers } from '../features/controls/field-overlays';
import { layerOptions } from '../features/forecast/forecast-model';
import { reticleParts } from '../features/lift-map/map-reticle';
import { createPreviewStore, emptyOverlay, type PreviewIntent } from '../stores/app-store';
import * as lazy from '../platform/import-with-styles';
import { App, mountApp } from './app';
import { ClockRamp, FieldDock } from './field-dock';
import { HOVER_PEEK_MS } from './gesture-tokens';
import { hoverHtml } from './hover';
import { HelpSheet, KeySheet, LayersSheet, SettingsSheet } from './sheets';
import { WindColumn } from './wind-column';

vi.mock('../features/airspace/airspace-release', () => ({ AIRSPACE_TAG: 'airspace-test', AIRSPACE_MIN_ZOOM: 7 }));
vi.mock('../features/ridge/ridge-release', () => ({ RIDGE_BUILD: 'ridge-v2-test', RIDGE_VISIBLE_ZOOM: 8.5 }));

type Layers = NonNullable<Parameters<typeof fixtureBuild>[0]>['layers'];

/** A store on a build with `layers`, wind supported and ready, and `intent` over the startup defaults. */
function world(layers: Layers = ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'], intent: Partial<PreviewIntent> = {}) {
  const build = fixtureBuild({ layers });
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build, layers: layerOptions(build), selectedFrame: build.manifest.frames[0]!.id! });
  store.writer.wind({ supported: true, status: 'ready' });
  store.writer.intent(intent);
  const commands = {
    selectLayer: vi.fn(), selectRidge: vi.fn(), selectXcDistance: vi.fn(), setXcHatches: vi.fn(), prepareLayer: vi.fn(), hint: vi.fn(), setWind: vi.fn(), showReticle: vi.fn(), toggleWeatherLayer: vi.fn(),
    prepareWeatherChannel: vi.fn(), selectReference: vi.fn(), setSatellite: vi.fn(), setAirspace: vi.fn(), setLaunches: vi.fn(),
    setRidgeHatches: vi.fn(), setTerrainWave: vi.fn(), setXcShape: vi.fn(), setXcWindow: vi.fn(), setXcPolar: vi.fn(),
    beginOpacityGesture: vi.fn(), resetOpacityGesture: vi.fn(), setOpacity: vi.fn(), setAscentOnly: vi.fn(),
    setUnits: vi.fn(), setTheme: vi.fn(), setWindgramTheme: vi.fn(), togglePacks: vi.fn(), clearLocationData: vi.fn()
  };
  return { build, store, commands, appCommands: commands as unknown as PreviewCommands };
}

let host: HTMLElement;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); });
afterEach(() => { render(null, host); host.remove(); vi.useRealTimers(); });
const pointer = (target: Element, type: string, init: Record<string, unknown> = {}) => {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerType: 'touch', pointerId: 1, button: 0, buttons: 1, ...init });
  target.dispatchEvent(event);
};

describe('first visit', () => {
  function open() {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-10-30T02:00:00Z')); // 22:00 in New York.
    const first = firstVisitArea('America/Toronto')!;
    const { initial, Example } = createStartup('', null, false, { first, zone: first.zone });
    const store = createPreviewStore(initial), build = fixtureBuild();
    const frame = (index: number) => store.writer.forecast({ build, selectedFrame: build.manifest.frames[index]!.id });
    const locate = vi.fn(() => store.writer.location({ message: 'Location permission denied' }));
    const commands = { ...world().appCommands, locate, pointElsewhere: () => null };
    act(() => render(<App view={store.view} commands={commands} Example={Example} />, host));
    return { store, frame, locate, cue: () => host.querySelector<HTMLButtonElement>('.example-area') };
  }

  it('uses the displayed local day, keeps Search on denial and closes on request', () => {
    const { cue, frame, locate } = open();
    expect(locate).not.toHaveBeenCalled();
    expect(cue()?.textContent).toBe('Example · New York');
    act(() => frame(1)); // 02:00 tomorrow.
    expect(cue()?.textContent).toContain('Tomorrow');
    act(() => host.querySelector<HTMLButtonElement>('.locate')!.click());
    expect(locate).toHaveBeenCalledOnce();
    expect(host.querySelector('#site-search')).toBeTruthy();
    expect(cue()?.textContent).toContain('Tomorrow');
    act(() => frame(0)); // Now rounds to 23:00 today.
    expect(cue()?.textContent).toBe('Example · New York');
    act(() => cue()!.click());
    expect(cue()).toBeNull();
  });

  it('drops Tomorrow at local midnight and retires the example on a place pick', () => {
    const { store, frame, cue } = open();
    act(() => frame(1));
    expect(cue()?.textContent).toContain('Tomorrow');
    act(() => { vi.advanceTimersByTime(2 * 3_600_000); });
    expect(cue()?.textContent).toBe('Example · New York');
    const mapCenter = store.view.forecast.value.mapCenter;
    act(() => store.writer.forecast({ mapCenter: { lat: 40.3, lng: 44.6 }, timeZone: 'Asia/Yerevan' }));
    act(() => store.writer.forecast({ mapCenter }));
    expect(cue()).toBeNull();
  });

  it('stays dismissed after inspecting a point in the example area', () => {
    const { store, cue } = open();
    act(() => store.writer.point({ open: true }));
    act(() => store.writer.point({ open: false }));
    expect(cue()).toBeNull();
  });
});

describe('FieldDock', () => {
  const mount = (w: ReturnType<typeof world>) => {
    const onKey = vi.fn(), onLayers = vi.fn();
    render(<FieldDock view={w.store.view} commands={w.commands} onLayers={onLayers} onKey={onKey} />, host);
    return { onKey, onLayers, field: (id: string) => host.querySelector<HTMLButtonElement>(`[data-field="${id}"]`)! };
  };

  it('keeps Dry top, Ridge and Convergence in thumb reach and warms only the other dock scalars', () => {
    const w = world(['usable-lift-agl', 'bl-convergence', 'star-rating']), dock = mount(w);
    expect([...host.querySelectorAll<HTMLElement>('#layer-picker button')].map(el => el.dataset.field))
      .toEqual(['lift', 'ridge', 'bl-convergence', 'star-rating']);
    expect(otherRowLayers('lift', true)).toEqual(['bl-w', 'star-rating']);
    expect(dock.field('lift').getAttribute('aria-keyshortcuts')).toBe('L');
    dock.field('lift').click();
    expect(dock.onKey).toHaveBeenCalledOnce();
    dock.field('ridge').click();
    expect(w.commands.selectRidge).toHaveBeenCalledOnce();
    dock.field('bl-convergence').click();
    expect(w.commands.selectLayer).toHaveBeenCalledWith('bl-convergence');
  });

  it('ignores a pointer sweep, prepares a settled hover and starts a touch immediately', () => {
    vi.useFakeTimers();
    const w = world(['usable-lift-agl', 'bl-convergence', 'star-rating']);
    w.build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 512 };
    w.store.writer.forecast({ layers: layerOptions(w.build) });
    const dock = mount(w);
    const mouse = { pointerType: 'mouse' };
    pointer(dock.field('bl-convergence'), 'pointerenter', mouse);
    vi.advanceTimersByTime(40);
    pointer(dock.field('bl-convergence'), 'pointerleave', mouse);
    vi.advanceTimersByTime(300);
    expect(w.commands.prepareLayer).not.toHaveBeenCalled();
    const leave = vi.fn(), cancel = vi.fn(), commit = vi.fn();
    w.commands.prepareLayer.mockReturnValueOnce(leave).mockReturnValueOnce(cancel).mockReturnValueOnce(commit);
    const stars = dock.field('star-rating'), convergence = dock.field('bl-convergence');
    pointer(stars, 'pointerenter', mouse);
    vi.advanceTimersByTime(300);
    expect(w.commands.prepareLayer).toHaveBeenCalledExactlyOnceWith('star-rating');
    pointer(stars, 'pointerleave', mouse);
    expect(leave).toHaveBeenCalledOnce();
    pointer(convergence, 'pointerdown');
    expect(w.commands.prepareLayer).toHaveBeenLastCalledWith('bl-convergence');
    pointer(convergence, 'pointercancel');
    expect(cancel).toHaveBeenCalledOnce();
    pointer(stars, 'pointerdown'); pointer(stars, 'pointerup'); pointer(stars, 'pointerleave', { buttons: 0 });
    expect(commit).not.toHaveBeenCalled();
    stars.click();
    expect(w.commands.selectLayer).toHaveBeenCalledBefore(commit);
  });

  it('shows a saved Dry climb on Layers', () => {
    mount(world(undefined, { requestedLayer: 'thermal-velocity', customLayer: 'thermal-velocity' }));
    expect(host.querySelector('#layers-open[aria-pressed="true"]')?.getAttribute('aria-label')).toBe('Layers · Dry climb');
    expect(host.querySelector('#layer-picker [aria-pressed="true"]')).toBeNull();
  });

  it('opens the Ridge key without also selecting the retained scalar Field', () => {
    const w = world(undefined, { ridge: true, requestedLayer: 'thermal-velocity' }), dock = mount(w);
    const ridge = dock.field('ridge');
    expect(host.querySelectorAll('#field-dock [aria-pressed="true"][data-field]')).toHaveLength(1);
    expect(ridge.getAttribute('aria-label')).toBe('Ridge · key');
    expect(ridge.hasAttribute('data-key')).toBe(true);
    expect(host.querySelector('#layers-open')!.hasAttribute('aria-pressed')).toBe(false);
    ridge.click();
    expect(dock.onKey).toHaveBeenCalledOnce();
    expect(w.commands.selectRidge).not.toHaveBeenCalled();
  });

  it('keeps Ridge tappable below its zoom and out of scalar preparation', () => {
    vi.useFakeTimers();
    const w = world();
    w.store.writer.notices({ ridgeFar: true });
    const ridge = mount(w).field('ridge');
    expect(ridge.hasAttribute('data-elsewhere')).toBe(true);
    pointer(ridge, 'pointerenter', { pointerType: 'mouse' });
    pointer(ridge, 'pointerdown'); vi.advanceTimersByTime(600);
    pointer(ridge, 'pointerup'); ridge.click();
    expect(w.commands.selectRidge).not.toHaveBeenCalled();
    expect(w.commands.prepareLayer).not.toHaveBeenCalled();
    w.commands.hint.mockClear();
    ridge.click();
    expect(w.commands.selectRidge).toHaveBeenCalledOnce();
    expect(w.commands.hint).toHaveBeenCalledWith('Zoom in to see ridge lift');
  });

  it('shows a failed Ridge load and key progress on its own button', () => {
    const w = world(undefined, { ridge: true });
    w.store.writer.notices({ ridgeFailed: true });
    render(<FieldDock view={w.store.view} commands={w.commands} loading="key" onLayers={vi.fn()} onKey={vi.fn()} />, host);
    const ridge = host.querySelector('[data-field="ridge"]')!;
    expect(ridge.hasAttribute('data-elsewhere')).toBe(true);
    expect(ridge.getAttribute('aria-description')).toBe("Ridge didn't load");
    expect(host.querySelector('#field-dock [aria-busy="true"]')).toBe(ridge);
    expect(host.querySelector('#layers-open')!.hasAttribute('aria-busy')).toBe(false);
  });

  it('names a Field on a long press without choosing it, and the next plain click still chooses', () => {
    vi.useFakeTimers();
    const w = world(undefined, { requestedLayer: 'thermal-velocity' }), dock = mount(w), target = dock.field('lift');
    pointer(target, 'pointerdown');
    vi.advanceTimersByTime(600);
    expect(w.commands.hint).toHaveBeenCalledOnce();
    pointer(target, 'pointerup'); target.click();
    expect(w.commands.selectLayer).not.toHaveBeenCalled();
    // A long press that ended with no click (the finger slid off) leaves nothing behind for a mouse.
    pointer(target, 'pointerdown');
    vi.advanceTimersByTime(600);
    pointer(target, 'pointerup');
    pointer(target, 'pointerdown', { pointerType: 'mouse' });
    target.click();
    expect(w.commands.selectLayer).toHaveBeenCalledWith('lift');
  });

  it('dims a Field the model lacks and says why once it is chosen', () => {
    const html = (intent: Partial<PreviewIntent>) => { const w = world(['usable-lift-msl', 'usable-lift-agl'], intent); return renderToString(<FieldDock view={w.store.view} commands={w.commands} onLayers={() => {}} onKey={() => {}} />); };
    expect(html({})).toMatch(/data-field="star-rating" data-elsewhere/);
    expect(html({ requestedLayer: 'star-rating', customLayer: null })).toMatch(/data-field="star-rating"[^>]*aria-description="Not in /);
  });

  it('toggles an overlay on one tap either way, opens its key from the caret corner, and names it on a touch long press (#1152)', () => {
    vi.useFakeTimers();
    const w = world(undefined, { cloudsVisible: false, rainVisible: true });
    const dock = mount(w);
    const clouds = host.querySelector<HTMLButtonElement>('#toggle-clouds')!;
    const rain = host.querySelector<HTMLButtonElement>('#toggle-rain')!;
    const caret = (button: HTMLElement) => button.querySelector<HTMLElement>('.sh-key-hit');
    expect([clouds.hasAttribute('data-key'), clouds.getAttribute('aria-pressed'), caret(clouds)]).toEqual([false, 'false', null]);
    expect([rain.hasAttribute('data-key'), rain.getAttribute('aria-pressed'), rain.getAttribute('aria-haspopup'), rain.getAttribute('aria-label')]).toEqual([true, 'true', null, 'Precip and storms']);
    expect(caret(rain)!.getAttribute('aria-hidden')).toBe('true');
    // Touch long-press names an overlay without toggling or opening its key.
    pointer(clouds, 'pointerdown');
    vi.advanceTimersByTime(600);
    expect(w.commands.hint).toHaveBeenCalledWith('Clouds');
    pointer(clouds, 'pointerup'); clouds.click();
    expect(w.commands.toggleWeatherLayer).not.toHaveBeenCalled();
    clouds.click();
    expect(w.commands.toggleWeatherLayer).toHaveBeenLastCalledWith('clouds');
    // An active overlay still turns off on one tap, glyph or bare button alike; only its caret opens the key.
    rain.querySelector('svg')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    rain.click();
    expect(w.commands.toggleWeatherLayer).toHaveBeenCalledTimes(3);
    expect(w.commands.toggleWeatherLayer).toHaveBeenLastCalledWith('rain');
    expect(dock.onKey).not.toHaveBeenCalled();
    caret(rain)!.click();
    expect(dock.onKey).toHaveBeenCalledWith('rain');
    expect(w.commands.toggleWeatherLayer).toHaveBeenCalledTimes(3);
    // While peeking, an overlay is not active on screen: no caret, and a tap toggles.
    w.store.writer.intent({ rainVisible: true, peeking: true });
    render(<FieldDock view={w.store.view} commands={w.commands} onLayers={dock.onLayers} onKey={dock.onKey} />, host);
    expect([rain.hasAttribute('data-key'), rain.getAttribute('aria-pressed'), caret(rain)]).toEqual([false, 'false', null]);
    rain.click();
    expect(w.commands.toggleWeatherLayer).toHaveBeenCalledTimes(4);
  });

  it('hatches clouds and rain the model has none of here', () => {
    const w = world(undefined, { cloudsVisible: true, rainVisible: true });
    w.store.writer.notices({ skyStatus: { clouds: 'unavailable', rain: 'unavailable' } });
    const html = renderToString(<FieldDock view={w.store.view} commands={w.commands} onLayers={() => {}} onKey={() => {}} />);
    expect(html).toMatch(/id="toggle-clouds"[^>]*data-elsewhere/);
    expect(html).toMatch(/id="toggle-rain"[^>]*data-elsewhere/);
  });

  it('mutes the ramp and marks Layers when the Field on screen draws nothing in view', () => {
    const w = world(['usable-lift-msl', 'usable-lift-agl', 'surface-lcl-msl'], { requestedLayer: 'surface-lcl-msl', customLayer: 'surface-lcl-msl' });
    w.store.writer.overlay({ ...emptyOverlay, displayed: { build: w.build, layer: 'surface-lcl-msl', frame: w.build.manifest.frames[0]!.id! } });
    const dock = () => renderToString(<><FieldDock view={w.store.view} commands={w.commands} onLayers={() => {}} onKey={() => {}} /><ClockRamp view={w.store.view} /></>);
    expect(dock()).not.toMatch(/sh-clock-ramp" data-muted/);
    expect(dock()).toMatch(/id="layers-open"[^>]*title="Layers"/);
    expect(dock()).not.toMatch(/id="layers-open"[^>]*aria-description/);
    w.store.writer.notices({ cloudNote: 'No cloud base in view' });
    expect(dock()).toMatch(/sh-clock-ramp" data-muted/);
    expect(dock()).toMatch(/id="layers-open"[^>]*data-elsewhere[^>]*aria-description="No cloud base in view"/);
  });
});

describe('WindColumn', () => {
  const mount = (w: ReturnType<typeof world>) => { render(<WindColumn view={w.store.view} commands={w.commands} />, host); return host.querySelector<HTMLElement>('.sh-wind')!; };
  const labels = () => [...host.querySelectorAll('.sh-wind-rung > span')].map(node => node.textContent);

  it('labels the ladder in at most four characters and gives the exact height on the pill', () => {
    const w = world(undefined, { units: { system: 'imperial' }, windHeight: 4000 });
    mount(w);
    expect(labels()).toEqual(['70', '820', '3.3k', '13k']);
    expect(host.querySelector('.sh-wind-pill')!.textContent).toBe('13,100ft AGL');
    expect(host.querySelector('.sh-wind-track')!.getAttribute('aria-valuetext')).toBe('13,100 ft AGL');
    w.store.writer.intent({ reference: 'msl', windHeight: 5500 });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    expect(labels()).toEqual(['330', '3.3k', '9.8k', '18k']);
  });

  it('names the reference in use inside the column and swaps it on a tap; where nothing reads a height a tap says why', () => {
    const w = world(undefined, { windVisible: true, windHeight: 4000, reference: 'agl' });
    mount(w);
    const reference = host.querySelector<HTMLButtonElement>('.sh-wind-col > .sh-ref')!;
    expect(reference.textContent).toBe('AGL');
    reference.click();
    expect(w.commands.selectReference).toHaveBeenLastCalledWith('msl');
    w.store.writer.intent({ reference: 'msl' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    expect(reference.textContent).toBe('MSL');
    reference.click();
    expect(w.commands.selectReference).toHaveBeenLastCalledWith('agl');
    w.store.writer.intent({ windVisible: false, customLayer: 'thermal-velocity' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    expect(reference.getAttribute('aria-disabled')).toBe('true');
    reference.click();
    expect(w.commands.hint).toHaveBeenCalledOnce();
    expect(w.commands.selectReference).toHaveBeenCalledTimes(2);
  });

  it('sets a height from each end and from a press on the ladder, both ends of it included', () => {
    const w = world(undefined, { windVisible: true, windHeight: 'surface' });
    mount(w);
    const [top, surface] = [...host.querySelectorAll<HTMLButtonElement>('.sh-wind-end')], track = host.querySelector<HTMLElement>('.sh-wind-track')!;
    const slide = host.querySelector<HTMLElement>('.sh-wind-slide')!;
    expect(top!.getAttribute('aria-label')).toBe('TOL · Wind at top of lift');
    expect(surface!.getAttribute('aria-label')).toBe('SFC · Wind at the surface');
    top!.click();
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'lift', visible: true }));
    surface!.click();
    expect(w.commands.setWind).toHaveBeenCalledOnce();
    // Rungs from 108 (4000) down to 208 (20), 11 px apart.
    track.getBoundingClientRect = () => ({ top: 100, height: 116 }) as DOMRect;
    slide.setPointerCapture = () => {};
    // A press follows the finger live; its release saves the height it reached.
    pointer(track, 'pointerdown', { clientY: 104 });
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 4000 }), true);
    w.store.writer.intent({ windHeight: 4000 });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    pointer(track, 'pointerup', { clientY: 104 });
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 4000 }));
    pointer(track, 'pointerdown', { clientY: 212 });
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 20 }), true);
    // Moving within a rung asks for nothing more; half a rung past the last one is the end.
    slide.hasPointerCapture = () => true;
    const calls = w.commands.setWind.mock.calls.length;
    pointer(track, 'pointermove', { clientY: 211 });
    expect(w.commands.setWind.mock.calls.length).toBe(calls);
    pointer(track, 'pointermove', { clientY: 230 });
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'surface' }), true);
    // A press the browser will not capture has no release to wait for: it is saved at once.
    pointer(track, 'pointerup', { clientY: 230 });
    slide.setPointerCapture = () => { throw new Error('NotFoundError'); };
    pointer(track, 'pointerdown', { clientY: 104 });
    expect(w.commands.setWind.mock.calls.at(-1)).toHaveLength(1);
  });

  it('commits a drag that returns to the original rung before a redraw', () => {
    const w = world(undefined, { windVisible: true, windHeight: 20 });
    w.commands.setWind.mockImplementation(({ height }) => w.store.writer.intent({ windHeight: height }));
    mount(w);
    const track = host.querySelector<HTMLElement>('.sh-wind-track')!;
    track.getBoundingClientRect = () => new DOMRect(0, 100, 10, 116);
    host.querySelector<HTMLElement>('.sh-wind-slide')!.setPointerCapture = () => {};
    pointer(track, 'pointerdown', { clientY: 108 });
    expect(w.store.view.intent.peek().windHeight).toBe(4000);
    pointer(track, 'pointermove', { clientY: 208 });
    pointer(track, 'pointerup', { clientY: 208 });
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 20 }));
  });

  it('runs one drag from an end through the ladder into the other end, and keeps a still press on an end a tap', () => {
    const w = world(undefined, { windVisible: true, windHeight: 1000 });
    mount(w);
    const [top, surface] = [...host.querySelectorAll<HTMLButtonElement>('.sh-wind-end')], track = host.querySelector<HTMLElement>('.sh-wind-track')!;
    const slide = host.querySelector<HTMLElement>('.sh-wind-slide')!;
    track.getBoundingClientRect = () => ({ top: 100, height: 116 }) as DOMRect;
    slide.setPointerCapture = () => {}; slide.hasPointerCapture = () => true;
    // A still press on TOL picks it once: the click its release makes does nothing more.
    pointer(top!, 'pointerdown', { clientY: 80 }); pointer(top!, 'pointermove', { clientY: 84 });
    expect(w.commands.setWind).not.toHaveBeenCalled();
    pointer(top!, 'pointerup', { clientY: 84 }); top!.click();
    expect(w.commands.setWind.mock.calls).toEqual([[expect.objectContaining({ height: 'lift' })]]);
    w.store.writer.intent({ windHeight: 'lift' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    // From TOL down every rung to SFC, live, then saved once at the release. The touch TOL held until the slide takes it is no release.
    pointer(top!, 'pointerdown', { clientY: 80 });
    pointer(top!, 'pointermove', { clientY: 120 });
    pointer(top!, 'lostpointercapture');
    for (const y of [160, 212, 232]) pointer(slide, 'pointermove', { clientY: y });
    expect(w.commands.setWind.mock.calls.slice(1).map(([state, live]) => [state.height, live])).toEqual([[3000, true], [750, true], [20, true], ['surface', true]]);
    w.store.writer.intent({ windHeight: 'surface' });
    pointer(surface!, 'pointerup', { clientY: 232 });
    expect(w.commands.setWind.mock.calls.at(-1)).toEqual([expect.objectContaining({ height: 'surface' })]);
    // A mouse let go off the slide leaves no press to follow the hover.
    pointer(top!, 'pointerdown', { clientY: 80, pointerType: 'mouse' });
    const before = w.commands.setWind.mock.calls.length;
    pointer(slide, 'pointermove', { clientY: 160, pointerType: 'mouse', buttons: 0 });
    pointer(slide, 'pointermove', { clientY: 200, pointerType: 'mouse', buttons: 1 });
    expect(w.commands.setWind.mock.calls.length).toBe(before);
    // A press that changed nothing saves nothing.
    const calls = w.commands.setWind.mock.calls.length;
    w.store.writer.wind({ supported: false });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    pointer(track, 'pointerdown', { clientY: 150 });
    for (const y of [120, 160, 200]) pointer(track, 'pointermove', { clientY: y });
    pointer(track, 'pointerup', { clientY: 200 });
    expect(w.commands.setWind.mock.calls.length).toBe(calls);
    expect(w.commands.hint).toHaveBeenCalled();
  });

  it('brings the wind back from a peek on a tap at the height already chosen', () => {
    const w = world(undefined, { windVisible: true, windHeight: 'lift', peeking: true });
    const column = mount(w);
    expect(column.hasAttribute('data-off')).toBe(true);
    host.querySelector<HTMLButtonElement>('.sh-wind-end')!.click();
    expect(w.commands.setWind).toHaveBeenCalledWith(expect.objectContaining({ height: 'lift', visible: true }));
  });

  it('says why a model without wind sets none', () => {
    const w = world(undefined, { windVisible: true });
    w.store.writer.wind({ supported: false });
    mount(w);
    host.querySelector<HTMLButtonElement>('.sh-wind-end')!.click();
    host.querySelector<HTMLButtonElement>('.sh-wind-switch')!.click();
    expect(w.commands.setWind).not.toHaveBeenCalled();
    expect(w.commands.toggleWeatherLayer).not.toHaveBeenCalled();
    expect(w.commands.hint).toHaveBeenCalledTimes(2);
  });

  it('hatches the switch and says so when the wind is on with none to draw', () => {
    const w = world(undefined, { windVisible: true, windHeight: 'lift' });
    w.store.writer.wind({ supported: true, status: 'unavailable' });
    mount(w);
    const button = host.querySelector<HTMLButtonElement>('.sh-wind-switch')!;
    expect([button.dataset.status, button.title]).toEqual(['unavailable', 'Wind unavailable']);
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Wind unavailable');
    w.store.writer.wind({ supported: true, status: 'loading' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    expect([button.dataset.status, button.getAttribute('aria-busy')]).toEqual([undefined, 'true']);
  });
});

describe('WindColumn folded', () => {
  it('opens the ladder from its stub, and folds it on a chosen height, a press elsewhere that does nothing else, or Escape', async () => {
    vi.useFakeTimers();
    const flush = () => vi.advanceTimersByTimeAsync(30);
    const controller = new AbortController(), stack = createDismissStack(document, controller.signal);
    const w = world(undefined, { windVisible: true, windHeight: 'surface' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    const root = host.querySelector<HTMLElement>('.sh-wind')!, stub = host.querySelector<HTMLButtonElement>('.sh-wind-more')!, track = host.querySelector<HTMLElement>('.sh-wind-track')!;
    // With the ladder in view the stub has no height, and a key press on it opens nothing.
    stub.click(); await flush();
    expect(root.hasAttribute('data-open')).toBe(false);
    Object.defineProperty(stub, 'offsetHeight', { value: 32 });
    // Open, the ladder has its height: what has none takes no focus.
    Object.defineProperty(track, 'offsetHeight', { value: 110 });
    stub.inert = false;
    const open = async () => { stub.focus(); stub.click(); await flush(); expect([root.hasAttribute('data-open'), stub.getAttribute('aria-expanded'), document.activeElement]).toEqual([true, 'true', track]); };
    await open();
    // A tap folds it on its click, not on the release: the column must not move under the finger first.
    track.getBoundingClientRect = () => ({ top: 100, height: 116 }) as DOMRect;
    const slide = host.querySelector<HTMLElement>('.sh-wind-slide')!;
    slide.setPointerCapture = () => {};
    pointer(track, 'pointerdown', { clientY: 150 }); pointer(track, 'pointerup', { clientY: 152 });
    await flush();
    expect(root.hasAttribute('data-open')).toBe(true);
    track.click();
    await flush();
    expect(root.hasAttribute('data-open')).toBe(false);
    // A drag ends with no click: the release folds it, wherever it ends.
    await open();
    slide.hasPointerCapture = () => true;
    pointer(track, 'pointerdown', { clientY: 150 }); pointer(track, 'pointermove', { clientY: 190 }); pointer(track, 'pointerup', { clientY: 152 });
    await flush();
    expect(root.hasAttribute('data-open')).toBe(false);
    // So does a press the browser cancels.
    await open();
    pointer(track, 'pointerdown', { clientY: 150 }); pointer(track, 'pointercancel');
    await flush();
    expect(root.hasAttribute('data-open')).toBe(false);
    await open();
    host.querySelector<HTMLButtonElement>('.sh-wind-end')!.click();
    await flush();
    expect(root.hasAttribute('data-open')).toBe(false);
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'lift' }));
    await open();
    expect(stack.pressOutside(track)).toBe(false);
    expect(root.hasAttribute('data-open')).toBe(true);
    stack.pressOutside(document.body);
    await flush();
    expect(root.hasAttribute('data-open')).toBe(false);
    const click = new Event('click', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    // Escape takes the ladder alone: the layer under it stays.
    const behind = vi.fn(), off = stack.register(document.createElement('div'), behind);
    await open();
    expect(stack.closeTop(null)).toBe(true);
    await flush();
    expect([root.hasAttribute('data-open'), behind.mock.calls.length, document.activeElement]).toEqual([false, 0, stub]);
    off(); controller.abort();
  });
});

describe('WindColumn with none to draw', () => {
  it('says which on a tap at the hatched pill or the height already chosen', () => {
    const w = world(undefined, { windVisible: true, windHeight: 1000, reference: 'msl' });
    w.store.writer.wind({ supported: true, status: 'below-terrain' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    host.querySelector<HTMLElement>('.sh-wind-pill')!.click();
    expect(w.commands.hint).toHaveBeenLastCalledWith('Below terrain');
    w.store.writer.intent({ windHeight: 'surface' });
    w.store.writer.wind({ supported: true, status: 'unavailable' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    host.querySelectorAll<HTMLButtonElement>('.sh-wind-end')[1]!.click();
    expect(w.commands.hint).toHaveBeenLastCalledWith('Wind unavailable');
    expect(w.commands.setWind).not.toHaveBeenCalled();
    // Another height is still a choice.
    host.querySelectorAll<HTMLButtonElement>('.sh-wind-end')[0]!.click();
    expect(w.commands.setWind).toHaveBeenCalledOnce();
  });

  it('dims underground MSL rungs and skips them on keyboard navigation and drag', () => {
    const w = world(undefined, { windVisible: true, windHeight: 1500, reference: 'msl' });
    w.store.writer.wind({ supported: true, status: 'ready', groundM: 1480 });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    const rungs = () => [...host.querySelectorAll<HTMLElement>('.sh-wind-rung')];
    const below = rungs().filter(node => node.hasAttribute('data-below'));
    expect(below).toHaveLength(5);
    expect(below[0]!.getAttribute('title')).toBe('Below terrain');
    expect(below[0]!.getAttribute('aria-hidden')).toBe('true');
    expect(below[0]!.hasAttribute('aria-label')).toBe(false);
    expect(rungs().every(node => node.getAttribute('aria-hidden') === 'true')).toBe(true);

    const track = host.querySelector<HTMLElement>('.sh-wind-track')!;
    expect(track.getAttribute('aria-description')).toBe('1,500 m+');
    const key = (k: string) => track.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    // ArrowDown and ArrowLeft from 1500 skip underground 1000..100 straight to surface.
    key('ArrowDown');
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'surface' }));
    key('ArrowLeft');
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'surface' }));
    // ArrowUp and ArrowRight from surface skip underground 100..1000 straight to 1500.
    w.store.writer.intent({ windHeight: 'surface' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    key('ArrowUp');
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 1500 }));
    key('ArrowRight');
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 1500 }));
    // Home and End target surface and lift directly.
    key('End');
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'lift' }));
    w.store.writer.intent({ windHeight: 'lift' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    key('Home');
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'surface' }));

    // Dragging onto an underground rung snaps to the lowest above-ground rung (1500).
    const slide = host.querySelector<HTMLElement>('.sh-wind-slide')!;
    track.getBoundingClientRect = () => ({ top: 100, height: 116 }) as DOMRect;
    slide.setPointerCapture = () => {};
    pointer(track, 'pointerdown', { clientY: 208 });
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 1500 }), true);

    // Terrain above every MSL rung toggles cleanly between surface and lift.
    w.store.writer.wind({ groundM: 5600 });
    w.store.writer.intent({ windHeight: 'surface' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    expect(rungs().filter(node => node.hasAttribute('data-below'))).toHaveLength(12);
    expect(track.getAttribute('aria-description')).toBe('Below terrain');
    key('ArrowUp');
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'lift' }));
    w.store.writer.intent({ windHeight: 'lift' });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    key('ArrowDown');
    expect(w.commands.setWind).toHaveBeenLastCalledWith(expect.objectContaining({ height: 'surface' }));

    // AGL mode leaves every rung unmarked and clears aria-description regardless of groundM.
    w.store.writer.intent({ reference: 'agl', windHeight: 20 });
    render(<WindColumn view={w.store.view} commands={w.commands} />, host);
    expect(rungs().filter(node => node.hasAttribute('data-below'))).toHaveLength(0);
    expect(track.hasAttribute('aria-description')).toBe(false);
  });
});

describe('sheets', () => {
  function focusedSheet(selector: string) {
    const sheet = host.querySelector<HTMLElement>(selector)!;
    expect(document.activeElement).toBe(sheet);
    return sheet;
  }

  it('closes on Escape and on a press outside, swallows that press, and returns focus to its opener', () => {
    const controller = new AbortController(), stack = createDismissStack(document, controller.signal);
    const w = world(), opener = document.createElement('button'), onClose = vi.fn(() => render(null, host));
    document.body.append(opener); opener.focus();
    render(<HelpSheet onClose={onClose} />, host);
    const sheet = focusedSheet('#help-sheet');
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    expect(stack.pressOutside(sheet.querySelector('h2'))).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    stack.pressOutside(document.body);
    expect(onClose).toHaveBeenCalledOnce();
    const click = new Event('click', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(opener);
    render(<KeySheet view={w.store.view} commands={w.commands} onClose={onClose} />, host);
    const key = focusedSheet('#key-sheet');
    key.querySelector<HTMLElement>('.sh-sheet-close')!.focus();
    expect(stack.closeTop(document.activeElement)).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(opener);
    opener.remove(); controller.abort();
  });

  it('marks all four sheets modal and traps Tab and Shift+Tab inside the open sheet', async () => {
    const w = world(), opener = document.createElement('button'), behind = document.createElement('button');
    document.body.append(opener, behind);
    const tab = (init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...init });
      (document.activeElement ?? document.body).dispatchEvent(event);
      return event;
    };
    const cases = [
      ['#settings-sheet', () => <SettingsSheet versions={[]} view={w.store.view} commands={w.commands} onClose={vi.fn()} onGuide={vi.fn()} onHelp={vi.fn()} />],
      ['#layers-sheet', () => <LayersSheet view={w.store.view} commands={w.commands} onClose={vi.fn()} onKey={vi.fn()} />],
      ['#key-sheet', () => <KeySheet view={w.store.view} commands={w.commands} onClose={vi.fn()} />],
      ['#help-sheet', () => <HelpSheet onClose={vi.fn()} />]
    ] as const;
    for (const [selector, view] of cases) {
      opener.focus();
      render(view(), host);
      const sheet = focusedSheet(selector);
      expect(sheet.getAttribute('role')).toBe('dialog');
      expect(sheet.getAttribute('aria-modal')).toBe('true');
      expect(sheet.getAttribute('aria-label')).toBeTruthy();
      render(null, host);
    }

    // Focus trap cycling in SettingsSheet (multiple controls + closed <details> summary as last tabbable).
    opener.focus();
    render(<SettingsSheet versions={[]} view={w.store.view} commands={w.commands} onClose={vi.fn()} onGuide={vi.fn()} onHelp={vi.fn()} />, host);
    const sheet = focusedSheet('#settings-sheet');
    const close = sheet.querySelector<HTMLElement>('.sh-sheet-close')!;
    const summary = sheet.querySelector<HTMLElement>('details.more-about > summary')!;
    const middle = sheet.querySelector<HTMLElement>('#units-metric')!;
    // Tab from the dialog container focuses the first control; Shift+Tab wraps to the last.
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);
    expect(tab({ shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(summary);
    // Tab from the last control wraps to the first.
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);
    // Middle controls leave native Tab order untouched; Ctrl+Tab is never trapped.
    middle.focus();
    expect(tab().defaultPrevented).toBe(false);
    expect(tab({ shiftKey: true }).defaultPrevented).toBe(false);
    close.focus();
    expect(tab({ ctrlKey: true }).defaultPrevented).toBe(false);
    // Focus outside the sheet is pulled back inside on Tab / Shift+Tab.
    behind.focus();
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);
    behind.focus();
    expect(tab({ shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(summary);
    // Hidden controls (e.g. Help's coarse-pointer-hidden switch) are skipped at the boundary.
    render(null, host);
    opener.focus();
    render(<HelpSheet onClose={vi.fn()} />, host);
    const helpSheet = focusedSheet('#help-sheet');
    const helpClose = helpSheet.querySelector<HTMLElement>('.sh-sheet-close')!;
    const helpSwitch = helpSheet.querySelector<HTMLElement>('.sh-help-keys')!;
    const helpTerms = await vi.waitFor(() => {
      const terms = helpSheet.querySelector<HTMLElement>('.sh-help-terms');
      if (!terms) throw new Error('Waiting for Help terms');
      return terms;
    }, { interval: 5 });
    expect(helpTerms.textContent).toContain('Dry top');
    const fields = helpSheet.querySelector('[aria-label="Fields"]')!;
    expect([...fields.querySelectorAll('b')].slice(0, 3).map(b => b.textContent)).toEqual(['Dry top', 'Ridge', 'Convergence']);
    expect([...fields.querySelectorAll('.sh-help-row')].find(row => row.querySelector('b')?.textContent === 'Dry climb')?.querySelector('kbd')?.textContent).toBe('T');
    helpSwitch.style.display = 'none';
    helpTerms.style.display = 'none';
    expect(tab({ shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(helpClose);
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(helpClose);
    render(null, host);
    opener.remove(); behind.remove();
  });

  it('renders a focused KeySheet with toggle switch and legend for active Clouds and Precip overlays', () => {
    const w = world(undefined, { cloudsVisible: true, rainVisible: true });
    w.store.writer.overlay({ ...emptyOverlay, displayed: { build: w.build, layer: 'usable-lift-agl', frame: w.build.manifest.frames[0]!.id! } });
    w.store.writer.notices({ skyStatus: { clouds: 'unavailable', rain: 'ready', coarseClouds: true } });

    render(<KeySheet view={w.store.view} commands={w.commands} overlay="clouds" onClose={vi.fn()} />, host);
    expect(host.querySelector('#key-sheet h2')!.textContent).toBe('Clouds');
    expect(host.querySelector('#legend-field-note')!.textContent).toBe('Clouds unavailable here');
    expect(host.textContent).toContain('Cloud · coarse');
    expect(host.textContent).toContain('Total cover');
    const cloudSwitch = host.querySelector<HTMLButtonElement>('#key-toggle-clouds')!;
    expect(cloudSwitch.getAttribute('role')).toBe('switch');
    expect(cloudSwitch.getAttribute('aria-checked')).toBe('true');
    cloudSwitch.click();
    expect(w.commands.toggleWeatherLayer).toHaveBeenCalledWith('clouds');
    // Turning the overlay off while the sheet stays open clears the unavailable note and unchecks the switch.
    w.store.writer.intent({ cloudsVisible: false });
    render(<KeySheet view={w.store.view} commands={w.commands} overlay="clouds" onClose={vi.fn()} />, host);
    expect(host.querySelector<HTMLButtonElement>('#key-toggle-clouds')!.getAttribute('aria-checked')).toBe('false');
    expect(host.querySelector('#legend-field-note')).toBeNull();

    render(<KeySheet view={w.store.view} commands={w.commands} overlay="rain" onClose={vi.fn()} />, host);
    expect(host.querySelector('#key-sheet h2')!.textContent).toBe('Precip and storms');
    expect(host.querySelector('#legend-field-note')).toBeNull();
    expect(host.textContent).toContain('Precip');
    expect(host.textContent).toContain('Storm');
    const rainSwitch = host.querySelector<HTMLButtonElement>('#key-toggle-rain')!;
    expect(rainSwitch.getAttribute('aria-checked')).toBe('true');
    rainSwitch.click();
    expect(w.commands.toggleWeatherLayer).toHaveBeenCalledWith('rain');
  });

  it('switches launches from Layers', () => {
    const w = world(undefined, { sitesVisible: false });
    const { commands } = w;
    render(<LayersSheet view={w.store.view} commands={commands} onClose={vi.fn()} onKey={vi.fn()} />, host);
    const row = host.querySelector<HTMLButtonElement>('#toggle-launches')!;
    expect([row.textContent, row.getAttribute('aria-checked')]).toEqual(['Launches', 'false']);
    row.click();
    expect(commands.setLaunches).toHaveBeenCalledWith(true);
  });

  it('says why a switch will draw nothing when it is turned on, and stays quiet when it is turned off', () => {
    const w = world(undefined, { convergenceLinesVisible: false });
    const { commands } = w;
    render(<LayersSheet view={w.store.view} commands={commands} onClose={vi.fn()} onKey={vi.fn()} />, host);
    const lines = host.querySelector<HTMLButtonElement>('#toggle-convergence-lines')!;
    expect(lines.title).not.toBe('');
    lines.click();
    expect(commands.hint).toHaveBeenCalledWith(lines.title);
    expect(commands.toggleWeatherLayer).toHaveBeenCalledWith('convergenceLines');
    commands.hint.mockClear();
    w.store.writer.intent({ convergenceLinesVisible: true });
    render(<LayersSheet view={w.store.view} commands={commands} onClose={vi.fn()} onKey={vi.fn()} />, host);
    host.querySelector<HTMLButtonElement>('#toggle-convergence-lines')!.click();
    expect(commands.hint).not.toHaveBeenCalled();
  });

  it('says on the Convergence lines switch that the hour failed to load (#2000)', () => {
    const w = world(['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'], { convergenceLinesVisible: true });
    Object.assign(w.build.manifest.surfaces.find(surface => surface.kind === 'native')!, { grid: { ...NORTHERN_LAMBERT, dxM: 3000, dyM: 3000 } });
    const lines = () => { render(<LayersSheet view={w.store.view} commands={w.commands} onClose={vi.fn()} onKey={vi.fn()} />, host); return host.querySelector('#toggle-convergence-lines')!.getAttribute('aria-description'); };
    expect(lines()).toBeNull();
    w.store.writer.notices({ convergenceFailed: true });
    expect(lines()).toBe("Convergence lines didn't load");
  });

  it('opens the key from the chosen expert Field, chooses another, and offers Help from Settings', () => {
    const w = world(['usable-lift-msl', 'usable-lift-agl', 'surface-lcl-msl', 'cape-jkg'], { requestedLayer: 'cape-jkg', customLayer: 'cape-jkg' });
    const onKey = vi.fn(), onClose = vi.fn(), onGuide = vi.fn(), onHelp = vi.fn();
    render(<LayersSheet view={w.store.view} commands={w.commands} onClose={onClose} onKey={onKey} />, host);
    host.querySelector<HTMLButtonElement>('.layers-tile[data-field="cape-jkg"]')!.click();
    expect(onKey).toHaveBeenCalledOnce();
    host.querySelector<HTMLButtonElement>('.layers-tile[data-field="surface-lcl-msl"]')!.click();
    expect(w.commands.selectLayer).toHaveBeenCalledWith('surface-lcl-msl');
    expect(onClose).toHaveBeenCalledOnce();
    render(null, host);
    render(<SettingsSheet versions={[]} view={w.store.view} commands={w.commands} onClose={onClose} onGuide={onGuide} onHelp={onHelp} />, host);
    host.querySelector<HTMLButtonElement>('#settings-guide')!.click();
    expect(onGuide).toHaveBeenCalledOnce();
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => /Help/.test(button.textContent ?? ''))!.click();
    expect(onHelp).toHaveBeenCalledOnce();
  });

  it('keeps the dock order in Layers and gives Dry climb its tile, T and key', () => {
    const w = world(undefined, { ridge: true }), onKey = vi.fn(), onClose = vi.fn();
    const show = () => render(<LayersSheet view={w.store.view} commands={w.commands} onClose={onClose} onKey={onKey} />, host);
    show();
    const tiles = [...host.querySelectorAll<HTMLButtonElement>('.layers-tile')];
    expect(tiles.map(tile => tile.dataset.field)).toEqual(['lift', 'ridge', 'bl-convergence', 'star-rating', 'xc-distance', 'thermal-velocity', 'cape-jkg', 'surface-lcl-msl', 'cloud-cover-total', 'visibility']);
    expect(tiles.filter(tile => tile.getAttribute('aria-pressed') === 'true')).toEqual([tiles[1]]);
    expect(tiles[1]!.querySelector('.exp-badge')?.textContent).toBe('Experimental');
    expect(tiles[2]!.querySelector('.exp-badge')?.textContent).toBe('Experimental');
    expect(tiles[4]!.querySelector('.exp-badge')?.textContent).toBe('Experimental');
    expect(tiles[8]!.querySelector('.exp-badge')).toBeNull();
    expect(tiles[9]!.querySelector('.exp-badge')?.textContent).toBe('Experimental');
    expect(tiles[0]!.querySelector('.exp-badge')).toBeNull();
    // In Auto mode, Visibility stays enabled with its ramp even when the shown build lacks it.
    w.store.writer.intent({ model: 'auto' });
    show();
    const autoVis = host.querySelector<HTMLButtonElement>('.layers-tile[data-field="visibility"]')!;
    expect(autoVis.hasAttribute('data-elsewhere')).toBe(false);
    expect(autoVis.querySelector<HTMLElement>('.layers-tile-ramp')?.style.getPropertyValue('--swatch-bg')).toContain('linear-gradient');
    expect(host.querySelector('#toggle-convergence-lines .exp-badge')?.textContent).toBe('Experimental');
    const dry = tiles[5]!;
    expect(dry.getAttribute('aria-keyshortcuts')).toBe('T');
    dry.click();
    expect(w.commands.selectLayer).toHaveBeenCalledWith('thermal-velocity');
    expect(onClose).toHaveBeenCalledOnce();
    w.store.writer.intent({ ridge: false, requestedLayer: 'thermal-velocity', customLayer: 'thermal-velocity' });
    show();
    dry.click();
    expect(onKey).toHaveBeenCalledOnce();
  });

  it('marks the Ridge KeySheet as Experimental with its explanation', async () => {
    const w = world(undefined, { ridge: true });
    render(<KeySheet view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    expect(host.querySelector('#key-sheet .sh-sheet-head .exp-badge')?.textContent).toBe('Experimental');
    await vi.waitFor(() => expect(host.querySelector('#legend-note')?.textContent).toContain('terrain and wind'));
  });

  it('exposes the XC Hazard hatching switch in KeySheet and hides the hazard chip when off', async () => {
    const w = world(undefined, { xcDistance: true, xcHatches: true });
    render(<KeySheet view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    const toggle = host.querySelector<HTMLButtonElement>('#toggle-xc-hatches')!;
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await vi.waitFor(() => expect(host.textContent).toContain('hazard'));
    toggle.click();
    expect(w.commands.setXcHatches).toHaveBeenCalledWith(false);
    w.store.writer.intent({ xcHatches: false });
    render(<KeySheet view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    expect(host.querySelector('#toggle-xc-hatches')?.getAttribute('aria-checked')).toBe('false');
    await vi.waitFor(() => expect([...host.querySelectorAll('.mini-chip')].some(c => c.textContent === 'hazard')).toBe(false));
  });

  it('marks the Convergence KeySheet as Experimental with its explanation', () => {
    const w = world(['usable-lift-agl', 'bl-convergence'], { requestedLayer: 'bl-convergence', customLayer: 'bl-convergence' });
    w.store.writer.overlay({ ...emptyOverlay, displayed: { build: w.build, frame: w.build.manifest.frames[0]!.id!, layer: 'bl-convergence' } });
    render(<KeySheet view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    expect(host.querySelector('#key-sheet .sh-sheet-head .exp-badge')?.textContent).toBe('Experimental');
    expect(host.querySelector('#legend-note')?.textContent).toContain('Experimental');
  });

  it('shows the 3-chip Airspace legend in KeySheet when airspace is visible', () => {
    const w = world(undefined, { airspaceVisible: true });
    render(<KeySheet view={w.store.view} commands={w.commands} onClose={vi.fn()} />, host);
    const chips = [...host.querySelectorAll('#key-sheet .mini-chip')].map(el => el.textContent?.trim());
    expect(chips).toEqual(expect.arrayContaining(['Controlled', 'No-go', 'Caution']));
    const cautionLine = [...host.querySelectorAll('#key-sheet .mini-chip')].find(el => el.textContent?.trim() === 'Caution')?.querySelector('line');
    expect(cautionLine?.getAttribute('stroke-dasharray')).toBe('4 3');
  });
});

it('reads the hover wind with its height in full and holds the arrow slot when calm', () => {
  const southWest = { u: 3.75, v: 3.75 };
  const tag = (html: string) => /class="reticle-tag">([^<]*)</.exec(html)?.[1];
  const at = (height: 'lift' | 'surface' | number, units: 'metric' | 'imperial', sample: { u: number; v: number; surface?: true } = southWest, reference: 'agl' | 'msl' = 'agl') =>
    hoverHtml(reticleParts(null, sample, height, units, undefined, reference), units);
  expect(tag(at(1500, 'metric'))).toBe('1,500 m');
  expect(tag(at(3000, 'imperial', southWest, 'msl'))).toBe('9,800 ft MSL');
  expect(tag(at('lift', 'metric'))).toBe('TOL');
  expect(tag(at('lift', 'metric', { ...southWest, surface: true }))).toBe('SFC');
  expect(tag(at('surface', 'metric'))).toBeUndefined();
  expect(at(1500, 'metric')).toContain('<path');
  expect(at(1500, 'metric', { u: 0.1, v: 0.1 })).toMatch(/sh-hover-arrow[^>]*><\/svg>/);
});

describe('App', () => {
  const page = (forecast: Parameters<ReturnType<typeof world>['store']['writer']['forecast']>[0] = {}) => {
    const w = world();
    w.store.writer.forecast(forecast);
    return renderToString(<App view={w.store.view} commands={w.appCommands} />);
  };

  it('gives every controller the host it looks up by id', () => {
    const html = page();
    for (const id of ['map', 'topbar', 'right-rail', 'map-controls', 'map-dock', 'field-dock', 'clock', 'clock-foot', 'frame-status', 'route-host', 'packs-host', 'settings-open', 'forecast-here'])
      expect(html, id).toContain(`id="${id}"`);
  });

  it('opens Search and Help by key without dispatching synthetic clicks', async () => {
    const controller = new AbortController(), { signal } = controller;
    const { store, appCommands } = world();
    const commands = { ...appCommands, prepareSiteSearch: async () => true, findSites: () => [], searchMarks: () => null };
    const shell = mountApp({ store, commands, start() {}, dispose() {} }, host);
    const popovers = createDismissStack(document, signal);
    installShortcuts({ root: host, signal, store, commands, shell, popovers, point: { isOpen: () => false, back() {} }, stepFrame: () => false });
    const clicks = vi.fn();
    host.addEventListener('click', clicks);
    const key = (key: string) => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
    try {
      await key('/');
      expect(document.activeElement).toBe(host.querySelector('#site-search-panel input'));
      await key('Escape');
      await key('?');
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(host.querySelector('#help-open')?.getAttribute('aria-expanded')).toBe('true');
      expect(clicks).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      shell.unmount();
    }
  });

  it('cancels a pending sheet on Escape without closing the place underneath', async () => {
    const gate = deferred(), load = lazy.importWithStyles;
    vi.spyOn(lazy, 'importWithStyles').mockImplementation((fn, scope) =>
      scope === 'sheets' ? gate.promise.then(() => load(fn, scope)) : load(fn, scope));
    const controller = new AbortController(), { signal } = controller;
    const popovers = createDismissStack(document, signal), back = vi.fn();
    const { store, appCommands } = world(), commands = { ...appCommands, pointElsewhere: () => null };
    store.writer.point({ open: true });
    installShortcuts({ root: host, signal, store, commands, popovers, point: { isOpen: () => true, back }, stepFrame: () => false });
    try {
      act(() => render(<App view={store.view} commands={commands} />, host));
      const help = host.querySelector<HTMLButtonElement>('#help-open')!;
      act(() => help.click());
      expect(help.getAttribute('aria-busy')).toBe('true');
      act(() => { help.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
      await act(async () => { gate.resolve(); await vi.dynamicImportSettled(); });
      expect(back).not.toHaveBeenCalled();
      expect(help.hasAttribute('aria-busy')).toBe(false);
      expect(host.querySelector('#help-sheet')).toBeNull();
      help.click();
      await vi.waitFor(() => expect(host.querySelector('#help-sheet')).not.toBeNull());
      expect(popovers.depth).toBe(1);
    } finally { controller.abort(); }
  });

  it('releases the expanded Hourly wind button on rejection and retries on the next click', async () => {
    const load = lazy.importWithStyles;
    const ribbon = vi.fn(async () => { throw new Error('offline'); });
    const spy = vi.spyOn(lazy, 'importWithStyles').mockImplementation((fn, scope) => scope === 'point-wind-ribbon' ? ribbon() : load(fn, scope));
    try {
      const w = world(), commands = { ...w.appCommands, pointElsewhere: () => null };
      w.store.writer.point({ open: true, expanded: true });
      act(() => render(<App view={w.store.view} commands={commands} />, host));
      await vi.dynamicImportSettled();
      const quick = host.querySelector<HTMLButtonElement>('.sh-quick-btn[aria-label="Hourly wind"]')!;
      for (let i = 1; i <= 2; i++) {
        await act(async () => { quick.click(); });
        await vi.waitFor(() => expect(w.commands.hint).toHaveBeenCalledTimes(i));
        expect(quick.getAttribute('aria-pressed')).toBe('false');
      }
    } finally { spy.mockRestore(); }
  });

  it('cancels a pending Hourly wind hover when the Place sheet collapses', async () => {
    const w = world(), commands = { ...w.appCommands, pointElsewhere: () => null };
    w.store.writer.point({ open: true, expanded: true });
    act(() => render(<App view={w.store.view} commands={commands} />, host));
    await vi.dynamicImportSettled();
    vi.useFakeTimers();
    const quick = host.querySelector<HTMLButtonElement>('.sh-quick-btn[aria-label="Hourly wind"]')!;
    pointer(quick, 'pointermove', { pointerType: 'mouse', buttons: 0 });
    act(() => w.store.writer.point({ expanded: false }));
    await act(async () => { await vi.advanceTimersByTimeAsync(HOVER_PEEK_MS); });
    act(() => w.store.writer.point({ expanded: true }));
    expect(quick.getAttribute('aria-pressed')).toBe('false');
  });

  it('switches the Place sheet on a tap of its grip, and resists short brushes while closing on a deliberate pull', async () => {
    const prevMM = window.matchMedia;
    window.matchMedia = (q => ({ matches: q.includes('max-width'), media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
    try {
      const w = world(), commands = { ...w.appCommands, pointAction: vi.fn(), collapsePoint: vi.fn(), closePoint: vi.fn(), pointElsewhere: () => null };
      w.store.writer.point({ open: true });
      act(() => render(<App view={w.store.view} commands={commands} />, host));
      await vi.dynamicImportSettled();
      const place = host.querySelector<HTMLElement>('.sh-place')!;
      const grip = host.querySelector<HTMLButtonElement>('.sh-grip')!;
      place.setPointerCapture = () => {};
      place.releasePointerCapture = () => {};
      // A tap, and a key press, are the click alone.
      pointer(grip, 'pointerdown', { clientY: 500 }); pointer(grip, 'pointerup', { clientY: 502 }); grip.click();
      expect(commands.pointAction).toHaveBeenCalledWith('windgram');
      grip.click();
      expect(commands.pointAction).toHaveBeenCalledTimes(2);
      // A short 30 px brush down springs back and does NOT lose the place.
      const fire = (type: string, clientY: number, button = 0) => {
        const event = new Event(type, { bubbles: true });
        Object.assign(event, { clientX: 0, clientY, pointerId: 1, isPrimary: true, button });
        grip.dispatchEvent(event);
      };
      fire('pointerdown', 500); fire('pointermove', 530); fire('pointerup', 530);
      expect(commands.closePoint).not.toHaveBeenCalled();
      // A deliberate 96 px pull down closes the place.
      fire('pointerdown', 500); fire('pointermove', 596); fire('pointerup', 596);
      expect(commands.closePoint).toHaveBeenCalledOnce();
      expect(commands.pointAction).toHaveBeenCalledTimes(2);
      // Another button's press is not a grab.
      fire('pointerdown', 500, 2); fire('pointermove', 596, 2); fire('pointerup', 596, 2);
      expect(commands.closePoint).toHaveBeenCalledOnce();
    } finally {
      window.matchMedia = prevMM;
    }
  });

  it('opens Help from a real button, which the ? key presses', () => {
    const html = page();
    expect(html).toMatch(/<button id="help-open"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="false"/);
    expect(html).not.toContain('<details id="shortcut-help"');
  });

  it('disables zoom at its limits and when the map has failed', () => {
    const zoom = (html: string) => ['Zoom in', 'Zoom out'].map(label => new RegExp(`aria-label="${label}"[^>]* disabled`).test(html));
    expect(zoom(page({ atMaxZoom: true, atMinZoom: false }))).toEqual([true, false]);
    expect(zoom(page({ atMaxZoom: false, atMinZoom: true }))).toEqual([false, true]);
    expect(zoom(page({ mapFailed: true }))).toEqual([true, true]);
  });

  it('does not re-render TopRight, RouteButton, MapTools, Scale, Freshness, PlaceSheet, ModelPicker, FieldDock, ClockRamp, WindColumn, or Toasts on hour scrub and unrelated updates', () => {
    const counts = new Map<string, number>();
    const opts = options as unknown as { __r?: (vnode: VNode) => void };
    const prev = opts.__r;
    opts.__r = (vnode: VNode) => {
      if (typeof vnode.type === 'function' && vnode.type.name) {
        counts.set(vnode.type.name, (counts.get(vnode.type.name) ?? 0) + 1);
      }
      prev?.(vnode);
    };
    try {
      const w = world(['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'bl-convergence', 'star-rating']);
      const commands = { ...w.appCommands, pointElsewhere: () => null, modelInView: () => true };
      act(() => render(<App view={w.store.view} commands={commands} />, host));

      counts.clear();
      const nextFrame = w.build.manifest.frames[1]!;
      act(() => {
        w.store.writer.forecast({ selectedFrame: nextFrame.id!, mapCenter: { lat: 46.5, lng: 7.5 } });
        w.store.writer.intent({ requestedTime: nextFrame.validTime });
        w.store.writer.overlay({ ...emptyOverlay, displayed: { build: w.build, layer: 'usable-lift-agl', frame: nextFrame.id! } });
        w.store.writer.wind({ groundM: 900 });
      });

      for (const name of ['TopRight', 'RouteButton', 'MapTools', 'Scale', 'Freshness', 'PlaceSheet', 'ModelPicker', 'FieldDock', 'ClockRamp', 'WindColumn', 'Reference', 'Toasts']) {
        expect(counts.get(name) ?? 0, `${name} should not re-render on scrub/pan`).toBe(0);
      }

      // Unrelated notice updates (scaleWidth/scaleText) should only re-render Scale, not Freshness, ModelPicker, FieldDock, or Toasts.
      counts.clear();
      act(() => { w.store.writer.notices({ scaleWidth: 84, scaleText: '20 km' }); });
      expect(counts.get('Scale')).toBe(1);
      for (const name of ['Freshness', 'ModelPicker', 'FieldDock', 'ClockRamp', 'Toasts', 'TopRight']) {
        expect(counts.get(name) ?? 0, `${name} should not re-render on scale change`).toBe(0);
      }

      // Relevant updates still trigger re-renders.
      counts.clear();
      act(() => {
        w.store.writer.intent({ ridge: true, windHeight: 1000 });
        w.store.writer.notices({ hint: 'Saved', freshness: '2 min ago', runAge: '12Z · 2 h old' });
      });
      expect(counts.get('FieldDock')).toBeGreaterThan(0);
      expect(counts.get('ClockRamp')).toBeGreaterThan(0);
      expect(counts.get('WindColumn')).toBeGreaterThan(0);
      expect(counts.get('Toasts')).toBeGreaterThan(0);
      expect(counts.get('Freshness')).toBeGreaterThan(0);
      expect(counts.get('ModelPicker')).toBeGreaterThan(0);

      counts.clear();
      act(() => { w.store.writer.notices({ satelliteFailed: true }); });
      expect(counts.get('Toasts')).toBeGreaterThan(0);
      expect(host.querySelector('#basemap-down')?.textContent).toBe('Satellite tiles unavailable');
      expect(host.querySelector<HTMLElement>('#basemap-down')?.hidden).toBe(false);
    } finally {
      opts.__r = prev;
    }
  });
});
