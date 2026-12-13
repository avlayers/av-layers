import { describe, expect, it } from 'vitest';
import { googleMapsUrl, meteoblueUrl, windyUrl, type ElsewhereView } from './elsewhere';

const NOW = Date.UTC(2026, 11, 13, 6);
const view = (over: Partial<ElsewhereView> = {}): ElsewhereView => ({
  lat: 46.6, lon: 8, zoom: 9.4, validMs: Date.UTC(2026, 11, 13, 13), nowMs: NOW, model: 'gfs', layer: null,
  wind: null, groundM: 0, liftMslM: null, isobars: false, ...over
});

describe('windyUrl', () => {
  it('carries model, wind overlay at the ground, UTC hour, a zoom step closer and a picker', () => {
    expect(windyUrl(view())).toBe('https://www.windy.com/?gfs,wind,surface,2026-12-13-13,46.600,8.000,10,d:picker');
  });
  it('puts 3000 m over the sea on 700 hPa, and 10,000 ft MSL as lift top too', () => {
    expect(windyUrl(view({ wind: 3000 }))).toContain(',wind,700h,');
    expect(windyUrl(view({ wind: 'lift', liftMslM: 3048 }))).toContain(',wind,700h,');
  });
  it('adds the ground to an AGL height and never picks a level under the ground', () => {
    expect(windyUrl(view({ wind: 1500, groundM: 1500 }))).toContain(',700h,');
    expect(windyUrl(view({ wind: 250, groundM: 1500 }))).toContain(',800h,');
    expect(windyUrl(view({ wind: 250, groundM: 0 }))).toContain(',975h,');
  });
  it('uses surface and 100m near the ground, and leaves the level out when it cannot place it', () => {
    expect(windyUrl(view({ wind: 20 }))).toContain(',surface,');
    expect(windyUrl(view({ wind: 100, groundM: null }))).toContain(',100m,');
    expect(windyUrl(view({ wind: 2000, groundM: null }))).toBe('https://www.windy.com/?gfs,wind,2026-12-13-13,46.600,8.000,10,d:picker');
    expect(windyUrl(view({ wind: 'lift', liftMslM: null }))).toContain('?gfs,wind,2026-');
  });
  it('maps Fields to overlays and models to products, and drops a past hour', () => {
    expect(windyUrl(view({ layer: 'cloud-cover-low', model: 'icon-eu', wind: 3000, isobars: true })))
      .toBe('https://www.windy.com/?iconEu,lclouds,2026-12-13-13,46.600,8.000,10,d:picker,i:pressure');
    expect(windyUrl(view({ model: 'av-wrf', validMs: NOW - 7_200_000 }))).toBe('https://www.windy.com/?wind,surface,46.600,8.000,10,d:picker');
  });
});

describe('meteoblueUrl', () => {
  it('writes signed coordinates and wind at the nearest meteoblue level', () => {
    expect(meteoblueUrl(view({ lat: -45.0312, lon: 168.6627, wind: 3000 })))
      .toBe('https://www.meteoblue.com/en/weather/maps/-45.031N168.663E#map=windAnimation~rainbow~auto~700%20mb~none');
    expect(meteoblueUrl(view({ lat: 37.462, lon: -121.861, wind: 100 }))).toContain('37.462N-121.861E#map=windAnimation~rainbow~auto~10%20m%20above%20gnd~none');
  });
  it('keeps a low height over low ground on the 10 m wind', () => {
    expect(meteoblueUrl(view({ wind: 500 }))).toContain('~10%20m%20above%20gnd~');
    expect(meteoblueUrl(view({ wind: 1000 }))).toContain('~850%20mb~');
  });
  it('opens its default map where the height cannot be placed', () => {
    expect(meteoblueUrl(view({ wind: 'lift', liftMslM: null }))).toBe('https://www.meteoblue.com/en/weather/maps/46.600N8.000E');
  });
  it('opens clouds and rain for a cloud or rain Field', () => {
    expect(meteoblueUrl(view({ layer: 'precip-rate' }))).toContain('#map=cloudsAndPrecipitation~hourly~auto~sfc~pressure2mOverlay');
  });
});

describe('googleMapsUrl', () => {
  it('opens terrain centred on the point a zoom step closer, up to terrain\'s zoom 15', () => {
    expect(googleMapsUrl(view({ lat: -45.031214, lon: 168.662699 })))
      .toBe('https://www.google.com/maps/@?api=1&map_action=map&center=-45.03121%2C168.66270&zoom=10&basemap=terrain');
    expect(googleMapsUrl(view({ zoom: 16 }))).toContain('&zoom=15&');
  });
});
