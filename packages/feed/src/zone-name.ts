/** The short name of a time zone where another zone's clock differs. Only the pickup page reads it, so it stays out of the first file. */
import type { Clock } from './clock.ts';
import { aheadOf } from './zone.ts';

const names = new Map<string, Intl.DateTimeFormat>();
/** The short name of `clock`'s zone at `ms`, such as `EDT` or `GMT+1`, if `other` is then at another UTC offset; '' if not or while either is unknown. */
export function zoneNameBeside(clock: Clock, other: Clock, ms: number): string {
  if (clock.lack || other.lack || aheadOf(ms, clock.zone) === aheadOf(ms, other.zone)) return '';
  let format = names.get(clock.zone);
  if (!format)
    names.set(clock.zone, (format = new Intl.DateTimeFormat('en-US', { timeZone: clock.zone, timeZoneName: 'short' })));
  return format.formatToParts(ms).find(({ type }) => type === 'timeZoneName')?.value ?? '';
}
