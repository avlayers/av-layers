import { expect, it } from 'vitest';
import type { PinnedBuild } from '@av/client';
import type { NumericReadout } from './lift-map-overlay';
import { formatReadout } from './map-readout';

const read = (layer: NumericReadout['layer'], value: number | null, status: NumericReadout['status'] = 'valid', coarse = false): NumericReadout =>
  ({ build: {} as PinnedBuild, layer, frame: 'f000', value, status, coarse });

it('names the layer and gives its value in display units', () => {
  expect(formatReadout(read('usable-lift-msl', 2100), 'metric')).toBe('Lift MSL: 2,100 m');
  expect(formatReadout(read('usable-lift-agl', 900), 'imperial')).toBe('Lift AGL: 2,953 ft');
  expect(formatReadout(read('thermal-velocity', 1.84), 'metric')).toMatch(/: 1\.8 m\/s$/);
  expect(formatReadout(read('thermal-velocity', 1.84), 'imperial')).toMatch(/: 362 ft\/min$/);
  expect(formatReadout(read('thermal-velocity', -0.04), 'metric')).toMatch(/: 0\.0 m\/s$/);
  expect(formatReadout(read('usable-lift-msl', 2100, 'valid', true), 'metric')).toBe('Lift MSL: 2100 m (coarse)');
});

it('says why there is no value', () => {
  expect(formatReadout(read('usable-lift-msl', null, 'no-lift'), 'metric')).toBe('Lift MSL: no usable lift');
  expect(formatReadout(read('usable-lift-msl', null, 'unavailable'), 'metric')).toBe('Lift MSL: unavailable');
  expect(formatReadout(read('thermal-velocity', null, 'outside'), 'metric')).toMatch(/: outside coverage$/);
});
