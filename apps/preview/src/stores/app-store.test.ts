import { describe, expect, it } from 'vitest';
import { capSatelliteOpacities, parseOpacityChoices, SATELLITE_OPACITY_CAP } from './layer-opacity';
import { createStartup } from '../app/startup';
import { createPreviewStore, preparedAxisReadiness, type PreviewInitialState } from './app-store';
import { fixtureBuild } from '~tests/forecast-fixture';

function initial(): PreviewInitialState {
  const base = createStartup('', null).initial;
  return { ...base, intent: { ...base.intent, model: 'gfs', opacityChoices: { 'stone:lift': 0.5 } } };
}

describe('preparedAxisReadiness', () => {
  const frames = ['day1-am', 'day2-noon', 'day3-pm', 'day4-am'].map(id => ({ id }));

  it('intersects exact retained identities across every rendered day', () => {
    expect(preparedAxisReadiness(frames, new Set(['day1-am', 'day2-noon']), new Set(), new Set(['day2-noon', 'day3-pm'])))
      .toEqual({ overviewReady: 1, overviewTotal: 4 });
  });

  it('counts native images as usable previews', () => {
    expect(preparedAxisReadiness(frames, new Set(['day1-am']), new Set(['day3-pm']), new Set(['day3-pm'])))
      .toEqual({ overviewReady: 1, overviewTotal: 4 });
  });

  it('counts raster alone when wind is hidden and excludes identities outside the axis', () => {
    expect(preparedAxisReadiness(frames, new Set(['day1-am', 'unpublished']), new Set(['day4-am', 'unpublished']), null))
      .toEqual({ overviewReady: 2, overviewTotal: 4 });
  });

  it('keeps the full denominator when selected-height wind or raster is missing', () => {
    expect(preparedAxisReadiness(frames, new Set(frames.map(frame => frame.id)), new Set(), new Set()))
      .toEqual({ overviewReady: 0, overviewTotal: 4 });
    expect(preparedAxisReadiness(frames, new Set(), new Set(), new Set(frames.map(frame => frame.id))))
      .toEqual({ overviewReady: 0, overviewTotal: 4 });
  });
});

describe('createPreviewStore', () => {
  it('creates independent instances', () => {
    const first = createPreviewStore(initial()), second = createPreviewStore(initial());
    first.writer.intent({ units: 'imperial' });
    expect(first.view.intent.value.units).toEqual({ system: 'imperial' });
    expect(second.view.intent.value.units).toEqual({ system: 'metric' });
  });

  it('replaces immutable intent objects and preserves unchanged references', () => {
    const store = createPreviewStore(initial());
    const before = store.view.intent.value;
    store.writer.intent({ opacityChoices: { 'stone:lift': 0.4 } });
    expect(store.view.intent.value).not.toBe(before);
    expect(before.opacity).toBe(0.5);
    expect(store.view.intent.value.opacity).toBe(0.4);
    expect(Object.isFrozen(store.view.intent.value)).toBe(true);
    // A patch of identical values keeps the reference and notifies nothing.
    const notices = store.view.notices.value, wind = store.view.wind.value;
    store.writer.notices({ scaleText: notices.scaleText, error: '' });
    store.writer.wind({ status: wind.status, displayed: wind.displayed });
    expect(store.view.notices.value).toBe(notices);
    expect(store.view.wind.value).toBe(wind);
  });

  it('derives opacity from the theme and field: the pilot\'s choice, else the theme default', () => {
    const store = createPreviewStore({ ...initial(), intent: { ...initial().intent, opacityChoices: {} } });
    const opacity = () => store.view.intent.value.opacity;
    expect(opacity()).toBe(0.9);
    store.writer.intent({ theme: 'classic' });
    expect(opacity()).toBe(0.5);
    store.writer.intent({ customLayer: 'thermal-velocity' });
    expect(opacity()).toBe(1);
    store.writer.intent({ opacityChoices: { 'classic:thermal-velocity': 0.3 } });
    expect(opacity()).toBe(0.3);
    store.writer.intent({ customLayer: null });
    expect(opacity()).toBe(0.5);
    store.writer.intent({ theme: 'slate', customLayer: 'thermal-velocity' });
    expect(opacity()).toBe(0.9);
    // Terrain and wave on or off, Convergence keeps one opacity.
    store.writer.intent({ customLayer: 'bl-convergence', opacityChoices: { 'slate:bl-convergence': 0.4 } });
    store.writer.intent({ customLayer: 'bl-w' });
    expect(opacity()).toBe(0.4);
    // A Terrain and wave opacity stored before then fills the shared one where that is unset.
    expect(parseOpacityChoices(JSON.stringify({ 'stone:bl-w': 0.2, 'slate:bl-w': 0.6, 'slate:bl-convergence': 0.3 }))).toEqual({ 'stone:bl-convergence': 0.2, 'slate:bl-convergence': 0.3 });

    // Satellite active auto-caps Field opacity to 0.55 and restores exact prior opacity when turned off.
    store.writer.intent({ theme: 'stone', customLayer: null, opacityChoices: { 'stone:lift': 0.85 }, satelliteVisible: true, satelliteActive: true });
    expect(opacity()).toBe(SATELLITE_OPACITY_CAP);
    // Opacities already below 0.55 (e.g. Classic Lift 0.5) are not raised.
    store.writer.intent({ theme: 'classic', customLayer: null });
    expect(opacity()).toBe(0.5);
    // Slider adjustment during Satellite mode applies without overwriting non-satellite opacity, and capSatelliteOpacities resets >0.55 overrides on fresh toggle-on.
    store.writer.intent({ theme: 'stone', opacityChoices: { 'stone:lift': 0.85, 'sat:stone:lift': 0.72 } });
    expect(opacity()).toBe(0.72);
    store.writer.intent({ satelliteVisible: false, satelliteActive: false });
    expect(opacity()).toBe(0.85);
    expect(capSatelliteOpacities({ 'stone:lift': 0.85, 'sat:stone:lift': 0.72, 'sat:stone:thermal-velocity': 0.4 }))
      .toEqual({ 'stone:lift': 0.85, 'sat:stone:thermal-velocity': 0.4 });
  });

  it('keeps the pinned build instance when publishing status', () => {
    const store = createPreviewStore(initial());
    const build = fixtureBuild();
    store.writer.forecast({ build });
    store.writer.wind({ status: 'loading' });
    expect(store.view.forecast.value.build).toBe(build);
  });

  it('clears errorLink when error is updated without an explicit errorLink, and stays a no-op otherwise', () => {
    const store = createPreviewStore(initial());
    const initialNotices = store.view.notices.value;
    store.writer.notices({ error: '' });
    expect(store.view.notices.value).toBe(initialNotices);

    const link = { href: '/launches', label: 'Launches' };
    store.writer.notices({ error: 'Map needs WebGL2', errorLink: link });
    expect(store.view.notices.value.errorLink).toBe(link);

    store.writer.notices({ error: 'other' });
    expect(store.view.notices.value.error).toBe('other');
    expect(store.view.notices.value.errorLink).toBeNull();
  });

  it('resets hintTone to info when hint is updated without an explicit hintTone', () => {
    const store = createPreviewStore(initial());
    store.writer.notices({ hint: 'Add to Home Screen, download there', hintTone: 'warn' });
    expect(store.view.notices.value.hintTone).toBe('warn');

    store.writer.notices({ hint: 'Copied' });
    expect(store.view.notices.value.hint).toBe('Copied');
    expect(store.view.notices.value.hintTone).toBe('info');
  });
});
