import { describe, expect, it } from 'vitest';
import { FIX_KEY, RECENT_SITES_KEY, VIEW_KEY, WIPE_KEY } from '@av/versions';
import { previewQuery, previewUrl } from '../features/navigation/url-state';
import { WIND_STORAGE_KEY } from '../features/wind/wind-model';
import { FIELDS_STORAGE_KEY } from '../features/controls/field-overlays';
import { firstVisitArea } from './first-visit';
import { createStartup, localeUnits, resolveDisplay } from './startup';

function memoryStorage(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries));
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } };
}

it.each([null, 'previous'])('keeps delayed fixes, camera moves and recent sites out of storage after a device wipe from %s', previous => {
  const device = memoryStorage(previous ? { [WIPE_KEY]: previous } : {});
  const old = createStartup('', device);
  const site = { lat: 46, lon: 7, name: 'Ridge' };
  const camera = new URLSearchParams('lat=46&lon=7&z=10');
  const finish = ({ fixes, preferences }: ReturnType<typeof createStartup>) => {
    fixes.remember({ lat: site.lat, lon: site.lon, accuracy: 5, atMs: Date.now() });
    preferences.setView(camera, null);
    preferences.rememberSite(1, site);
  };
  // The old window has yet to receive its storage event.
  device.setItem(WIPE_KEY, 'next');
  finish(old);
  const saved = () => [FIX_KEY, VIEW_KEY, RECENT_SITES_KEY].map(device.getItem);
  expect(saved()).toEqual([null, null, null]);

  finish(createStartup('', device));
  const fresh = saved();
  expect(fresh.every(Boolean)).toBe(true);
  old.fixes.forget();
  old.preferences.clearView(camera);
  old.preferences.clearRecentSites();
  expect(saved()).toEqual(fresh);
});

it.each(['startup', 'write'])('keeps a fix in memory when reading the wipe marker fails at %s', when => {
  const device = memoryStorage({});
  let blocked = when === 'startup';
  const visit = createStartup('', {
    ...device,
    getItem(key) {
      if (key === WIPE_KEY && blocked) throw new Error('blocked');
      return device.getItem(key);
    }
  });
  blocked = when === 'write';
  const fix = { lat: 46, lon: 7, accuracy: 5, atMs: Date.now() };
  visit.fixes.remember(fix);
  expect(visit.fixes.last()).toEqual(fix);
  expect(device.getItem(FIX_KEY)).toBeNull();
});

const stored = memoryStorage({
  'av.units': 'imperial',
  'preview-lift-opacity': '0.4',
  'preview-layer-opacity': JSON.stringify({ 'slate:lift': 0.4, 'slate:nope': 0.2, 'chart:lift': 3 }),
  'preview-theme': 'slate',
  [WIND_STORAGE_KEY]: JSON.stringify({ style: 'barbs', visible: false, height: 'surface', fixedHeight: 500 })
});

