import { describe, expect, it } from 'vitest';
import { createStartup, resolveDisplay } from '../../app/startup';
import { MAP_MAX_ZOOM } from './query-model';
import { freePin, previewQuery, previewUrl } from './url-state';

const deepLink = '?model=auto&ref=agl&opacity=0.5&lat=35.6323&lon=46.1730&z=4.68&units=imperial';

describe('previewQuery', () => {
  it('parses the supplied deep link and clamps zoom to [0, MAP_MAX_ZOOM]', () => {
    const state = previewQuery(deepLink, false);
    expect(state).toMatchObject({ model: 'auto', reference: 'agl', opacity: 0.5, units: { system: 'imperial' }, camera: { center: [46.173, 35.6323], zoom: 4.68 } });
    expect(previewQuery('?lat=45.8&lon=6.2&z=22', false).camera).toEqual({ center: [6.2, 45.8], zoom: MAP_MAX_ZOOM });
    expect(previewQuery('?lat=45.8&lon=6.2&z=-4', false).camera).toEqual({ center: [6.2, 45.8], zoom: 0 });
  });

  it.each([
    [-44.689272290481554, 168.974748620882, -44.68927, 168.97475],
    [47.115004, 0.799996, 47.115, 0.8],
    [47.114996, 0.799994, 47.115, 0.79999],
    [0, 179.999999, 0, 180],
    [0, 180.000001, 0, -180],
    [0, -180.000001, 0, 180]
  ])('samples the linked pin at %s, %s', (lat, lon, expectedLat, expectedLon) => {
    const site = freePin({ lat, lon });
    expect(site).toEqual({ lat: expectedLat, lon: expectedLon });
    const url = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 0, lon: 0, zoom: 9, site });
    expect(previewQuery(url.slice(url.indexOf('?')), false).site).toEqual(site);
  });

  it('drops invalid and unknown values', () => {
    const state = previewQuery('?model=nope&lat=200&lon=x&z=4&opacity=9&wstyle=nope&wheight=1&dock=classic', false);
    expect(state.model).toBeNull();
    expect(state.camera).toBeNull();
    expect(state.opacity).toBe(1);
    expect(state.windStyle).toBeNull();
    expect(state.windHeight).not.toBeNull();
  });

  it('round-trips Ridge', () => {
    const url = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 0, lon: 0, zoom: 9, ridge: true });
    expect(previewQuery(url.slice(url.indexOf('?')), false).ridge).toBe(true);
    expect(previewQuery('?ridge=0', false).ridge).toBe(false);
  });

  it('writes sat=1 or sat=<season> only while Satellite is on so normal links leave the reader\'s setting alone', () => {
    const on = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 0, lon: 0, zoom: 9, satelliteVisible: true });
    expect(on).toContain('sat=1');
    expect(previewQuery(on.slice(on.indexOf('?')), false)).toMatchObject({ satelliteVisible: true, satelliteSeason: 'base' });
    const winter = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 40.5, lon: 45, zoom: 11, satelliteVisible: true, satelliteSeason: 'q1' });
    expect(winter).toContain('sat=q1');
    expect(previewQuery(winter.slice(winter.indexOf('?')), false)).toMatchObject({ satelliteVisible: true, satelliteSeason: 'q1' });
    const auto = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 40.5, lon: 45, zoom: 11, satelliteVisible: true, satelliteSeason: 'auto' });
    expect(auto).toContain('sat=auto');
    expect(previewQuery(auto.slice(auto.indexOf('?')), false)).toMatchObject({ satelliteVisible: true, satelliteSeason: 'auto' });
    const off = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 0, lon: 0, zoom: 9, satelliteVisible: false, satelliteSeason: 'q1' });
    expect(off).not.toContain('sat=');
    expect(previewQuery(off.slice(off.indexOf('?')), false).satelliteVisible).toBeNull();
  });

  it('uses stored preferences only when the URL omits them', () => {
    expect(previewQuery('', false).units).toBeNull();
    expect(previewQuery('?units=metric', false).units).toEqual({ system: 'metric' });
    expect(previewQuery('?units=imperial&climb=ms&wind=kmh', false).units).toEqual({ system: 'imperial', climb: 'm/s', wind: 'km/h' });
    expect(previewQuery('?units=metric&climb=fps&wind=kt', false).units).toEqual({ system: 'metric' });
    expect(previewQuery('?theme=classic', false).theme).toBe('classic');
  });

  it('maps retired theme ids to kept themes and ignores retired style params', () => {
    expect(previewQuery('?theme=alabaster', false).theme).toBe('stone');
    expect(previewQuery('?theme=convergence', false).theme).toBe('stone');
    expect(previewQuery('?theme=blueprint', false).theme).toBe('chart');
    expect(previewQuery('?theme=cockpit', false).theme).toBe('chart');
    expect(previewQuery('?theme=toString', false).theme).toBeNull();
    expect(previewQuery('?cstyle=cu-overcast&rstyle=wet-lens', false)).toEqual(previewQuery('', false));
  });

  it('opens convergence links as the Convergence Field or as lines over the linked field', () => {
    // A Convergence Field link, old or new, opens with its lines unless a flag says otherwise.
    expect(previewQuery('?layer=bl-convergence', false)).toMatchObject({ layer: 'bl-convergence', convergenceLinesVisible: true });
    expect(previewQuery('?layer=bl-convergence&conv=0', false).convergenceLinesVisible).toBe(false);
    expect(previewQuery('?layer=bl-convergence&convlines=0', false).convergenceLinesVisible).toBe(false);
    // A `conv` overlay link keeps its field and shows lines over it; an explicit layer is never replaced.
    expect(previewQuery('?conv=1', false)).toMatchObject({ layer: null, convergenceLinesVisible: true });
    expect(previewQuery('?layer=thermal-velocity&conv=1', false)).toMatchObject({ layer: 'thermal-velocity', convergenceLinesVisible: true });
    expect(previewQuery('?conv=0', false)).toMatchObject({ layer: null, convergenceLinesVisible: false });
    expect(previewQuery('?conv=0&convlines=1', false).convergenceLinesVisible).toBe(true);
  });

  it('round-trips convergence lines and never writes conv', () => {
    const base = { model: 'gfs', reference: 'agl' as const, lat: 1, lon: 2, zoom: 4 };
    for (const layer of [null, 'thermal-velocity', 'bl-convergence'] as const) {
      for (const convergenceLinesVisible of [false, true]) {
        const url = previewUrl('/', { ...base, layer, convergenceLinesVisible });
        expect(url).not.toMatch(/[?&]conv=/);
        expect(previewQuery(url.slice(1), false), `${layer} ${convergenceLinesVisible}`).toMatchObject({ layer, convergenceLinesVisible });
      }
    }
  });

  it('reads Field visibility from field, and from lift in older links', () => {
    expect(previewQuery('?field=0', false).liftVisible).toBe(false);
    expect(previewQuery('?lift=0', false).liftVisible).toBe(false);
    expect(previewQuery('?field=1&lift=0', false).liftVisible).toBe(true);
    const url = previewUrl('/', { model: 'gfs', reference: 'agl', liftVisible: false, lat: 1, lon: 2, zoom: 4 });
    expect(url).toContain('field=0');
    expect(url).not.toContain('lift=');
  });

  it('ignores the retired dock param from old links', () => {
    expect(previewQuery('?dock=capsule', false)).toEqual(previewQuery('', false));
    expect(previewQuery(`${deepLink}&dock=classic`, false)).toEqual(previewQuery(deepLink, false));
  });
});

