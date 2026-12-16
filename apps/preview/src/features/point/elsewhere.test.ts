import { describe, expect, it, vi } from 'vitest';
import { googleMapsLink, meteoblueLink, windyLink, type ElsewhereView } from './elsewhere';

const NOW = Date.UTC(2026, 11, 13, 6);
const view = (over: Partial<ElsewhereView> = {}): ElsewhereView => ({
  lat: 46.6, lon: 8, zoom: 9.4, validMs: Date.UTC(2026, 11, 13, 13), nowMs: NOW, model: 'gfs', layer: null,
  wind: null, groundM: 0, liftMslM: null, isobars: false, ...over
});

describe('windyLink', () => {
  it('carries model, wind overlay at the ground, UTC hour, a zoom step closer and a picker', () => {
    expect(windyLink(view())).toEqual({
      url: 'https://www.windy.com/?gfs,wind,surface,2026-12-13-13,46.600,8.000,10,d:picker',
      target: '10 m · 13Z'
    });
  });
  it('puts 3000 m over the sea on 700 hPa, and 10,000 ft MSL as lift top too', () => {
    const sea = windyLink(view({ wind: 3000 }));
    expect(sea.url).toContain(',wind,700h,');
    expect(sea.target).toBe('700 hPa · 13Z');
    const lift = windyLink(view({ wind: 'lift', liftMslM: 3048 }));
    expect(lift.url).toContain(',wind,700h,');
    expect(lift.target).toBe('700 hPa · 13Z');
  });
  it('adds the ground to an AGL height and never picks a level under the ground', () => {
    expect(windyLink(view({ wind: 1500, groundM: 1500 })).url).toContain(',700h,');
    expect(windyLink(view({ wind: 250, groundM: 1500 })).url).toContain(',800h,');
    expect(windyLink(view({ wind: 250, groundM: 0 })).url).toContain(',975h,');
  });
  it('treats numeric MSL wind directly as altitude MSL without adding groundM or emitting Windy 100m AGL', () => {
    // 1500 m MSL over 1000 m ground stays 1500 m MSL (850 hPa), not 2500 m MSL (700 hPa).
    expect(windyLink(view({ wind: 1500, reference: 'msl', groundM: 1000 })).url).toContain(',850h,');
    // 100 m MSL over sea level maps to pressure level (975h), never Windy's terrain-following `100m`; underground falls back to surface.
    expect(windyLink(view({ wind: 100, reference: 'msl', groundM: 0 })).url).toContain(',975h,');
    expect(windyLink(view({ wind: 100, reference: 'msl', groundM: 1949 })).url).toContain(',surface,');
    // MSL wind places its pressure level even when `groundM` is unknown.
    expect(windyLink(view({ wind: 3000, reference: 'msl', groundM: null })).url).toContain(',700h,');
    expect(meteoblueLink(view({ wind: 3000, reference: 'msl', groundM: null })).target).toBe('700 hPa');
  });
  it('echoes the 800 hPa to 700 hPa jump across 1,948 m -> 1,949 m ground at +250 m AGL while 100 m stays 100 m', () => {
    const at12Z = Date.UTC(2026, 11, 13, 12);
    const low = windyLink(view({ wind: 250, groundM: 1948, validMs: at12Z }));
    const high = windyLink(view({ wind: 250, groundM: 1949, validMs: at12Z }));
    expect(low.url).toContain(',800h,');
    expect(low.target).toBe('800 hPa · 12Z');
    expect(high.url).toContain(',700h,');
    expect(high.target).toBe('700 hPa · 12Z');

    const ctrlLow = windyLink(view({ wind: 100, groundM: 1948, validMs: at12Z }));
    const ctrlHigh = windyLink(view({ wind: 100, groundM: 1949, validMs: at12Z }));
    expect(ctrlLow.url).toContain(',100m,');
    expect(ctrlLow.target).toBe('100 m · 12Z');
    expect(ctrlHigh.url).toContain(',100m,');
    expect(ctrlHigh.target).toBe('100 m · 12Z');
  });
  it('drops the UTC hour token once nowMs - validMs reaches 60 min', () => {
    const at12Z = Date.UTC(2026, 11, 13, 12, 0, 0, 0);
    const before = windyLink(view({ wind: 250, groundM: 1500, validMs: at12Z, nowMs: Date.UTC(2026, 11, 13, 12, 59, 59, 999) }));
    const atLimit = windyLink(view({ wind: 250, groundM: 1500, validMs: at12Z, nowMs: Date.UTC(2026, 11, 13, 13, 0, 0, 0) }));
    expect(before.url).toContain(',2026-12-13-12,');
    expect(before.target).toBe('800 hPa · 12Z');
    expect(atLimit.url).not.toContain('2026-12-13-12');
    expect(atLimit.target).toBe('800 hPa');
  });
  it('uses surface and 100m near the ground, and leaves the level out when it cannot place it', () => {
    expect(windyLink(view({ wind: 20 }))).toMatchObject({ target: '10 m · 13Z' });
    expect(windyLink(view({ wind: 20 })).url).toContain(',surface,');
    expect(windyLink(view({ wind: 100, groundM: null }))).toMatchObject({ target: '100 m · 13Z' });
    expect(windyLink(view({ wind: 100, groundM: null })).url).toContain(',100m,');
    expect(windyLink(view({ wind: 2000, groundM: null }))).toEqual({
      url: 'https://www.windy.com/?gfs,wind,2026-12-13-13,46.600,8.000,10,d:picker',
      target: '13Z'
    });
    expect(windyLink(view({ wind: 'lift', liftMslM: null }))).toMatchObject({ target: '13Z' });
    expect(windyLink(view({ wind: 'lift', liftMslM: null })).url).toContain('?gfs,wind,2026-');
  });
  it('maps Fields to overlays and models to products, and drops a past hour', () => {
    expect(windyLink(view({ layer: 'cloud-cover-low', model: 'icon-eu', wind: 3000, isobars: true }))).toEqual({
      url: 'https://www.windy.com/?iconEu,lclouds,2026-12-13-13,46.600,8.000,10,d:picker,i:pressure',
      target: '13Z'
    });
    expect(windyLink(view({ model: 'av-wrf', validMs: NOW - 7_200_000 }))).toEqual({
      url: 'https://www.windy.com/?wind,surface,46.600,8.000,10,d:picker',
      target: '10 m'
    });
    expect(windyLink(view({ layer: 'cloud-cover-low', validMs: NOW - 7_200_000 })).target).toBeUndefined();
  });
});

