import { expect, it } from 'vitest';
import type { PinnedBuild } from '@av/client';
import type { NumericReadout } from './lift-map-overlay';
import { formatReadout } from './map-readout';

const read = (layer: NumericReadout['layer'], value: number | null, status: NumericReadout['status'] = 'valid', coarse = false): NumericReadout =>
  ({ build: {} as PinnedBuild, layer, frame: 'f000', value, status, coarse });

it('gives only the value in display units', () => {
  expect(formatReadout(read('usable-lift-msl', 2100), 'metric')).toBe('2,100 m');
  expect(formatReadout(read('usable-lift-agl', 3200), 'imperial')).toBe('10,499 ft');
  expect(formatReadout(read('thermal-velocity', 1.84), 'metric')).toBe('Climb 1.8 m/s');
  expect(formatReadout(read('thermal-velocity', 1.84), 'imperial')).toBe('Climb 362 ft/min');
  expect(formatReadout(read('thermal-velocity', -0.04), 'metric')).toBe('Climb 0.0 m/s');
  expect(formatReadout(read('usable-lift-msl', 2100, 'valid', true), 'metric')).toBe('≈2,100 m');
  // Convergence on a coarse grid sits well under 0.1 m/s.
  expect(formatReadout(read('bl-convergence', 0.034), 'metric')).toBe('Convergence +0.03 m/s');
  expect(formatReadout(read('bl-convergence', null, 'no-lift'), 'metric')).toBe('Convergence not evaluated');
  expect(formatReadout(read('star-rating', 3.45), 'metric')).toBe('Stars 3★');
  expect(formatReadout(read('star-rating', 3.5, 'valid', true), 'imperial')).toBe('Stars ≈3.5★');
  expect(formatReadout(read('star-rating', null, 'no-lift'), 'metric')).toBe('Stars hazard');
  expect(formatReadout({ ...read('star-rating', 4, 'valid', true), hazardNearby: true }, 'metric')).toBe('Stars ≈4★ · hazard nearby');
});

it('says why there is no value', () => {
  expect(formatReadout(read('usable-lift-msl', null, 'no-lift'), 'metric')).toBe('no usable lift');
  expect(formatReadout(read('usable-lift-msl', null, 'unavailable'), 'metric')).toBe('unavailable');
  expect(formatReadout(read('thermal-velocity', null, 'outside'), 'metric')).toBe('Climb outside coverage');
  expect(formatReadout(read('thermal-velocity', null), 'metric')).toBe('Climb unavailable');
});