describe('site link', () => {
  it('round-trips the open flying site and drops a malformed one', () => {
    const url = previewUrl('/', { model: 'auto', reference: 'agl', lat: 45.8, lon: 6.2, zoom: 11, site: { lat: 45.8142, lon: 6.247 } });
    expect(url).toMatch(/&site=45\.81420,6\.24700$/);
    expect(previewQuery(url.slice(url.indexOf('?')), false).site).toEqual({ lat: 45.8142, lon: 6.247 });
    for (const value of ['', '45.8', '45.8,6.2,1', 'a,b', '91,6']) expect(previewQuery(`?site=${value}`, false).site).toBeNull();
    expect(previewUrl('/', { model: 'auto', reference: 'agl', lat: 45.8, lon: 6.2, zoom: 11, site: null })).not.toContain('site');
  });
});

describe('previewUrl', () => {
  it('round-trips the deep link meaning under the serializer', () => {
    const parsed = previewQuery(deepLink, false);
    const url = previewUrl('/', {
      model: parsed.model!, reference: parsed.reference, layer: parsed.layer, opacity: parsed.opacity!,
      lat: parsed.camera!.center[1], lon: parsed.camera!.center[0], zoom: parsed.camera!.zoom, units: parsed.units!
    });
    const again = previewQuery(url.slice(url.indexOf('?')), false);
    expect(again.model).toBe(parsed.model);
    expect(again.reference).toBe(parsed.reference);
    expect(again.opacity).toBe(parsed.opacity);
    expect(again.camera).toEqual(parsed.camera);
    expect(again.units).toEqual(parsed.units);
  });

  it('round-trips mixed climb and wind unit params while preserving legacy links', () => {
    const url = previewUrl('/', {
      model: 'gfs', reference: 'agl', lat: 34.3, lon: -118.4, zoom: 11,
      units: { system: 'imperial', climb: 'm/s', wind: 'km/h' }
    });
    expect(url).toContain('units=imperial');
    expect(url).toContain('climb=ms');
    expect(url).toContain('wunit=kmh');
    expect(url).not.toContain('wind=kmh');
    expect(previewQuery(url.slice(url.indexOf('?')), false).units).toEqual({ system: 'imperial', climb: 'm/s', wind: 'km/h' });
    const fpmUrl = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 34.3, lon: -118.4, zoom: 11, units: { system: 'metric', climb: 'ft/min' } });
    expect(fpmUrl).toContain('climb=fpm');
    expect(fpmUrl).not.toContain('wunit=');
    expect(fpmUrl).not.toContain('wind=');
    expect(previewQuery(fpmUrl.slice(fpmUrl.indexOf('?')), false).units).toEqual({ system: 'metric', climb: 'ft/min' });
  });

  it('round-trips independent wind speed units alongside wind overlay visibility without collision', () => {
    const emptyStorage = { getItem: () => null, setItem: () => {} };
    const { preferences } = createStartup('', emptyStorage, false, { language: 'de-CH', zone: 'Europe/Zurich' });
    const cases = [
      { units: { system: 'metric' as const, wind: 'mph' as const }, expectedWunit: 'mph' },
      { units: { system: 'imperial' as const, wind: 'km/h' as const }, expectedWunit: 'kmh' },
    ];
    for (const { units, expectedWunit } of cases) {
      for (const windVisible of [false, true]) {
        const url = previewUrl('/', {
          model: 'gfs', reference: 'agl', lat: 45.8, lon: 6.2, zoom: 10,
          cloudsVisible: false, rainVisible: false, isobarsVisible: false,
          convergenceLinesVisible: false, ascentOnly: false, windVisible, units
        });
        const search = url.slice(url.indexOf('?'));
        const params = new URLSearchParams(search);
        expect(params.get('wind')).toBe(windVisible ? '1' : '0');
        expect(params.get('wunit')).toBe(expectedWunit);
        const query = previewQuery(search, false);
        expect(query.windVisible).toBe(windVisible);
        expect(query.units).toEqual(units);
        const display = resolveDisplay(query, preferences);
        expect(display).toMatchObject({ windVisible, cloudsVisible: false, rainVisible: false, units });
      }
    }
    // `wind=0`/`wind=1` never populates wind speed units, and `wunit=` takes precedence over legacy `wind=`.
    expect(previewQuery('?units=metric&wind=0', false)).toMatchObject({ windVisible: false, units: { system: 'metric' } });
    expect(previewQuery('?units=metric&wind=1', false)).toMatchObject({ windVisible: true, units: { system: 'metric' } });
    expect(previewQuery('?units=metric&wunit=mph&wind=kmh', false).units).toEqual({ system: 'metric', wind: 'mph' });
  });

  it('writes airspace only while it is on', () => {
    const base = { model: 'gfs', reference: 'agl', layer: null, opacity: 1, lat: 1, lon: 2, zoom: 4, units: 'metric' } as const;
    expect(previewUrl('/', { ...base, airspaceVisible: true })).toContain('airspace=1');
    expect(previewUrl('/', { ...base, airspaceVisible: false })).not.toContain('airspace');
    expect([previewQuery('?airspace=1', false).airspaceVisible, previewQuery('?airspace=0', false).airspaceVisible]).toEqual([true, null]);
  });

  it('round-trips a custom layer drawn from its scalar field', () => {
    const url = previewUrl('/', { model: 'gfs', reference: 'agl', layer: 'thermal-velocity', opacity: 1, lat: 1, lon: 2, zoom: 4, units: 'metric' });
    expect(url).toContain('layer=thermal-velocity');
    expect(previewQuery(url.slice(url.indexOf('?')), false).layer).toBe('thermal-velocity');
  });

  it('omits default options but ground wind, and keeps two-decimal precision', () => {
    expect(previewUrl('/', { model: 'gfs', reference: 'agl', lat: 1, lon: 2, zoom: 4 })).toBe('/?model=gfs&ref=agl&lat=1.0000&lon=2.0000&z=4');
    const url = previewUrl('/', { model: 'gfs', reference: 'agl', opacity: 0.5, lat: 1.23456, lon: 2.34567, zoom: 4.678, windStyle: 'trails', windHeight: 'surface' });
    expect(url).toBe('/?model=gfs&ref=agl&opacity=0.5&lat=1.2346&lon=2.3457&z=4.68&wheight=surface');
    // Units the caller passes are the sender's pick, metric included.
    expect(previewUrl('/', { model: 'gfs', reference: 'agl', lat: 1, lon: 2, zoom: 4, units: 'metric' })).toContain('&units=metric');
  });

  it('writes ground wind, so a reader with a saved height opens the linked ground view', () => {
    const url = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 1, lon: 2, zoom: 4, windHeight: 'surface' });
    expect(previewQuery(url.slice(url.indexOf('?')), false).windHeight).toBe('surface');
  });

  it('round-trips high MSL wind stops up to 5500 m without clamping to the 4000 m AGL ceiling', () => {
    for (const windHeight of [100, 750, 3500, 4500, 5500]) {
      const url = previewUrl('/', { model: 'gfs', reference: 'msl', lat: 1, lon: 2, zoom: 4, windHeight });
      const parsed = previewQuery(url.slice(url.indexOf('?')), false);
      expect(parsed).toMatchObject({ reference: 'msl', windHeight });
    }
    expect(previewQuery('?ref=agl&wheight=5500', false).windHeight).toBe(4000);
    expect(previewQuery('?ref=msl&wheight=20', false).windHeight).toBe(100);
  });
});

