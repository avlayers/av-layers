import { expect, it } from 'vitest';
import { SUPPORT_CUMULUS } from '@av/contracts';
import { LENSCHOW_F_MAX, SINK_RATE_MPS } from '@av/soaring';
import { fixtureBuild } from '../../../tests/forecast-fixture';
import { routeSampleValues } from './client-route';

it('reads a route sample: lift, net climb, cloud base only under cumulus, BL wind and the hazard', () => {
  const build = fixtureBuild(), cell = (value: number | null, support = 0, status: 'valid' | 'no-usable-lift' | 'hazard' = 'valid') => ({ value, status, support, interpolated: false, surfaceId: 'gfs-native' });
  const sample = (layers: Record<string, ReturnType<typeof cell>>) => routeSampleValues({ ...build.manifest.frames[0], layers } as never);
  const lift = sample({
    'usable-lift-msl': cell(2100, SUPPORT_CUMULUS), 'usable-lift-agl': cell(900), 'thermal-velocity': cell(2, SUPPORT_CUMULUS),
    'surface-lcl-msl': cell(2300), 'bl-mean-wind-u': cell(0), 'bl-mean-wind-v': cell(-5)
  });
  expect(lift).toMatchObject({ covered: true, noLift: false, liftMslM: 2100, liftAglM: 900, cloudBaseM: 2300, windFromDeg: 0, windMps: 5, hazard: null });
  expect(lift.climbMps).toBeCloseTo(2 * LENSCHOW_F_MAX - SINK_RATE_MPS);
  const blue = sample({ 'usable-lift-msl': cell(1500), 'thermal-velocity': cell(0.5), 'surface-lcl-msl': cell(2300), 'star-rating': cell(0, 0, 'hazard') });
  expect(blue).toMatchObject({ cloudBaseM: null, climbMps: null, hazard: 'unknown' });
  expect(sample({ 'usable-lift-msl': cell(null, 0, 'no-usable-lift') })).toMatchObject({ covered: true, noLift: true, liftMslM: null });
  expect(sample({}).covered).toBe(false);
  // A hazard holds where the lift top is missing: the profile shows it red, not as no data.
  expect(sample({ 'star-rating': cell(0, 0, 'hazard') })).toMatchObject({ covered: false, hazard: 'unknown' });
});
