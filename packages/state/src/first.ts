/** The place and the hour that the app shows at the start, without a link. */
import type { Clock } from '@av/feed';
import { xy } from '@av/pilot';
import { homeOf } from '@av/versions/homes';
import { solarPosition } from '@av/solar';
import { scaleOfZoom } from './link/index.ts';
import { clockPlace, S } from './state.ts';
import { dayOf, noonOf, wholeHour } from './time.ts';

/** `behind` is the difference to UTC, min. It gives the longitude for time zones without a home region. */
export function firstPlace(zone: string, behind = new Date().getTimezoneOffset()): void {
  const home = homeOf(zone);
  [S.map.x, S.map.y] = home ? xy(home.lat, home.lon) : xy(25, -behind / 4);
  S.map.k = scaleOfZoom(home ? 9 : 3);
}
/** The current hour, or noon of the day ahead while it is dark. A first visit in the morning also starts at noon. */
export function startHour({ now, ms }: Clock, first: boolean): number {
  const { lat, lon } = clockPlace();
  const isLight = (t: number): boolean => solarPosition(lat, lon, ms(t)).isDaylight;
  const noon = noonOf(dayOf(now));
  // A first visit needs more daylight left to open on today.
  const daylightNeeded = first ? 2.5 : 0.5;
  if (now > noon && !isLight(now + daylightNeeded)) return noon + 24;
  if (now < noon && (first || !isLight(now))) return noon;
  return wholeHour(Math.floor(now));
}
