/** The place and the hour that the app shows at the start, without a link. */
import { xy } from '@av/pilot';
import { homeOf } from '@av/versions/homes';
import { solarPosition } from '@av/solar';
import { msOf, nowT, syncClock } from './clock.ts';
import { scaleOfZoom } from './link/index.ts';
import { middle, S } from './state.ts';
import { dayOf, heldToDay, hourOf, noonOf } from './time.ts';

/** Tomorrow is shown if less daylight is left than this, h; more on a first visit. */
const LIGHT_LEFT = { first: 2.5, later: 0.5 };
/** Zoom over the home region of the time zone, and without one. */
const ZOOM = { home: 9, world: 3 };

/** `behind` is the difference to UTC, min. It gives the longitude for time zones without a home region. */
export function firstPlace(
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  behind = new Date().getTimezoneOffset()
): void {
  const home = homeOf(zone);
  [S.map.x, S.map.y] = home ? xy(home.lat, home.lon) : xy(25, -behind / 4);
  S.map.k = scaleOfZoom(home ? ZOOM.home : ZOOM.world);
}
/** The current hour, or noon of the day ahead while it is dark. A first visit in the morning also starts at noon. */
export function startHour(first: boolean): number {
  syncClock();
  const now = nowT();
  const { lat, lon } = middle();
  const isLight = (t: number): boolean => solarPosition(lat, lon, msOf(t)).isDaylight;
  const noon = noonOf(dayOf(now));
  if (now > noon && !isLight(now + LIGHT_LEFT[first ? 'first' : 'later'])) return noon + 24;
  if (now < noon && (first || !isLight(now))) return noon;
  return dayOf(now) * 24 + heldToDay(Math.floor(hourOf(now)));
}
