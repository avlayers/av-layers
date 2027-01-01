import { DAY_MS, HOUR_MS, MINUTE_MS } from '@av/contracts/time';

export const JUST_NOW_MS = MINUTE_MS;

/** Age of a stored forecast or location, in whole minutes, hours or days. */
export function agoText(atMs: number, nowMs: number): string {
  const age = nowMs - atMs;
  if (age < JUST_NOW_MS) return 'just now';
  if (age < HOUR_MS) return `${Math.floor(age / MINUTE_MS)} min ago`;
  if (age < 2 * DAY_MS) return `${Math.floor(age / HOUR_MS)} h ago`;
  return `${Math.floor(age / DAY_MS)} d ago`;
}
