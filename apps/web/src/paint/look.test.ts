import { expect, it } from 'vitest';
import { S, THEMES } from '@av/state';
import { landNames, plainLand } from '@av/tokens';

it('has a style for every theme, and starts with the plain one', () => {
  expect(new Set(THEMES)).toEqual(new Set(landNames));
  expect(S.theme).toBe(plainLand);
});
