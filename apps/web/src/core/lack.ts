/** Why something is missing: a sign, and the word for it. */
import type { Reading } from '@av/feed';
import { NO_CALL, NO_SIGNAL, REASONS, type Call } from '@av/pilot';
import { NO_DATA } from '@av/air';
import type { IconName } from '@av/tokens/icons';

export const isOffline = (of: Reading<unknown> | null): boolean => of?.state === 'blank' && of.why === 'offline';
/** The verdict where a forecast is missing. */
export const callWithout = (hasSignal: boolean): Call => (hasSignal ? NO_CALL : NO_SIGNAL);
export interface Lack {
  readonly icon: IconName;
  readonly name: string;
}
/** The data have loaded, and there is nothing. */
export const NOTHING_THERE: Lack = { icon: 'help', name: NO_DATA };
/** Null for data that are there or loading. */
export const whyMissing = (of: Reading<unknown> | null): Lack | null => {
  if (of?.state !== 'blank') return null;
  if (of.preparing) return { icon: 'clock', name: 'Preparing XC' };
  return isOffline(of) ? REASONS.offline : NOTHING_THERE;
};
