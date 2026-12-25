/** What an open without a link shows: where the pilot last was, or on a first visit where he may fly, at an hour that is worth a look. */
import { homeOf, xy } from '@av/pilot';
import { solarPosition } from '@av/solar';
import { scaleOfZoom } from './link/index.ts';
import { S } from './state.ts';
import { dayOf, heldToDay, hourOf, noonOf } from './time.ts';
import { middle, msOf, nowT } from './world.ts';

/** Less light than this, h, and today is over: for somebody who comes back, and for a first look. */
const LIGHT = 0.5;
const FIRST_LIGHT = 2.5;
/** How close the map comes over a known area, and far enough off to find your own elsewhere. */
const NEAR = 9;
const FAR = 3;

export function firstPlace(
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  behind = new Date().getTimezoneOffset()
): void {
  const home = homeOf(zone);
  [S.map.x, S.map.y] = home ? xy(home.lat, home.lon) : xy(25, -behind / 4);
  S.map.k = scaleOfZoom(home ? NEAR : FAR);
}
/** Now. A first visit in the morning sees the middle of the day, and when the light goes everybody sees tomorrow. */
export function firstHour(first: boolean): number {
  const now = nowT();
  const { lat, lon } = middle();
  const noon = noonOf(dayOf(now));
  if (now > noon && !solarPosition(lat, lon, msOf(now + (first ? FIRST_LIGHT : LIGHT))).isDaylight) return noon + 24;
  return first && now < noon ? noon : dayOf(now) * 24 + heldToDay(Math.floor(hourOf(now)));
}
