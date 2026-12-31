/** Links and stored settings accept the same names. Each reader supplies its own fallback. */
import { XC_POLARS_LIST } from '@av/feed';
import { UNITS } from '@av/pilot';
import { landNames } from '@av/tokens';
import { XC_SHAPES, XC_WINDOWS } from './state.ts';

export const oneOf =
  <T extends string>(known: readonly T[]) =>
  <F extends T | null | undefined>(value: unknown, fallback: F): T | F =>
    known.find(one => one === value) ?? fallback;

export const landFrom = oneOf(landNames);
export const windUnit = oneOf(UNITS.wind);
export const xcPolar = oneOf(XC_POLARS_LIST);
export const xcShape = oneOf(XC_SHAPES);
export const xcWindow = oneOf(XC_WINDOWS);
