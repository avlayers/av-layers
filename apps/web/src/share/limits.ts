/** Whose limits: one of the four kinds of pilots, or the pilot's own. */
import { PILOTS, type PilotId } from '@av/pilot';
import { S } from '../core/state.ts';

const NAMES: Readonly<Record<PilotId, string>> = { student: 'student', tandem: 'tandem', local: 'local', xc: 'XC' };
const LIMITS = ['wind', 'gust', 'land', 'climb', 'gap'] as const;
export function limitsName(): string {
  const kind = PILOTS[S.pilot];
  const isKind = LIMITS.every(limit => Math.abs(kind[limit] - S.limits[limit]) < 0.01);
  return isKind ? NAMES[S.pilot] : 'own';
}
