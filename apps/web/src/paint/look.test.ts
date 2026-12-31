import { expect, it } from 'vitest';
import { landNames, plainLand } from '@av/tokens';
import { THEMES } from '../core/design.ts';
import { S } from '../core/state.ts';

it('has a style for every theme, and starts with the plain one', () => {
  expect(new Set(THEMES)).toEqual(new Set(landNames));
  expect(S.theme).toBe(plainLand);
});
