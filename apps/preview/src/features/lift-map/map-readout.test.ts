import { expect, it } from 'vitest';
import type { PinnedBuild } from '@av/client';
import type { NumericReadout } from './lift-map-overlay';
import { formatReadout } from './map-readout';

const read = (layer: NumericReadout['layer'], value: number | null, status: NumericReadout['status'] = 'valid', coarse = false): NumericReadout =>
  ({ build: {} as PinnedBuild, layer, frame: 'f000', value, status, coarse });

it('gives only the value in display units', () => {
  expect(formatReadout(read('usable-lift-msl', 2100), 'metric')).toBe('2,100 m');
  expect(formatReadout(read('usable-lift-agl', 3200), 'imperial')).toBe('10,499 ft');
  expect(formatReadout(read('thermal-velocity', 1.84), 'metric')).toBe('1.8 m/s');
  expect(formatReadout(read('thermal-velocity', 1.84), 'imperial')).toBe('362 ft/min');
  expect(formatReadout(read('thermal-velocity', -0.04), 'metric')).toBe('0.0 m/s');
  expect(formatReadout(read('usable-lift-msl', 2100, 'valid', true), 'metric')).toBe('≈2,100 m');
});

it('says why there is no value', () => {
  expect(formatReadout(read('usable-lift-msl', null, 'no-lift'), 'metric')).toBe('no usable lift');
  expect(formatReadout(read('usable-lift-msl', null, 'unavailable'), 'metric')).toBe('unavailable');
  expect(formatReadout(read('thermal-velocity', null, 'outside'), 'metric')).toBe('outside coverage');
  expect(formatReadout(read('thermal-velocity', null), 'metric')).toBe('unavailable');
});
