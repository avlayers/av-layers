import { expect, it, vi } from 'vitest';
import type { FieldMosaic, PinnedBuild } from '@av/client';
import { LAYERS, STATUS_OUTSIDE, STATUS_VALID } from '@av/contracts/layers';
import type { LiftView } from '../lift-map/lift-map-overlay';
import { FIT_CROSS, FIT_OFF, FIT_ON, launchFit } from './launch-fit';
import { spotKey } from './saved-places';

const load = vi.fn();
vi.mock('@av/client', async original => ({ ...await original<typeof import('@av/client')>(), FieldMapSource: class { load = load; } }));
const { launchGust } = await import('./launch-gust');

/** 1° cells from (0, 40); every cell holds 10 m/s, but cell (8, 7) is a halo. */
const grid = { kind: 'regular-latlon', width: 20, height: 20, lon0: 0, lat0: 40, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
const build = (timeSupport: string, hours = 1) => ({ manifest: { buildId: 'b',
  surfaces: [{ kind: 'native', grid }], frames: [{ id: 'f1', intervalStart: '2026-12-10T12:00:00Z', intervalEnd: new Date(Date.parse('2026-12-10T12:00:00Z') + hours * 3_600_000).toISOString() }],
  descriptors: { bounds: [0, 40, 19, 59], layers: { 'wind-gust-10m': { ...LAYERS['wind-gust-10m'], timeSupport } } }
} }) as unknown as PinnedBuild;
const mosaic = (value = 1_000): FieldMosaic => ({ buildId: 'b', frame: 'f1', layer: 'wind-gust-10m', stride: 1, originX: 0, originY: 0, width: 20, height: 20, scale: 100, offset: 0,
  values: new Uint16Array(400).fill(value), flags: new Uint8Array(400).map((_, i) => i === 7 * 20 + 8 ? STATUS_OUTSIDE : STATUS_VALID), bytes: 0, release: vi.fn() });
const view = { bounds: [0, 40, 19, 59], padded: [0, 40, 19, 59], visible: [0, 40, 19, 59], metresPerPixel: 1_900, key: 'v' } as const;
const inland = { lat: 46.5, lon: 6.5 }, coast = { lat: 46.5, lon: 7.5 };

it('reads each launch\'s raw published gust at its upper bound across instant, 1h-max, and 3h-max products, then releases the mosaic (#554)', async () => {
  const signal = new AbortController().signal, reader = launchGust({} as never);
  const read = async (support: string, sites: readonly { lat: number; lon: number }[], at: LiftView = view, hours = 1) => {
    reader.clear(); await reader.read(build(support, hours), 'f1', { view: at, sites, visible: sites, wind: true }, signal);
    return sites.map(site => reader.gust(spotKey(site)));
  };
  const hour = mosaic(), max1h = mosaic(), max3h = mosaic();
  load.mockResolvedValueOnce(hour).mockResolvedValueOnce(max1h).mockResolvedValueOnce(max3h).mockResolvedValueOnce(mosaic()).mockResolvedValueOnce('unavailable');
  const [inlandKmh, coastKmh] = await read('instant', [inland, coast]);
  // Native cells at z6 (1.9 km/px), where a 1 km grid's screen level would be stride 2 and read none.
  expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ layer: 'wind-gust-10m', bounds: view.bounds, metresPerPixel: 1, priority: 'background', signal }));
  // 10 m/s stored to the hundredth: at most 10.005 m/s -> 36.018 km/h (never greener than /samples).
  expect(inlandKmh).toBeCloseTo(36.018, 6);
  expect(inlandKmh).toBeGreaterThan(10.005 * 3.6);
  expect(coastKmh).toBeNull();
  // Interval-maximum products (1h ICON-EU, 3h ICON) keep the raw published maximum without subtracting excess.
  expect((await read('interval-maximum', [inland], view, 1))[0]).toBeCloseTo(36.018, 6);
  expect((await read('interval-maximum', [inland], view, 3))[0]).toBeCloseTo(36.018, 6);
  expect([hour.release, max1h.release, max3h.release].map(release => (release as ReturnType<typeof vi.fn>).mock.calls.length)).toEqual([1, 1, 1]);
  // A launch past the view's box is not sampled.
  expect(await read('instant', [inland], { ...view, bounds: [7, 40, 19, 59] })).toEqual([null]);
  expect([await read('instant', [inland]), reader.waits(build('instant'))]).toEqual([[null], false]);
});

it('never marks map launch fit greener than /samples across 30 and 36 km/h on instant, 1h-max, and 3h-max products (#554)', async () => {
  const signal = new AbortController().signal, reader = launchGust({} as never);
  const sw = { wind: 2 << 10 | 1 << 8 | 1 << 12 };
  const ground = { mps: 15 / 3.6, fromDeg: 225 }, aloft = { mps: 5 / 3.6, fromDeg: 225 };
  // FIT_ON (1) is greener than FIT_CROSS (2), which is greener than FIT_OFF (3).
  for (const [support, hours] of [['valid-time', 1], ['interval-maximum', 1], ['interval-maximum', 3]] as const) {
    for (const rawKmh of [29.9, 30, 32, 35.9, 36, 44]) {
      const mps = rawKmh / 3.6;
      const stored = Math.round(mps * 100);
      load.mockResolvedValueOnce(mosaic(stored));
      reader.clear();
      await reader.read(build(support, hours), 'f1', { view, sites: [inland], visible: [inland], wind: true }, signal);
      const mapGust = reader.gust(spotKey(inland))!;
      expect(mapGust).toBeGreaterThanOrEqual(rawKmh);
      const mapFit = launchFit(sw, ground, aloft, mapGust);
      const sampleFit = launchFit(sw, ground, aloft, rawKmh);
      expect(mapFit).toBeGreaterThanOrEqual(sampleFit);
      if (rawKmh === 32) expect([sampleFit, mapFit]).toEqual([FIT_CROSS, FIT_CROSS]);
      if (rawKmh === 36) expect([sampleFit, mapFit]).toEqual([FIT_OFF, FIT_OFF]);
      if (rawKmh === 29.9) expect(sampleFit).toBe(FIT_ON);
    }
  }
});
