import { describe, expect, it } from 'vitest';
import type { PointFrame } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';
import { pointWeather } from './point-weather';

const frame = fixtureBuild().manifest.frames[0]!;
function sky(
  rain?: number,
  cover?: number,
  storm?: number | null,
  temp?: number,
  extra: { dew?: number; low?: number; mid?: number; high?: number; profile?: PointFrame['profile'] } = {},
) {
  const layers: PointFrame['layers'] = {};
  const sample = (value: number | null) => ({
    value, status: value === null ? 'unavailable' as const : 'valid' as const,
    support: 0, interpolated: true, surfaceId: 'gfs-native'
  });
  if (rain !== undefined) layers['precip-rate'] = sample(rain);
  if (cover !== undefined) layers['cloud-cover-total'] = sample(cover);
  if (storm !== undefined) layers['storm-level'] = sample(storm);
  if (temp !== undefined) layers['sfc-temp-c'] = sample(temp);
  if (extra.dew !== undefined) layers['sfc-dewpoint-c'] = sample(extra.dew);
  if (extra.low !== undefined) layers['cloud-cover-low'] = sample(extra.low);
  if (extra.mid !== undefined) layers['cloud-cover-mid'] = sample(extra.mid);
  if (extra.high !== undefined) layers['cloud-cover-high'] = sample(extra.high);
  return pointWeather({ ...frame, layers, ...(extra.profile ? { profile: extra.profile } : {}) }, null);
}

describe('point weather', () => {
  it('requires precipitation and a valid sky sample before classifying all 6 dry-sky tiers and high cirrus', () => {
    expect(pointWeather(undefined, null)).toBe('Weather unavailable');
    expect(sky(undefined, 0)).toBe('Weather unavailable');
    expect(sky(0)).toBe('Weather unavailable');
    expect(sky(0, 0)).toBe('Clear sky');
    expect(sky(0, 20)).toBe('Mostly clear');
    expect(sky(0, 45)).toBe('Partly cloudy');
    expect(sky(0, 70)).toBe('Mostly cloudy');
    expect(sky(0, 90)).toBe('Overcast');

    // Model high-band cirrus and dry low/mid full-column sounding cirrus
    expect(sky(0, 80, 0, 18, { low: 5, mid: 10, high: 80 })).toBe('High clouds');
    expect(sky(0, 80, 0, 18, {
      low: 8,
      profile: {
        status: 'valid',
        modelTerrainM: 400,
        surfacePressureHpa: 965,
        levels: [
          { pressureHpa: 900, heightM: 950, temperatureC: 16, dewPointC: 2, uWindMps: 0, vWindMps: -4, omegaPaS: null },
          { pressureHpa: 780, heightM: 2100, temperatureC: 7, dewPointC: -7, uWindMps: 0, vWindMps: -7, omegaPaS: null },
          { pressureHpa: 650, heightM: 3600, temperatureC: -3, dewPointC: -17, uWindMps: 0, vWindMps: -11, omegaPaS: null },
          { pressureHpa: 520, heightM: 5300, temperatureC: -14, dewPointC: -28, uWindMps: 0, vWindMps: -16, omegaPaS: null },
        ],
      },
    })).toBe('High clouds');
  });

  it('distinguishes dry thunderstorms, thundershowers, showers, rain intensity, sleet and snow tiers', () => {
    expect(sky(0, 0, null)).toBe('Weather unavailable');
    expect(sky(0.2, 90, null)).toBe('Light rain');
    expect(sky(0.2, 45, 0)).toBe('Light rain showers');
    expect(sky(1.0, 90, 0, 8)).toBe('Rain');
    expect(sky(1.0, 45, 0, 8)).toBe('Rain showers');
    expect(sky(2.5)).toBe('Heavy rain');

    // Winter & wet-bulb evaporative phase
    expect(sky(0.4, 90, 0, -2)).toBe('Light snow');
    expect(sky(1.2, 45, 0, -2)).toBe('Snow showers');
    expect(sky(2.0, 90, 0, -2)).toBe('Snow');
    expect(sky(3.0, 90, 0, 1)).toBe('Heavy snow');
    expect(sky(1.2, 90, 0, 2.0, { dew: 0.5 })).toBe('Sleet');

    // Storms
    expect(sky(0, 0, 1)).toBe('Dry thunderstorm');
    expect(sky(0.8, 45, 2)).toBe('Thundershowers');
    expect(sky(5, 80, 2)).toBe('Thunderstorm');
    expect(sky(1, 0, 0, 2)).toBe('Rain');
  });
});
