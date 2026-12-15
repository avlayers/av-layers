import type { PinnedBuild } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import { expect, it, vi } from 'vitest';
import { radiusM } from './glide-terrain';
import { sampleWind, windField, type WindField } from './glide-wind';

function field(): WindField {
  const east = Float32Array.from({ length: 27 }, (_, i) => i);
  return { size: 3, stepM: 100, levels: [10, 20, 100], east, north: east.map(v => 3 - v), maxWindMs: 35 };
}

it('blends signed components east, south and between uneven AGL levels', () => {
  const wind = field(), out = { eastMs: 0, northMs: 0 };
  expect(sampleWind(wind, 50, 25, 40, out)).toBe(true);
  expect(out).toEqual({ eastMs: 16.5, northMs: -13.5 });
  expect(sampleWind(wind, -100, -100, 0, out)).toBe(true);
  expect(out).toEqual({ eastMs: 0, northMs: 3 });
  expect(sampleWind(wind, 100, 100, 100, out)).toBe(true);
  expect(out).toEqual({ eastMs: 26, northMs: -23 });
});

it('requires only contributing neighbours, and leaves missing or out-of-field winds unknown', () => {
  const wind = field(), out = { eastMs: 0, northMs: 0 };
  wind.north[12] = NaN;
  wind.east[22] = NaN;
  expect(sampleWind(wind, 0, 0, 20, out)).toBe(true);
  expect(sampleWind(wind, -10, 0, 20, out)).toBe(false);
  expect(sampleWind(wind, 0, 0, 21, out)).toBe(false);
  expect(sampleWind(wind, 1, 0, 101, out)).toBe(false);
  expect(sampleWind(wind, 101, 0, 20, out)).toBe(false);
  expect(sampleWind(wind, 0, -101, 20, out)).toBe(false);
  expect(sampleWind(wind, 0, 0, -1, out)).toBe(false);
  expect(out).toEqual({ eastMs: 13, northMs: -10 });
});

it('bridges absent 20 m wind only where both 10 m and 100 m are available', async () => {
  const source = new WindDataSource('https://api.test');
  vi.spyOn(source, 'load').mockResolvedValue('ready');
  vi.spyOn(source, 'loadHeights').mockResolvedValue();
  vi.spyOn(source, 'sample').mockImplementation((_lat, lon, height) =>
    height === 20 || (height === 100 && lon > 0) ? { status: 'unavailable', u: null, v: null }
      : { status: 'valid', u: height === 'surface' ? -1 : 8, v: height === 'surface' ? 1 : -8 });
  const wind = await windField(source, {} as PinnedBuild, 'f001', { lat: 0, lon: 0 }, new AbortController().signal);
  const out = { eastMs: 0, northMs: 0 };
  expect(sampleWind(wind!, 0, 0, 20, out)).toBe(true);
  expect(out).toEqual({ eastMs: 0, northMs: 0 });
  expect(sampleWind(wind!, 0, 0, 50, out)).toBe(true);
  expect(out).toEqual({ eastMs: 3, northMs: -3 });
  expect(sampleWind(wind!, radiusM, 0, 20, out)).toBe(false);
  source.dispose();
});

it('reads one stack of overview heights across the dateline', async () => {
  const source = new WindDataSource('https://api.test'), { signal } = new AbortController();
  const load = vi.spyOn(source, 'load').mockResolvedValue('ready');
  const read = vi.spyOn(source, 'loadHeights').mockResolvedValue();
  vi.spyOn(source, 'sample').mockImplementation((lat, lon, h) => ({
    status: 'valid', u: lon < 0 ? 3 : -3, v: (lat > 0 ? 1 : -1) * (typeof h === 'number' ? h / 1000 : 0)
  }));
  const wind = await windField(source, {} as PinnedBuild, 'f001', { lat: 0, lon: 179.99 }, signal);
  const { bounds } = load.mock.calls[0]![0];
  expect(bounds[0]).toBeGreaterThan(bounds[2]);
  expect(load.mock.calls[0]![0]).toMatchObject({ frame: 'f001', overview: true, height: 'surface' });
  expect(read.mock.calls).toEqual([[WIND_HEIGHTS, signal]]);
  expect(wind?.maxWindMs).toBe(5);
  const out = { eastMs: 0, northMs: 0 };
  expect(sampleWind(wind!, radiusM, -radiusM, 4000, out)).toBe(true);
  expect(out).toEqual({ eastMs: 3, northMs: 4 });
  expect(sampleWind(wind!, -radiusM, radiusM, 500, out)).toBe(true);
  expect(out).toEqual({ eastMs: -3, northMs: -0.5 });
  source.dispose();
});