describe('meteoblueLink', () => {
  it('writes signed coordinates and wind at the nearest meteoblue level', () => {
    expect(meteoblueLink(view({ lat: -45.0312, lon: 168.6627, wind: 3000 }))).toEqual({
      url: 'https://www.meteoblue.com/en/weather/maps/-45.031N168.663E#map=windAnimation~rainbow~auto~700%20mb~none',
      target: '700 hPa'
    });
    const low = meteoblueLink(view({ lat: 37.462, lon: -121.861, wind: 100 }));
    expect(low.url).toContain('37.462N-121.861E#map=windAnimation~rainbow~auto~10%20m%20above%20gnd~none');
    expect(low.target).toBe('10 m');
  });
  it('keeps a low height over low ground on the 10 m wind', () => {
    expect(meteoblueLink(view({ wind: 500 })).url).toContain('~10%20m%20above%20gnd~');
    expect(meteoblueLink(view({ wind: 500 })).target).toBe('10 m');
    expect(meteoblueLink(view({ wind: 1000 })).url).toContain('~850%20mb~');
    expect(meteoblueLink(view({ wind: 1000 })).target).toBe('850 hPa');
    expect(meteoblueLink(view({ wind: 250, groundM: 1950 })).target).toBe('10 m');
  });
  it('opens its default map where the height cannot be placed', () => {
    expect(meteoblueLink(view({ wind: 'lift', liftMslM: null }))).toEqual({
      url: 'https://www.meteoblue.com/en/weather/maps/46.600N8.000E',
      target: undefined
    });
  });
  it('opens clouds and rain for a cloud or rain Field', () => {
    const cloud = meteoblueLink(view({ layer: 'precip-rate' }));
    expect(cloud.url).toContain('#map=cloudsAndPrecipitation~hourly~auto~sfc~pressure2mOverlay');
    expect(cloud.target).toBeUndefined();
  });
});

describe('googleMapsLink', () => {
  it('pins the point with no forecast target metadata', () => {
    expect(googleMapsLink(view({ lat: -45.031214, lon: 168.662699 }))).toEqual({
      url: 'https://www.google.com/maps/search/?api=1&query=-45.03121%2C168.66270'
    });
  });
});

it('builds all external links with zero network calls', () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  try {
    const v = view({ wind: 250, groundM: 1949, validMs: Date.UTC(2026, 11, 13, 12) });
    windyLink(v);
    meteoblueLink(v);
    googleMapsLink(v);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
  }
});
