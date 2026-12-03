import { expect, it } from 'vitest';
import { DEFAULT_OVERLAYS, overlaysOf, parseStoredFields, rowField } from './field-overlays';

it('reads stored sets flag by flag over the defaults, and drops anything malformed', () => {
  expect(parseStoredFields(JSON.stringify({ sets: { lift: { wind: false }, 'bl-convergence': { ascentOnly: true }, 'thermal-velocity': { ascentOnly: true }, bogus: {} }, last: 'star-rating' }))).toEqual({
    sets: {
      lift: { ...DEFAULT_OVERLAYS.lift, wind: false },
      'bl-convergence': { ...DEFAULT_OVERLAYS['bl-convergence'], ascentOnly: true },
      'thermal-velocity': DEFAULT_OVERLAYS['thermal-velocity']
    },
    last: 'star-rating'
  });
  for (const text of [null, '', '{', '"x"', JSON.stringify({ sets: 3, last: 'nope' })]) expect(parseStoredFields(text)).toEqual({ sets: {}, last: null });
});

it('names the row Field of a drawn layer and keeps ascent only for Convergence', () => {
  expect([rowField(null), rowField('bl-convergence'), rowField('bl-w'), rowField('cape-jkg')]).toEqual(['lift', 'bl-convergence', 'bl-convergence', null]);
  const intent = { windVisible: true, cloudsVisible: false, rainVisible: true, isobarsVisible: false, convergenceLinesVisible: true, ascentOnly: true };
  expect(overlaysOf(intent, 'lift').ascentOnly).toBe(false);
  expect(overlaysOf(intent, 'bl-convergence').ascentOnly).toBe(true);
});