describe('route links', () => {
  const route = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

  it('keeps an encoded route and writes it last', () => {
    expect(previewQuery(`?route=${encodeURIComponent(route)}`, false).route).toBe(route);
    const url = previewUrl('/', { model: 'auto', reference: 'agl', opacity: 1, lat: 1, lon: 2, zoom: 3, route });
    expect(url.endsWith(`&${new URLSearchParams({ route })}`)).toBe(true);
    expect(previewQuery(url.slice(url.indexOf('?')), false).route).toBe(route);
  });

  it('drops a route with characters a polyline never has, or one too long', () => {
    expect(previewQuery('?route=ab%20cd', false).route).toBeNull();
    expect(previewQuery(`?route=${'_'.repeat(401)}`, false).route).toBeNull();
    expect(previewQuery('', false).route).toBeNull();
  });
});

it('round-trips briefing departure and cruise independently of the scrubbed map hour', () => {
  const route = '??????', routeAt = '2026-12-08T13:00:00.000Z', routeSpeed = 27.5;
  const url = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 1, lon: 2, zoom: 3, route, routeAt, routeSpeed, run: '20261208T120000Z-00000000-0000-0000-0000-000000000001', validTime: '2026-12-08T15:00:00.000Z' });
  expect(url).not.toContain('routeMode=');
  expect(previewQuery(url.slice(1), false)).toMatchObject({ route, routeAt, routeSpeed, routeSpeedMode: 'air', model: 'gfs', run: '20261208T120000Z-00000000-0000-0000-0000-000000000001', validTime: '2026-12-08T15:00:00.000Z' });
  expect(previewQuery('?route=??????', false)).toMatchObject({ routeAt: null, routeSpeed: null, routeSpeedMode: null });
  // A start off the hour (a 3-hourly tail or a custom minute) reloads to the same instant.
  for (const at of ['2026-12-08T13:30:00.000Z', '2026-12-08T13:45:00.000Z', '2026-07-13T10:30:00.000Z']) {
    expect(previewQuery(previewUrl('/', { model: 'gfs', reference: 'agl', lat: 46, lon: 7, zoom: 8, route, routeAt: at }).slice(1), false).routeAt).toBe(at);
  }
  expect(previewQuery('?routeAt=garbage&routeSpeed=90&routeMode=ground', false)).toMatchObject({ routeAt: null, routeSpeed: null, routeSpeedMode: null });
});

