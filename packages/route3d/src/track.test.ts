import { describe, expect, it } from 'vitest';
import { MARGINAL_CLIMB_MPS } from '@av/contracts/units';
import { WEATHER_DISPLAY } from '@av/contracts/weather';
import { liftColorHexFor } from './badges.ts';
import { dataKey, DEFAULT_ROUTE3D_THEME, type Route3DData, type Route3DSample } from './contract.ts';
import { hasLightning, interpolateSample, isWet, sampleWindAtAltitude } from './track.ts';

const known: Route3DSample = {
  lat: 46,
  lon: 8,
  metres: 0,
  timeMs: 0,
  groundM: 800,
  altM: 1800,
  topM: 2000,
  lclM: 2400,
  climbMps: 2,
  windU: 4,
  windV: 0,
  waveW: 0,
  cloudLow: 0.4,
  cloudMid: 0.2,
  cloudHigh: 0.1,
  cape: 300,
  precipRate: 0,
  stormLevel: 0,
  fogTopM: null,
  visibilityM: 20_000,
  verdict: 'ok'
};
const gap: Route3DSample = {
  ...known,
  metres: 1000,
  topM: null,
  lclM: null,
  climbMps: null,
  windU: null,
  windV: null,
  cloudLow: null,
  cloudMid: null,
  cloudHigh: null,
  cape: null,
  precipRate: null,
  stormLevel: null,
  visibilityM: null
};

const data = (samples: readonly Route3DSample[]): Route3DData => ({
  routeKey: 'r',
  totalMetres: 1000,
  startMs: 0,
  endMs: 1,
  format: { key: 'm', wind: String, top: String, windColour: () => '#fff' },
  turnpoints: [],
  samples,
  airspace: [],
  landmarks: [],
  anchors: [],
  theme: DEFAULT_ROUTE3D_THEME,
  layers: { clouds: true, rain: true, wind: true, airspace: true, ribbon: true, labels: true }
});

describe('interpolateSample', () => {
  it('blends known values and keeps the nearer station where one is missing', () => {
    const both = interpolateSample([known, { ...known, metres: 1000, topM: 3000 }], 250);
    expect(both.topM).toBe(2250);
    const nearKnown = interpolateSample([known, gap], 400);
    expect(nearKnown).toMatchObject({ topM: 2000, climbMps: 2, windU: 4, cloudLow: 0.4, cape: 300 });
    const nearGap = interpolateSample([known, gap], 600);
    expect(nearGap).toMatchObject({ topM: null, lclM: null, climbMps: null, windU: null, cloudLow: null, precipRate: null });
    expect(sampleWindAtAltitude(nearGap, 1500)).toBeNull();
  });

  it('skips wind aloft where a height has none', () => {
    const aloft = { ...known, windAtAlt: (altM: number) => (altM < 3000 ? ([2, 2] as const) : null) };
    expect(sampleWindAtAltitude(aloft, 2000)).toEqual([2, 2]);
    expect(sampleWindAtAltitude(aloft, 3500)).toBeNull();
  });

  it('takes the nearer storm level', () => {
    const storm = { ...known, metres: 1000, stormLevel: 3 };
    expect(interpolateSample([known, storm], 400).stormLevel).toBe(0);
    expect(interpolateSample([known, storm], 600).stormLevel).toBe(3);
  });
});

describe('weather gates', () => {
  it('rains above the apps rain minimum only', () => {
    expect(isWet({ ...known, precipRate: WEATHER_DISPLAY.rainMinMmH })).toBe(false);
    expect(isWet({ ...known, precipRate: WEATHER_DISPLAY.rainMinMmH + 0.01 })).toBe(true);
    expect(isWet(gap)).toBe(false);
  });

  it('draws lightning from the storm level alone', () => {
    expect(hasLightning({ ...known, cape: 3000, stormLevel: 0 })).toBe(false);
    expect(hasLightning({ ...known, stormLevel: 1 })).toBe(true);
    expect(hasLightning(gap)).toBe(false);
  });

  it('colours lift only from the climb minimum', () => {
    expect(liftColorHexFor(null)).toBeNull();
    expect(liftColorHexFor(MARGINAL_CLIMB_MPS - 0.01)).toBeNull();
    expect(liftColorHexFor(2)).toMatch(/^#/);
  });
});

describe('dataKey', () => {
  it('changes when forecast values arrive and holds for equal data', () => {
    const empty = dataKey(data([known, gap]));
    expect(dataKey(data([known, gap]))).toBe(empty);
    expect(dataKey(data([known, { ...gap, topM: 2100 }]))).not.toBe(empty);
    expect(dataKey(data([known, { ...gap, windAtAlt: () => [1, 1] }]))).not.toBe(empty);
    expect(dataKey({ ...data([known, gap]), format: { ...data([]).format, key: 'ft' } })).not.toBe(empty);
    expect(dataKey({ ...data([known, gap]), theme: { ...DEFAULT_ROUTE3D_THEME, basemap: 'topo' } })).not.toBe(empty);
  });
});
