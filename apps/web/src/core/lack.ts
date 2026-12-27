/** Why something is missing, in two words. */
import type { Reading } from '@av/feed';
import { REASONS } from '@av/pilot';
import { NO_DATA } from '@av/sky';

export const isOffline = (of: Reading<unknown>): boolean => of.state === 'blank' && of.why === 'offline';
/** Null for data that are there or loading. */
export const whyMissing = (of: Reading<unknown> | null): string | null => {
  if (of?.state !== 'blank') return null;
  return isOffline(of) ? REASONS.offline.name : NO_DATA;
};
