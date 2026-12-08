import { expect, it, vi } from 'vitest';
import { SUPPORT_CUMULUS } from '@av/contracts';
import { LENSCHOW_F_MAX, SINK_RATE_MPS } from '@av/soaring';
import { fixtureBuild } from '../../../tests/forecast-fixture';
import { ApiClient } from './client-api';
import { encodeRoutePack } from '@av/contracts/route-pack';
import { routeSampleValues } from './client-route';

it('reads a route sample: lift, net climb, cloud base only under cumulus, BL wind and the hazard', () => {
  const build = fixtureBuild(), cell = (value: number | null, support = 0, status: 'valid' | 'no-usable-lift' | 'hazard' = 'valid') => ({ value, status, support, interpolated: false, surfaceId: 'gfs-native' });
  const sample = (layers: Record<string, ReturnType<typeof cell>>) => routeSampleValues({ ...build.manifest.frames[0], layers } as never);
  const lift = sample({
    'star-rating': cell(3.5), 'star-rating-reason': cell(0), 'usable-lift-msl': cell(2100, SUPPORT_CUMULUS), 'usable-lift-agl': cell(900), 'thermal-velocity': cell(2, SUPPORT_CUMULUS),
    'surface-lcl-msl': cell(2300), 'bl-mean-wind-u': cell(0), 'bl-mean-wind-v': cell(-5)
  });
  expect(lift).toMatchObject({ covered: true, noLift: false, liftMslM: 2100, liftAglM: 900, cloudBaseM: 2300, windFromDeg: 0, windMps: 5, hazard: null });
  expect(lift.climbMps).toBeCloseTo(2 * LENSCHOW_F_MAX - SINK_RATE_MPS);
  const blue = sample({ 'usable-lift-msl': cell(1500), 'thermal-velocity': cell(0.5), 'surface-lcl-msl': cell(2300), 'star-rating': cell(0, 0, 'hazard') });
  expect(blue).toMatchObject({ cloudBaseM: null, climbMps: null, hazard: 'unknown' });
  expect(sample({ 'usable-lift-msl': cell(null, 0, 'no-usable-lift') })).toMatchObject({ covered: true, noLift: true, liftMslM: null });
  expect(sample({})).toMatchObject({ covered: false, hazard: 'hazard-data-missing' });
  expect(sample({ 'usable-lift-msl': cell(2100), 'star-rating': cell(0, 0, 'hazard'), 'star-rating-reason': cell(12) })).toMatchObject({ covered: true, hazard: 'hazard-data-missing' });
  expect(sample({ 'usable-lift-msl': cell(2500), 'thermal-velocity': cell(4), 'star-rating': cell(4.5), 'star-rating-reason': cell(12) })).toMatchObject({ hazard: 'hazard-data-missing' });
  expect(sample({ 'star-rating': cell(4.5) })).toMatchObject({ hazard: 'hazard-data-missing' });
  // A hazard holds where the lift top is missing: the profile shows it red, not as no data.
  expect(sample({ 'star-rating': cell(0, 0, 'hazard') })).toMatchObject({ covered: false, hazard: 'unknown' });
});

it('negotiates native categories and only falls back for an unsupported version query', async () => {
  const build = fixtureBuild(), bytes = encodeRoutePack({ version: 1, buildId: build.manifest.buildId, block: [0, 0], columns: 1, rows: 1, layers: [], frames: [], scales: [], values: new Int16Array(), flags: new Uint8Array() });
  const fetchImpl = vi.fn<typeof fetch>(async input => String(input).endsWith('&version=2')
    ? Response.json({ title: 'invalid-query', detail: 'Unknown query parameter: version' }, { status: 400 })
    : new Response(bytes as Uint8Array<ArrayBuffer>));
  const api = new ApiClient({ baseUrl: 'https://api.test', fetchImpl, now: () => Date.parse(build.manifest.createdAt) });
  expect((await api.routePack(build, [0, 0], 0)).version).toBe(1);
  expect(fetchImpl.mock.calls.map(call => String(call[0]).split('?')[1])).toEqual(['block=0,0&day=0&version=2', 'block=0,0&day=0']);
  fetchImpl.mockClear();
  fetchImpl.mockImplementation(async () => Response.json({ title: 'invalid-parameter', detail: 'Invalid route pack' }, { status: 400 }));
  await expect(api.routePack(build, [0, 0], 0)).rejects.toThrow('Invalid route pack');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
