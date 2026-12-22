import { describe, expect, it } from 'vitest';
import type { PointFrame } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';
import { pointWeather } from './point-weather';

const frame = fixtureBuild().manifest.frames[0]!;
function sky(rain?: number, cover?: number, storm?: number | null, temp?: number) {
  const layers: PointFrame['layers'] = {};
  const sample = (value: number | null) => ({
    value, status: value === null ? 'unavailable' as const : 'valid' as const,
    support: 0, interpolated: true, surfaceId: 'gfs-native'
  });
  if (rain !== undefined) layers['precip-rate'] = sample(rain);
  if (cover !== undefined) layers['cloud-cover-total'] = sample(cover);
  if (storm !== undefined) layers['storm-level'] = sample(storm);
  if (temp !== undefined) layers['sfc-temp-c'] = sample(temp);
  return pointWeather({ ...frame, layers }, null);
}

describe('point weather', () => {
  it('requires precipitation and a valid sky sample before showing clear', () => {
    expect(pointWeather(undefined, null)).toBe('Weather unavailable');
    expect(sky(undefined, 0)).toBe('Weather unavailable');
    expect(sky(0)).toBe('Weather unavailable');
    expect(sky(0, 0)).toBe('Clear sky');
    expect(sky(0, 20)).toBe('Partly cloudy');
    expect(sky(0, 70)).toBe('Cloudy');
  });

  it('keeps local storms above rain and cloud cover, including dry lightning', () => {
    expect(sky(0, 0, null)).toBe('Weather unavailable');
    expect(sky(0.1, 0, null)).toBe('Rain');
    expect(sky(2, 90, 0, -2)).toBe('Snow');
    expect(sky(3, 90, 0, 1)).toBe('Snow');
    expect(sky(2.5)).toBe('Heavy rain');
    expect(sky(0, 0, 1)).toBe('Thunderstorm');
    expect(sky(5, 80, 2)).toBe('Thunderstorm');
    expect(sky(1, 0, 0, 2)).toBe('Rain');
  });
});
