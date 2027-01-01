/**
 * The short name of a time zone where another zone's clock differs. `@av/client` has `shortTimeZoneNameAt` in a file that also holds the
 * model options; this one loads only with the pickup page, which reads it.
 */
import type { Clock } from './clock.ts';
import { aheadOf } from './zone.ts';

const names = new Map<string, Intl.DateTimeFormat | null>();
function nameFormat(zone: string): Intl.DateTimeFormat | null {
  if (!names.has(zone)) {
    let format: Intl.DateTimeFormat | null = null;
    try {
      format = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' });
    } catch {
      /* a name this device does not know has no label */
    }
    names.set(zone, format);
  }
  return names.get(zone)!;
}
/** The short name of `clock`'s zone at `ms`, such as `EDT` or `GMT+1`, if `other` is then at another UTC offset; '' if not or while either is unknown. */
export function zoneNameBeside(clock: Clock, other: Clock, ms: number): string {
  if (clock.lack || other.lack || aheadOf(ms, clock.zone) === aheadOf(ms, other.zone)) return '';
  return (
    nameFormat(clock.zone)
      ?.formatToParts(ms)
      .find(({ type }) => type === 'timeZoneName')?.value ?? ''
  );
}
