/** Whose limits: one of the four kinds of pilots, or the pilot's own. */
import { PILOTS } from '@av/pilot';
import { S } from '../core/state.ts';
import { KINDS } from '../parts/pilots.ts';

const LIMITS = ['wind', 'gust', 'land', 'climb', 'gap'] as const;
export function limitsName(): string {
  const kind = PILOTS[S.pilot];
  const isKind = LIMITS.every(limit => Math.abs(kind[limit] - S.limits[limit]) < 0.01);
  return isKind ? KINDS[S.pilot].word : 'own';
}
