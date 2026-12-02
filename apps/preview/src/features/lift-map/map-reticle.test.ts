import { expect, it } from 'vitest';
import { reticleParts } from './map-reticle';
import type { NumericReadout } from './lift-map-overlay';

const reading = (layer: NumericReadout['layer'], value: number | null, status: NumericReadout['status'] = 'valid'): NumericReadout =>
  ({ build: {} as NumericReadout['build'], layer, frame: 'f', value, status, coarse: false });
// From the south-west, 5.3 m/s: 19 km/h.
const southWest = { u: 3.75, v: 3.75 };

it('names Lift and gives the wind it is read beside, with no height at the ground', () => {
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 'surface', 'metric')).toEqual({ field: 'Lift 2,150 m', stars: null, wind: 'SW 19 km/h', tag: '', fromDeg: 225 });
});

it('tags a wind above the ground, and drops the wind and its tag when wind is hidden', () => {
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 'lift', 'metric').tag).toBe('TOL');
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'imperial')).toMatchObject({ wind: 'SW 11 mph', tag: '3.3k' });
  expect(reticleParts(reading('usable-lift-agl', 2150), null, 'lift', 'metric')).toMatchObject({ wind: '', tag: '', fromDeg: null });
});

it('says no lift plainly, gives stars as a number for the glyph, and shows wind alone without a Field value', () => {
  expect(reticleParts(reading('usable-lift-agl', null, 'no-lift'), null, 'surface', 'metric').field).toBe('No lift');
  expect(reticleParts(reading('star-rating', 3.4), null, 'surface', 'metric')).toMatchObject({ field: '', stars: 3 });
  expect(reticleParts(null, southWest, 'surface', 'metric')).toMatchObject({ field: '', stars: null, wind: 'SW 19 km/h' });
});
