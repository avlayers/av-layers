import { expect, it, vi } from 'vitest';
import { asStartField, cloudsPrecluded, convergenceLayer, DEFAULT_MORE, DEFAULT_OVERLAYS, fieldOf, LAYER_FIELDS, otherRowLayers, parseStoredFields, referenceOff, ROW_FIELDS } from './field-overlays';

vi.mock('../ridge/ridge-release', () => ({ RIDGE_BUILD: '' }));

it('keeps Dry top first in both pickers when no Ridge build is pinned', () => {
  expect(ROW_FIELDS).toEqual(['lift', 'thermal-velocity', 'bl-convergence', 'star-rating']);
  expect(LAYER_FIELDS).toEqual([...ROW_FIELDS, 'cape-jkg', 'surface-lcl-msl', 'cloud-cover-total', 'visibility', 'xc-distance']);
});

it('reads stored row toggles and Layers switches flag by flag over the defaults, and drops anything malformed', () => {
  expect(parseStoredFields(JSON.stringify({ sets: { lift: { wind: false, ascentOnly: true }, 'thermal-velocity': {}, bogus: {} }, more: { terrainWave: false, isobars: 'yes' }, last: 'star-rating' }))).toEqual({
    sets: { lift: { ...DEFAULT_OVERLAYS.lift, wind: false }, 'thermal-velocity': DEFAULT_OVERLAYS['thermal-velocity'] },
    more: { ...DEFAULT_MORE, terrainWave: false },
    last: 'star-rating'
  });
  const empty = { sets: {}, more: DEFAULT_MORE, last: null };
  // CAPE keeps its own set, but a cold open never returns to it.
  expect(parseStoredFields(JSON.stringify({ sets: { 'cape-jkg': { rain: false } }, last: 'cape-jkg' }))).toEqual({ sets: { 'cape-jkg': { ...DEFAULT_OVERLAYS['cape-jkg'], rain: false } }, more: DEFAULT_MORE, last: null });
  for (const text of [null, '', '{', '"x"', JSON.stringify({ sets: 3, more: 4, last: 'nope' })]) expect(parseStoredFields(text)).toEqual(empty);
});

it('carries isobars over from the per-Field sets stored before the Layers switches were shared', () => {
  const old = (last: string) => parseStoredFields(JSON.stringify({ sets: { lift: { isobars: true, convergenceLines: false }, 'bl-convergence': { ascentOnly: false } }, last })).more;
  expect(old('lift')).toEqual({ ...DEFAULT_MORE, isobars: true });
  expect(old('bl-convergence')).toEqual(DEFAULT_MORE);
});

it('starts with terrain and wave, ascent only, convergence lines and launches on, and Ridge hatching, airspace and satellite off', () => {
  expect(DEFAULT_MORE).toEqual({ isobars: false, convergenceLines: true, terrainWave: true, ascentOnly: true, ridgeHatches: false, airspace: false, launches: true, satellite: false });
  expect(parseStoredFields(JSON.stringify({ more: { launches: false } })).more.launches).toBe(false);
  expect(parseStoredFields(JSON.stringify({ more: { satellite: true }, satSeason: 'q1', xcShape: 'triangle', xcWindow: 'day', xcPolar: 'hang-glider', xcHatches: false, xcStart: 'hour', last: 'xc-distance' }))).toMatchObject({
    more: { ...DEFAULT_MORE, satellite: true }, satSeason: 'q1', xcShape: 'triangle', xcWindow: 'day', xcPolar: 'hang-glider', xcHatches: false, xcStart: 'hour', last: 'xc-distance'
  });
  expect(parseStoredFields(JSON.stringify({ satSeason: 'bogus', xcPolar: 'jet' })).satSeason).toBeUndefined();
  expect(parseStoredFields(JSON.stringify({ xcPolar: 'jet' })).xcPolar).toBeUndefined();
});

it('names the Field of a drawn layer, and the layer Convergence draws', () => {
  expect([fieldOf(null), fieldOf('bl-convergence'), fieldOf('bl-w'), fieldOf('cape-jkg'), fieldOf('usable-lift-agl'), fieldOf('precip-rate')]).toEqual(['lift', 'bl-convergence', 'bl-convergence', 'cape-jkg', null, null]);
  expect([asStartField('star-rating'), asStartField('lift'), asStartField('xc-distance'), asStartField('ridge'), asStartField('cape-jkg'), asStartField(null)]).toEqual(['star-rating', 'lift', 'xc-distance', null, null, null]);
  expect([convergenceLayer(true), convergenceLayer(false)]).toEqual(['bl-w', 'bl-convergence']);
});

it('dims AGL/MSL off Lift unless wind is active, and keeps Cloud base MSL only until wind is on a numeric stop', () => {
  expect(referenceOff(null)).toBeNull();
  expect(referenceOff('star-rating')).toBe('Lift or wind only');
  expect(referenceOff('star-rating', true)).toBeNull();
  expect(referenceOff('star-rating', true, false)).toBeNull();
  expect(referenceOff('surface-lcl-msl')).toBe('MSL only');
  expect(referenceOff('surface-lcl-msl', true, false)).toBe('MSL only');
  expect(referenceOff('surface-lcl-msl', true, true)).toBeNull();
  expect(referenceOff(null, false, false, true)).toBe('Lift or wind only');
  expect(referenceOff(null, true, false, true)).toBeNull();
  expect(fieldOf('surface-lcl-msl')).toBe('surface-lcl-msl');
  expect(asStartField(fieldOf('surface-lcl-msl'))).toBeNull();
});

it('lists the layers the other row Fields draw, past Lift and the Field shown', () => {
  expect(otherRowLayers('lift', true)).toEqual(['thermal-velocity', 'bl-w', 'star-rating']);
  expect(otherRowLayers('bl-convergence', true)).toEqual(['thermal-velocity', 'star-rating']);
  expect(otherRowLayers('star-rating', false)).toEqual(['thermal-velocity', 'bl-convergence']);
  expect(otherRowLayers('cape-jkg', false)).toEqual(['thermal-velocity', 'bl-convergence', 'star-rating']);
});

it('precludes the Clouds overlay while Cloud cover draws as the Field and clamps stored Cloud cover clouds off', () => {
  expect(cloudsPrecluded({ liftVisible: true, ridge: false, customLayer: 'cloud-cover-total' })).toBe(true);
  expect(cloudsPrecluded({ liftVisible: false, ridge: false, customLayer: 'cloud-cover-total' })).toBe(false);
  expect(cloudsPrecluded({ liftVisible: true, ridge: true, customLayer: 'cloud-cover-total' })).toBe(false);
  expect(cloudsPrecluded({ liftVisible: true, ridge: false, customLayer: null })).toBe(false);
  expect(parseStoredFields(JSON.stringify({ sets: { 'cloud-cover-total': { wind: true, clouds: true, rain: false } } })).sets['cloud-cover-total']).toEqual({
    wind: true, clouds: false, rain: false
  });
});