describe('resolveDisplay', () => {
  const remembered = memoryStorage({ [FIELDS_STORAGE_KEY]: JSON.stringify({ sets: { 'thermal-velocity': { wind: false, clouds: true, rain: false } }, more: { isobars: true, convergenceLines: false, terrainWave: false, ascentOnly: true }, last: 'thermal-velocity' }) });
  const overlays = (search: string, storage = remembered) => {
    const { preferences } = createStartup('', storage, true), query = previewQuery(search, true);
    const display = resolveDisplay(query, preferences);
    return [display.windVisible, display.cloudsVisible, display.rainVisible, display.isobarsVisible, display.convergenceLinesVisible, display.ascentOnly, display.terrainWave];
  };

  it('opens a visit without a view link on the Field shown last, with its dock switches and the Layers switches', () => {
    const { initial } = createStartup('', remembered, true);
    expect(initial.intent.customLayer).toBe('thermal-velocity');
    expect(overlays('')).toEqual([false, true, false, true, false, true, false]);
    // A Field never shown starts from its defaults: Climb with wind only; the Layers switches start on but isobars.
    expect(overlays('', memoryStorage({ [FIELDS_STORAGE_KEY]: JSON.stringify({ sets: {}, last: 'thermal-velocity' }) }))).toEqual([true, false, false, false, true, true, true]);
  });

  it('restores XC reach as the last Field when online, and falls back to Lift when offline', () => {
    const xcStored = memoryStorage({ [FIELDS_STORAGE_KEY]: JSON.stringify({ sets: {}, last: 'xc-distance', xcShape: 'triangle', xcWindow: 'hour', xcStart: 'hour' }) });
    const onlineDisplay = createStartup('', xcStored, false).initial.intent;
    expect([onlineDisplay.xcDistance, onlineDisplay.xcShape, onlineDisplay.xcWindow, onlineDisplay.xcStart]).toEqual([true, 'triangle', 'hour', 'hour']);
    const offlineDisplay = createStartup('', xcStored, true).initial.intent;
    expect([offlineDisplay.xcDistance, offlineDisplay.customLayer]).toEqual([false, null]);
  });

  it('opens Convergence as the Terrain and wave switch says', () => {
    const last = (terrainWave?: boolean) => createStartup('', memoryStorage({ [FIELDS_STORAGE_KEY]: JSON.stringify({ sets: {}, ...terrainWave === undefined ? {} : { more: { terrainWave } }, last: 'bl-convergence' }) }), true).initial.intent;
    expect([last().customLayer, last(true).customLayer, last(false).customLayer]).toEqual(['bl-w', 'bl-w', 'bl-convergence']);
    expect(last(false).terrainWave).toBe(false);
  });

  it('shows a link exactly as sent, and an old view link without flags with the old defaults', () => {
    expect(createStartup('?lat=-45&lon=168.75&z=10', remembered, true).initial.intent.customLayer).toBeNull();
    // A link opens a Field only: CAPE from Layers, and anything else (a lift layer, rain) on Lift.
    const linked = (layer: string) => createStartup(`?lat=-45&lon=168.75&z=10&layer=${layer}`, remembered, true).initial.intent.customLayer;
    expect(['cape-jkg', 'usable-lift-agl', 'precip-rate'].map(linked)).toEqual(['cape-jkg', null, null]);
    expect(overlays('?lat=-45&lon=168.75&z=10&layer=thermal-velocity&wind=1&clouds=0&rain=1&isobars=0&convlines=1&ascent=0')).toEqual([true, false, true, false, true, false, false]);
    expect(overlays('?lat=-45&lon=168.75&z=10&layer=thermal-velocity')).toEqual([true, true, true, false, false, false, false]);
    // A Convergence link carries terrain and wave in its layer, whatever the reader's switch.
    expect(overlays('?lat=-45&lon=168.75&z=10&layer=bl-w').at(-1)).toBe(true);
    expect(overlays('?lat=-45&lon=168.75&z=10&layer=bl-convergence', memoryStorage({})).at(-1)).toBe(false);
    // Cloud cover suppresses Clouds while drawn, and preserves Clouds when hidden (`field=0`) or covered by Ridge.
    expect(overlays('?lat=-45&lon=168.75&z=10&layer=cloud-cover-total&clouds=1')[1]).toBe(false);
    expect(overlays('?lat=-45&lon=168.75&z=10&layer=cloud-cover-total&field=0&clouds=1')[1]).toBe(true);
  });

  it('turns airspace on from a link, and otherwise keeps the stored switch', () => {
    const airspace = (search: string, on?: boolean) => resolveDisplay(previewQuery(search, true),
      createStartup('', memoryStorage(on === undefined ? {} : { [FIELDS_STORAGE_KEY]: JSON.stringify({ sets: {}, more: { airspace: on }, last: null }) }), true).preferences).airspaceVisible;
    expect([airspace(''), airspace('', true), airspace('?airspace=1')]).toEqual([false, true, true]);
    // Links never switch it off: old ones lack the flag, and none writes `airspace=0`.
    expect([airspace('?lat=-45&lon=168.75&z=10', true), airspace('?lat=-45&lon=168.75&z=10&airspace=0', true)]).toEqual([true, true]);
  });

  it('keeps the chart on paper unless the browser stored another', () => {
    expect(createStartup('', memoryStorage({}), true).initial.intent.windgramTheme).toBe('paper');
    expect(createStartup('', memoryStorage({ 'preview-windgram-theme': 'window' }), true).initial.intent.windgramTheme).toBe('window');
    expect(createStartup('', memoryStorage({ 'preview-windgram-theme': 'nope' }), true).initial.intent.windgramTheme).toBe('paper');
    expect(createStartup('?theme=slate', memoryStorage({ 'preview-windgram-theme': 'navy' }), true).initial.intent.windgramTheme).toBe('navy');
  });

  it('defaults to miles and feet only in a US locale', () => {
    expect(['en-US', 'es-US', 'en', 'en-GB', 'de', 'bogus!'].map(tag => localeUnits(tag, 'America/Denver'))).toEqual(['imperial', 'imperial', 'metric', 'metric', 'metric', 'metric']);
    // Phones report the device language: an en-US phone in the Alps, Canada, or Brazil opens metric.
    for (const zone of ['Europe/Zurich', 'America/Toronto', 'America/Vancouver', 'America/Sao_Paulo']) expect(localeUnits('en-US', zone), zone).toBe('metric');
    for (const zone of ['America/Indiana/Indianapolis', 'America/Indianapolis', 'America/Adak', 'America/Sitka', 'Pacific/Honolulu', 'US/Mountain']) expect(localeUnits('en-US', zone), zone).toBe('imperial');
  });

  it('prefers the URL, then the stored preference, then the default — except saved units always win over shared URL units', () => {
    const { preferences } = createStartup('', stored, true);
    // Recipient's saved units preference (`imperial`) is preserved even if a shared URL carries `units=metric`.
    expect(resolveDisplay(previewQuery('?units=metric&wstyle=hybrid', true), preferences)).toMatchObject({ units: { system: 'imperial' }, windStyle: 'hybrid' });
    expect(resolveDisplay(previewQuery('', true), preferences)).toMatchObject({ units: { system: 'imperial' }, opacityChoices: { 'slate:lift': 0.4 }, theme: 'slate', windStyle: 'barbs', windVisible: false });
    const { preferences: empty } = createStartup('', memoryStorage({}), true, { language: 'de-CH' });
    expect(createStartup('', memoryStorage({ 'preview-units': 'metric' }), true).preferences.units()).toBeNull();
    expect(createStartup('', memoryStorage({ 'preview-units': 'imperial' }), true).preferences.units()).toEqual({ system: 'imperial' });
    // Without a saved preference, explicit URL units still apply; otherwise locale default.
    expect(resolveDisplay(previewQuery('?units=imperial', true), empty)).toMatchObject({ units: { system: 'imperial' } });
    expect(resolveDisplay(previewQuery('?units=imperial&climb=ms&wind=kmh', true), empty)).toMatchObject({ units: { system: 'imperial', climb: 'm/s', wind: 'km/h' } });
    expect(resolveDisplay(previewQuery('?units=imperial&climb=fps&wind=bogus', true), empty)).toMatchObject({ units: { system: 'imperial' } });
    expect(resolveDisplay(previewQuery('', true), empty)).toMatchObject({ units: { system: 'metric' }, opacityChoices: {}, windStyle: 'trails', windVisible: true, windHeight: 'surface' });
    // Saved mixed preferences win over shared URL overrides.
    const mixedStored = memoryStorage({ 'av.units': 'imperial', 'av.climbUnit': 'm/s', 'av.windUnit': 'km/h' });
    const { preferences: mixedPrefs } = createStartup('', mixedStored, true);
    expect(resolveDisplay(previewQuery('?units=metric&climb=fpm&wind=mph', true), mixedPrefs)).toMatchObject({ units: { system: 'imperial', climb: 'm/s', wind: 'km/h' } });
    expect(resolveDisplay(previewQuery('?units=metric&climb=fpm&wunit=mph', true), mixedPrefs)).toMatchObject({ units: { system: 'imperial', climb: 'm/s', wind: 'km/h' } });
    // `wunit=` round-trips through resolveOverlays without clobbering `wind=0` / `wind=1`.
    for (const units of [{ system: 'metric' as const, wind: 'mph' as const }, { system: 'imperial' as const, wind: 'km/h' as const }]) {
      for (const windVisible of [false, true]) {
        const url = previewUrl('/', {
          model: 'gfs', reference: 'agl', lat: -45, lon: 168.75, zoom: 10,
          cloudsVisible: false, rainVisible: false, isobarsVisible: false,
          convergenceLinesVisible: false, ascentOnly: false, windVisible, units
        });
        expect(resolveDisplay(previewQuery(url.slice(url.indexOf('?')), true), empty)).toMatchObject({
          windVisible, cloudsVisible: false, rainVisible: false, units
        });
      }
    }
  });

  it('holds a linked opacity for the linked theme and field only', () => {
    const { preferences } = createStartup('', stored, true);
    expect(resolveDisplay(previewQuery('?theme=classic&layer=thermal-velocity&opacity=0.6', true), preferences).opacityChoices)
      .toEqual({ 'slate:lift': 0.4, 'classic:thermal-velocity': 0.6 });
    // A link names a theme only when it is not the default: this one's opacity was the default theme's.
    expect(createStartup('?opacity=0.6', stored, true).initial.intent.opacityChoices).toEqual({ 'slate:lift': 0.4, 'stone:lift': 0.6 });
    // A non-satellite link (`?opacity=0.85` without `sat=`) keeps its opacity under `<theme>:<field>` even when the reader stored `more.satellite: true`,
    // whereas a satellite link (`?sat=1&opacity=0.45`) targets `sat:<theme>:<field>`.
    const satStored = memoryStorage({ [FIELDS_STORAGE_KEY]: JSON.stringify({ sets: {}, more: { satellite: true }, last: null }) });
    expect(createStartup('?opacity=0.85', satStored, true).initial.intent.opacityChoices).toEqual({ 'stone:lift': 0.85 });
    expect(createStartup('?sat=1&opacity=0.45', satStored, true).initial.intent.opacityChoices).toEqual({ 'sat:stone:lift': 0.45 });
  });

  it('gives history restore the same display a fresh load of that URL gets', () => {
    for (const search of ['', '?units=metric', '?wstyle=hybrid&isobars=1']) {
      const startup = createStartup(search, stored, true);
      const restored = resolveDisplay(previewQuery(search, true), startup.preferences);
      for (const [key, value] of Object.entries(restored)) {
        expect(startup.initial.intent[key as keyof typeof restored], `${search} ${key}`).toEqual(value);
      }
    }
  });
});

