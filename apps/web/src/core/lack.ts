/** Why something is missing, in two words. */
import type { Reading } from '@av/feed';
import { NO_CALL, NO_SIGNAL, REASONS, type Call } from '@av/pilot';
import { NO_DATA } from '@av/sky';

export const isOffline = (of: Reading<unknown> | null): boolean => of?.state === 'blank' && of.why === 'offline';
/** The verdict where a forecast is missing. */
export const callWithout = (hasSignal: boolean): Call => (hasSignal ? NO_CALL : NO_SIGNAL);
/** Null for data that are there or loading. */
export const whyMissing = (of: Reading<unknown> | null): string | null => {
  if (of?.state !== 'blank') return null;
  return isOffline(of) ? REASONS.offline.name : NO_DATA;
};