it('round-trips routeMode=ground with routeSpeed and defaults absent or unknown routeMode to air', () => {
  const route = '??????', routeSpeed = 25;
  const groundUrl = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 1, lon: 2, zoom: 3, route, routeSpeed, routeSpeedMode: 'ground' });
  expect(new URLSearchParams(groundUrl.slice(groundUrl.indexOf('?'))).get('routeMode')).toBe('ground');
  expect(previewQuery(groundUrl.slice(1), false)).toMatchObject({ route, routeSpeed, routeSpeedMode: 'ground' });

  const airUrl = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 1, lon: 2, zoom: 3, route, routeSpeed, routeSpeedMode: 'air' });
  expect(new URLSearchParams(airUrl.slice(airUrl.indexOf('?'))).has('routeMode')).toBe(false);
  expect(previewQuery(airUrl.slice(1), false)).toMatchObject({ route, routeSpeed, routeSpeedMode: 'air' });

  expect(previewQuery('?route=??????&routeSpeed=30', false)).toMatchObject({ routeSpeed: 30, routeSpeedMode: 'air' });
  expect(previewQuery('?route=??????&routeSpeed=30&routeMode=bogus', false)).toMatchObject({ routeSpeed: 30, routeSpeedMode: 'air' });
  expect(previewQuery('?route=??????&routeMode=ground', false)).toMatchObject({ routeSpeed: null, routeSpeedMode: null });
  const noSpeedUrl = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 1, lon: 2, zoom: 3, route, routeSpeedMode: 'ground' });
  expect(new URLSearchParams(noSpeedUrl.slice(noSpeedUrl.indexOf('?'))).has('routeMode')).toBe(false);
});