describe('createStartup camera', () => {
  const view = memoryStorage({ 'av.view.v1': JSON.stringify({ lat: '45.86', lon: '6.21', z: '10', auto: 'icon-eu' }) });
  it('opens a bare URL on the stored view, which counts as no link', () => {
    const startup = createStartup('', view, false);
    expect(startup.camera).toEqual({ center: [6.21, 45.86], zoom: 10 });
    expect(startup.query.camera).toBeNull();
    expect(startup.initial.forecast.mapCenter).toEqual({ lat: 45.86, lng: 6.21 });
  });
  it('a link opens on its own camera, and a model, site, route or glide link has none', () => {
    expect(createStartup('?lat=1&lon=2&z=3', view, false).camera).toEqual({ center: [2, 1], zoom: 3 });
    for (const search of ['?model=gfs', '?site=45.8,6.2', '?route=abcd', '?glide=45.8,6.2']) expect(createStartup(search, view, false).camera).toBeNull();
    expect(createStartup('', memoryStorage({}), false).camera).toBeNull();
  });
  it('applies linked span=1d without overwriting recipient saved pointViewMode preference', () => {
    const saved = memoryStorage({ 'preview-point-view': '3d' });
    const linked = createStartup('?site=45.8,6.2&view=windgram&span=1d', saved, false);
    expect(linked.initial.intent.pointViewMode).toBe('1d');
    expect(linked.preferences.pointViewMode()).toBe('3d');
  });
});

