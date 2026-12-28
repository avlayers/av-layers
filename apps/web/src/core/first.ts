/** The place and the hour that the app shows at the start, without a link. */
import { xy } from '@av/pilot';
import { homeOf } from '@av/versions/homes';
import { solarPosition } from '@av/solar';
import { msOf, nowT, syncClock } from './clock.ts';
import { scaleOfZoom } from './link/index.ts';
import { middle, S } from './state.ts';
import { dayOf, noonOf, wholeHour } from './time.ts';

/** `behind` is the difference to UTC, min. It gives the longitude for time zones without a home region. */
export function firstPlace(zone: string, behind = new Date().getTimezoneOffset()): void {
  const home = homeOf(zone);
  [S.map.x, S.map.y] = home ? xy(home.lat, home.lon) : xy(25, -behind / 4);
  S.map.k = scaleOfZoom(home ? 9 : 3);
}
/** The current hour, or noon of the day ahead while it is dark. A first visit in the morning also starts at noon. */
export function startHour(first: boolean): number {
  syncClock();
  const now = nowT();
  const { lat, lon } = middle();
  const isLight = (t: number): boolean => solarPosition(lat, lon, msOf(t)).isDaylight;
  const noon = noonOf(dayOf(now));
  // A first visit needs more daylight left to open on today.
  const daylightNeeded = first ? 2.5 : 0.5;
  if (now > noon && !isLight(now + daylightNeeded)) return noon + 24;
  if (now < noon && (first || !isLight(now))) return noon;
  return wholeHour(Math.floor(now));
}