describe('share link contract extensions (#1040)', () => {
  it('round-trips point chart view, full-screen, span, and day-wind ribbon with parent gating', () => {
    const chartUrl = previewUrl('/', {
      model: 'auto', reference: 'agl', lat: 45.8, lon: 6.2, zoom: 11,
      site: { lat: 45.814, lon: 6.247 }, view: 'sounding', full: true, span: '1d'
    });
    expect(previewQuery(chartUrl.slice(1), false)).toMatchObject({
      site: { lat: 45.814, lon: 6.247 }, view: 'sounding', full: true, span: '1d', ribbon: false
    });

    const ribbonUrl = previewUrl('/', {
      model: 'auto', reference: 'agl', lat: 45.8, lon: 6.2, zoom: 11,
      site: { lat: 45.814, lon: 6.247 }, ribbon: true
    });
    expect(previewQuery(ribbonUrl.slice(1), false)).toMatchObject({
      site: { lat: 45.814, lon: 6.247 }, view: null, full: false, span: null, ribbon: true
    });

    // Dependent params are ignored without their parent; invalid t= is nulled.
    expect(previewQuery('?view=windgram&full=1&span=1d&ribbon=1&t=not-a-date', false)).toMatchObject({
      site: null, view: null, full: false, span: null, ribbon: false, validTime: null
    });
    expect(previewQuery('?site=45.8,6.2&view=meteogram&ribbon=1', false)).toMatchObject({
      view: 'meteogram', ribbon: false
    });
  });

  it('round-trips Glide with non-default polar/wind settings, omits defaults, and enforces route > site > glide precedence', () => {
    const defaultGlide = previewUrl('/', {
      model: 'auto', reference: 'agl', lat: 45.8, lon: 6.2, zoom: 11,
      glide: { from: { lat: 45.814, lon: 6.247 }, mode: 'Forecast', settings: { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0, minArrival: 0 } }
    });
    expect(defaultGlide).not.toContain('glideMode=');
    expect(defaultGlide).not.toContain('glidePolar=');
    expect(previewQuery(defaultGlide.slice(1), false).glide).toEqual({ from: { lat: 45.814, lon: 6.247 } });

    const customGlide = previewUrl('/', {
      model: 'auto', reference: 'agl', lat: 45.8, lon: 6.2, zoom: 11,
      glide: {
        from: { lat: 45.814, lon: 6.247 },
        to: { lat: 45.782, lon: 6.22 },
        mode: 'Still air',
        settings: { ratio: 6.5, speedKmh: 32, extraM: 250, extraSinkMs: 1.5, minArrival: 150 }
      }
    });
    expect(previewQuery(customGlide.slice(1), false).glide).toEqual({
      from: { lat: 45.814, lon: 6.247 },
      to: { lat: 45.782, lon: 6.22 },
      mode: 'Still air',
      settings: { ratio: 6.5, speedKmh: 32, extraM: 250, extraSinkMs: 1.5, minArrival: 150 }
    });

    // Glide yields to route and site; route and site may coexist when inspecting a route turnpoint; glideTo without glide is ignored.
    expect(previewQuery('?route=??????&site=45.8,6.2&glide=45.8,6.2', false)).toMatchObject({ route: '??????', site: { lat: 45.8, lon: 6.2 }, glide: null });
    expect(previewQuery('?site=45.8,6.2&glide=45.8,6.2', false)).toMatchObject({ site: { lat: 45.8, lon: 6.2 }, glide: null });
    expect(previewQuery('?glideTo=45.78,6.22', false).glide).toBeNull();
  });

  it('preserves full v2 glidePolar ranges and two-decimal precision, clamps out-of-range, and falls back on malformed tuples', () => {
    // Exact issue #1620 repro: 2500 m start, 36.64 km/h airspeed, 0.25 m/s extra sink.
    const repro = previewQuery('?glide=47,11&glidePolar=8,36.64,2500,0.25,100', false).glide;
    expect(repro).toEqual({
      from: { lat: 47, lon: 11 },
      settings: { ratio: 8, speedKmh: 36.64, extraM: 2500, extraSinkMs: 0.25, minArrival: 100 }
    });
    const reshared = previewUrl('/', { model: 'auto', reference: 'agl', lat: 47, lon: 11, zoom: 10, glide: repro });
    expect(previewQuery(reshared.slice(1), false).glide).toEqual(repro);

    // Full v2 range endpoints round-trip intact.
    for (const settings of [
      { ratio: 4, speedKmh: 20, extraM: 0, extraSinkMs: 0, minArrival: 0 },
      { ratio: 20, speedKmh: 80, extraM: 3000, extraSinkMs: 5, minArrival: 1000 }
    ]) {
      const url = previewUrl('/', { model: 'auto', reference: 'agl', lat: 47, lon: 11, zoom: 10, glide: { from: { lat: 47, lon: 11 }, settings } });
      expect(previewQuery(url.slice(1), false).glide?.settings).toEqual(settings);
    }

    // Out-of-range finite inputs clamp to the v2 bounds.
    expect(previewQuery('?glide=47,11&glidePolar=99,500,99999,9,9999', false).glide?.settings).toEqual({
      ratio: 20, speedKmh: 80, extraM: 3000, extraSinkMs: 5, minArrival: 1000
    });
    expect(previewQuery('?glide=47,11&glidePolar=-2,10,-50,-1,-20', false).glide?.settings).toEqual({
      ratio: 4, speedKmh: 20, extraM: 0, extraSinkMs: 0, minArrival: 0
    });

    // Invalid arity and non-finite/blank fields fall back to default (omitted settings).
    for (const bad of [
      '8,36,10,0',
      '8,36,10,0,0,1',
      '8,NaN,2500,0.25,100',
      '8,Infinity,2500,0.25,100',
      '8,-Infinity,2500,0.25,100',
      '8,,2500,0.25,100',
      '8,abc,2500,0.25,100'
    ]) {
      expect(previewQuery(`?glide=47,11&glidePolar=${encodeURIComponent(bad)}`, false).glide, bad).toEqual({
        from: { lat: 47, lon: 11 }
      });
    }
  });

  it('writes routeFit=1 when requested for route share links and QR codes', () => {
    const url = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 1, lon: 2, zoom: 3, route: '??????', routeFit: true });
    expect(previewQuery(url.slice(1), false).fitRoute).toBe(true);
  });

  it('roundtrips XC distance Field, task shape, window, and wing polar in shared links', () => {
    const url = previewUrl('/', {
      model: 'icon-eu', reference: 'agl', lat: 46.41, lon: 8.13, zoom: 9,
      xcDistance: true, xcShape: 'triangle', xcWindow: 'day', xcPolar: 'hang-glider', xcHatches: false
    });
    const parsed = previewQuery(url.slice(1), false);
    expect(parsed.xcDistance).toBe(true);
    expect(parsed.xcShape).toBe('triangle');
    expect(parsed.xcWindow).toBe('day');
    expect(parsed.xcPolar).toBe('hang-glider');
    expect(parsed.xcHatches).toBe(false);

    const base = { model: 'icon-eu', reference: 'agl', lat: 46.41, lon: 8.13, zoom: 9, xcDistance: true } as const;
    const defaults = { xcShape: 'open', xcWindow: 'day', xcPolar: 'pg-sport' } as const;
    const defaultXcUrl = previewUrl('/', base);
    expect(defaultXcUrl).toEqual(previewUrl('/', { ...base, ...defaults, xcHatches: true }));
    expect(previewQuery(defaultXcUrl.slice(1), false)).toMatchObject(defaults);
      expect(previewQuery('?xc=1&xcWin=hour', false).xcWindow).toBe('hour');
      expect(previewUrl('/', { ...base, ...defaults, xcHatches: false, ridge: true })).not.toContain('xc');

      const saved = { xcShape: 'triangle', xcWindow: 'hour', xcPolar: 'hang-glider', xcHatches: false, xcStart: 'hour' };
      const storage = { getItem: (key: string) => key === 'av.fields.v1' ? JSON.stringify(saved) : null, setItem: () => {} };
      const startup = (search: string) => createStartup(search, storage, false).initial.intent;
      expect(startup('')).toMatchObject(saved);
      expect(startup(defaultXcUrl.slice(1))).toMatchObject({ ...defaults, xcHatches: true });
      expect(startup('?xc=1')).toMatchObject({ ...defaults, xcHatches: true });
      expect(startup('?xc=1&xcWin=hour')).toMatchObject({ ...defaults, xcWindow: 'hour', xcHatches: true });
    expect(startup('?xc=1&xcShape=flat&xcWin=week&xcWing=jet')).toMatchObject({ ...defaults, xcHatches: true });
    expect(startup('?xc=1&xcShape=triangle&xcHaz=0')).toMatchObject({ ...defaults, xcShape: 'triangle', xcHatches: false });

    // Per-leg ground schedule (`routeLegs=`) and launch climb dwell (`routeDwell=`) round-trip cleanly
    const windyRouteUrl = previewUrl('/', {
      model: 'icon-eu', reference: 'agl', lat: 46.41, lon: 8.13, zoom: 9,
      route: '??????', routeAt: '2026-07-15T10:00:00.000Z', routeSpeed: 26, routeSpeedMode: 'ground',
      routeLegSpeeds: [45.25, 17.8],
      routeLaunchDwellS: 1800
    });
    expect(windyRouteUrl).toContain('routeMode=ground');
    expect(windyRouteUrl).toContain('routeLegs=45.25%2C17.8');
    expect(windyRouteUrl).toContain('routeDwell=1800');
    expect(previewQuery(windyRouteUrl.slice(1), false)).toMatchObject({
      routeSpeed: 26,
      routeSpeedMode: 'ground',
      routeLegSpeeds: [45.25, 17.8],
      routeLaunchDwellS: 1800
    });
    // Out-of-range or non-ground `routeLegs` / `routeDwell` are rejected
    expect(previewQuery('?route=??????&routeSpeed=26&routeMode=air&routeLegs=45,18&routeDwell=900', false)).toMatchObject({
      routeLegSpeeds: null,
      routeLaunchDwellS: null
    });
    expect(previewQuery('?route=??????&routeSpeed=26&routeMode=ground&routeLegs=0,999&routeDwell=99999', false)).toMatchObject({
      routeLegSpeeds: null,
      routeLaunchDwellS: null
    });
  });
});