describe('first visit', () => {
  const first = firstVisitArea('Europe/Zurich')!, now = Date.parse('2026-12-13T09:00:00Z');
  const open = (search: string, entries: Record<string, string> = {}) => createStartup(search, memoryStorage(entries), false, { first, now });
  it('opens a bare open without a stored view on its area and hour', () => {
    const { camera, initial, Example } = open('');
    expect(Example).toBe(first.Example);
    expect(camera).toEqual({ center: [7.86, 46.69], zoom: 7 });
    expect(initial.intent.requestedTime).toBe('2026-12-13T12:00:00Z');
  });
  it('keeps a stored view, a link and the offline fixture as they were', () => {
    const view = open('', { 'av.view.v1': JSON.stringify({ lat: '-45', lon: '168.75', z: '9' }) });
    expect(view.camera?.zoom).toBe(9);
    expect(view.Example).toBeUndefined();
    expect(createStartup('', null, false, { first: firstVisitArea('UTC') }).Example).toBeUndefined();
    for (const search of ['?lat=39&lon=-105&z=8', '?site=Mystic', '?model=gfs', '?route=abcd']) expect(open(search).Example).toBeUndefined();
    expect(view.initial.intent.requestedTime).toBeNull();
    expect(open('?model=gfs').camera).toBeNull();
    expect(open('?site=Mystic').initial.intent.requestedTime).toBeNull();
    expect(createStartup('', memoryStorage({}), true, { first }).camera).toBeNull();
  });
});

it('starts with wind trails paused under reduced motion', () => {
  expect(createStartup('', memoryStorage({}), true, { reducedMotion: true }).initial.intent.windPaused).toBe(true);
  expect(createStartup('', memoryStorage({}), true, { reducedMotion: false }).initial.intent.windPaused).toBe(false);
});

it('reserves the glance sheet from first paint for a site link without a route', () => {
  expect(createStartup('?site=46.696,7.807', memoryStorage({}), false).initial.point).toEqual({
    open: true, at: { lat: 46.696, lon: 7.807 }, location: '', busy: true, status: '', wind: ''
  });
  expect(createStartup('?site=46.696,7.807&route=_p~iF~ps%7CU_ulLnnqC', memoryStorage({}), false).initial.point.open).toBe(false);
  expect(createStartup('', memoryStorage({}), false).initial.point.open).toBe(false);
});
