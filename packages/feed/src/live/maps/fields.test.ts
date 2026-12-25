import { expect, it } from 'vitest';
import { FIELD_ENCODINGS } from '@av/contracts/wind-data';
import { RECIPES } from './fields.ts';

it('every field of the map is read from a layer that has tiles', () => {
  const layers = Object.values(RECIPES).map(({ layer }) => layer);
  expect(layers.filter(layer => !FIELD_ENCODINGS[layer])).toEqual([]);
});
