/** The country below a glide or a route: its ground, and the forecast over it. */
import type { Along } from '@av/feed';
import { airOver, latLon, type Country, type Pos, type Relief } from '@av/pilot';
import type { Hour } from '@av/air';
import { msOf } from './clock.ts';
import { weatherTime } from './time.ts';

/** The forecast over a place at any time. */
export const hourOver = (air: Along, at: Pos, t: number): Hour | null | undefined => air.at(at, msOf(weatherTime(t)));

interface KnownCountry extends Country {
  /** Whether a part of the forecast that was read so far is still loading. */
  isLoading(): boolean;
}
export function countryOf(relief: Relief, air: Along) {
  let isLoading = false;
  return {
    groundAt: at => relief.at(...at),
    airAt(at, t) {
      const hour = hourOver(air, at, t);
      isLoading ||= hour === undefined;
      return hour ? airOver(hour, latLon(at), msOf(t)) : null;
    },
    isLoading: () => isLoading
  } satisfies KnownCountry;
}
