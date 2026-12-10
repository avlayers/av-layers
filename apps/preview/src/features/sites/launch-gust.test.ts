import { expect, it, vi } from 'vitest';
import type { FieldMosaic, PinnedBuild } from '@av/client';
import { LAYERS, STATUS_OUTSIDE, STATUS_VALID } from '@av/contracts/layers';
import { spotKey } from './saved-places';

const load = vi.fn();
vi.mock('@av/client', async original => ({ ...await original<typeof import('@av/client')>(), FieldMapSource: class { load = load; } }));
const { launchGust } = await import('./launch-gust');

/** 1° cells from (0, 40); every cell holds 10 m/s, but cell (8, 7) is a halo. */
const grid = { kind: 'regular-latlon', width: 20, height: 20, lon0: 0, lat0: 40, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
const build = (timeSupport: string) => ({ manifest: {
  surfaces: [{ kind: 'native', grid }], frames: [{ id: 'f1', intervalStart: '2026-12-10T12:00:00Z', intervalEnd: '2026-12-10T13:00:00Z' }],
  descriptors: { bounds: [0, 40, 19, 59], layers: { 'wind-gust-10m': { ...LAYERS['wind-gust-10m'], timeSupport } } }
} }) as unknown as PinnedBuild;
const mosaic = (): FieldMosaic => ({ buildId: 'b', frame: 'f1', layer: 'wind-gust-10m', stride: 1, originX: 0, originY: 0, width: 20, height: 20, scale: 100, offset: 0,
  values: new Uint16Array(400).fill(1_000), flags: new Uint8Array(400).map((_, i) => i === 7 * 20 + 8 ? STATUS_OUTSIDE : STATUS_VALID), bytes: 0, release: vi.fn() });
const view = { bounds: [0, 40, 19, 59], padded: [0, 40, 19, 59], visible: [0, 40, 19, 59], metresPerPixel: 100, key: 'v' } as const;
const inland = { lat: 46.5, lon: 6.5 }, coast = { lat: 46.5, lon: 7.5 };

it('reads each launch\'s gust at its upper bound less an interval maximum\'s excess, then releases the mosaic', async () => {
  const signal = new AbortController().signal, read = launchGust({} as never);
  const hour = mosaic(), maximum = mosaic();
  load.mockResolvedValueOnce(hour).mockResolvedValueOnce(maximum).mockResolvedValueOnce('unavailable');
  const instant = await read(build('instant'), 'f1', view, [inland, coast], signal) as Map<string, number>;
  expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ layer: 'wind-gust-10m', bounds: view.bounds, metresPerPixel: 100, priority: 'background', signal }));
  // 10 m/s stored to the hundredth: at most 10.005 m/s.
  expect(instant.get(spotKey(inland))).toBeCloseTo(36.018, 6);
  expect(instant.get(spotKey(inland))).toBeGreaterThan(10.005 * 3.6);
  expect(instant.has(spotKey(coast))).toBe(false);
  // An hour's maximum (ICON-EU) comes 3 km/h under.
  expect((await read(build('interval-maximum'), 'f1', view, [inland], signal) as Map<string, number>).get(spotKey(inland))).toBeCloseTo(33.018, 6);
  expect([hour.release, maximum.release].map(release => (release as ReturnType<typeof vi.fn>).mock.calls.length)).toEqual([1, 1]);
  expect(await read(build('instant'), 'f1', view, [inland], signal)).toBe('unavailable');
});
