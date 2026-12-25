/** The limits of the pilot, for values as they are displayed. */
import type { Limits } from '@av/pilot';
import { format } from './format.ts';
import { S } from './state.ts';

let current: { readonly of: Limits; readonly limits: Limits } | null = null;
export function limitsNow(): Limits {
  const { steps } = format();
  if (current?.of !== S.limits || current.limits.steps !== steps)
    current = { of: S.limits, limits: { ...S.limits, steps } };
  return current.limits;
}
/** The limits as part of a cache key. */
export const limitsKey = (): string => {
  const { wind, gust, land, climb, gap, steps } = limitsNow();
  return [wind, gust, land, climb, gap, steps?.wind, steps?.climb].join();
};
