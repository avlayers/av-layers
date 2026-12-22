import type { PinnedBuild } from '@av/client';
import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import { expect, it, vi } from 'vitest';
import { windField } from './glide-forecast';
import { radiusM } from './glide-terrain';
import { sampleWind } from './glide-wind';

type Source = Parameters<typeof windField>[0];
function source(sample: Source['sample']) {
  return { load: vi.fn<Source['load']>().mockResolvedValue('ready'), loadHeights: vi.fn<Source['loadHeights']>().mockResolvedValue(), sample };
}

it('bridges absent 20 m wind only where both 10 m and 100 m are available', async () => {
  const windSource = source((_lat, lon, height) =>
    height === 20 || (height === 100 && lon > 0) ? { status: 'unavailable', u: null, v: null }
      : { status: 'valid', u: height === 'surface' ? -1 : 8, v: height === 'surface' ? 1 : -8 });
  const wind = await windField(windSource, {} as PinnedBuild, 'f001', { lat: 0, lon: 0 }, new AbortController().signal, radiusM);
  const out = { eastMs: 0, northMs: 0 };
  expect(sampleWind(wind!, 0, 0, 20, out)).toBe(true);
  expect(out).toEqual({ eastMs: 0, northMs: 0 });
  expect(sampleWind(wind!, 0, 0, 50, out)).toBe(true);
  expect(out).toEqual({ eastMs: 3, northMs: -3 });
  expect(sampleWind(wind!, radiusM, 0, 20, out)).toBe(false);
});

it('reads one stack of overview heights across the dateline', async () => {
  const { signal } = new AbortController();
  const windSource = source((lat, lon, h) => ({
    status: 'valid', u: lon < 0 ? 3 : -3, v: (lat > 0 ? 1 : -1) * (typeof h === 'number' ? h / 1000 : 0)
  }));
  const wind = await windField(windSource, {} as PinnedBuild, 'f001', { lat: 0, lon: 179.99 }, signal, radiusM);
  const { bounds } = windSource.load.mock.calls[0]![0];
  expect(bounds[0]).toBeGreaterThan(bounds[2]);
  expect(windSource.load.mock.calls[0]![0]).toMatchObject({ frame: 'f001', overview: true, height: 'surface' });
  expect(windSource.loadHeights.mock.calls).toEqual([[WIND_HEIGHTS, signal]]);
  expect(wind?.maxWindMs).toBe(5);
  const out = { eastMs: 0, northMs: 0 };
  expect(sampleWind(wind!, radiusM, -radiusM, 4000, out)).toBe(true);
  expect(out).toEqual({ eastMs: 3, northMs: 4 });
  expect(sampleWind(wind!, -radiusM, radiusM, 500, out)).toBe(true);
  expect(out).toEqual({ eastMs: -3, northMs: -0.5 });
});

it('scales wind lattice stepM to cover an expanded terrain radius', async () => {
  const { signal } = new AbortController();
  const windSource = source(() => ({ status: 'valid', u: 4, v: -2 }));
  const spanM = 48000;
  const wind = await windField(windSource, {} as PinnedBuild, 'f001', { lat: 40, lon: 44 }, signal, spanM);
  expect(wind?.size).toBe(17);
  expect(wind?.stepM).toBe(6000);
  const out = { eastMs: 0, northMs: 0 };
  expect(sampleWind(wind!, spanM, -spanM, 500, out)).toBe(true);
  expect(out).toEqual({ eastMs: 4, northMs: -2 });
  expect(sampleWind(wind!, spanM + 100, 0, 500, out)).toBe(false);
});
