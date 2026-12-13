import { expect, it } from 'vitest';
import { convergenceLayer, DEFAULT_MORE, DEFAULT_OVERLAYS, parseStoredFields, rowField } from './field-overlays';

it('reads stored row toggles and ⋯ switches flag by flag over the defaults, and drops anything malformed', () => {
  expect(parseStoredFields(JSON.stringify({ sets: { lift: { wind: false, ascentOnly: true }, 'thermal-velocity': {}, bogus: {} }, more: { terrainWave: false, isobars: 'yes' }, last: 'star-rating' }))).toEqual({
    sets: { lift: { ...DEFAULT_OVERLAYS.lift, wind: false }, 'thermal-velocity': DEFAULT_OVERLAYS['thermal-velocity'] },
    more: { ...DEFAULT_MORE, terrainWave: false },
    last: 'star-rating'
  });
  const empty = { sets: {}, more: DEFAULT_MORE, last: null };
  for (const text of [null, '', '{', '"x"', JSON.stringify({ sets: 3, more: 4, last: 'nope' })]) expect(parseStoredFields(text)).toEqual(empty);
});

it('carries isobars over from the per-Field sets stored before the ⋯ switches were shared', () => {
  const old = (last: string) => parseStoredFields(JSON.stringify({ sets: { lift: { isobars: true, convergenceLines: false }, 'bl-convergence': { ascentOnly: false } }, last })).more;
  expect(old('lift')).toEqual({ ...DEFAULT_MORE, isobars: true });
  expect(old('bl-convergence')).toEqual(DEFAULT_MORE);
});

it('starts with terrain and wave, ascent only and convergence lines on, and airspace off', () => {
  expect(DEFAULT_MORE).toEqual({ isobars: false, convergenceLines: true, terrainWave: true, ascentOnly: true, airspace: false });
});

it('names the row Field of a drawn layer, and the layer Convergence draws', () => {
  expect([rowField(null), rowField('bl-convergence'), rowField('bl-w'), rowField('cape-jkg')]).toEqual(['lift', 'bl-convergence', 'bl-convergence', null]);
  expect([convergenceLayer(true), convergenceLayer(false)]).toEqual(['bl-w', 'bl-convergence']);
});
