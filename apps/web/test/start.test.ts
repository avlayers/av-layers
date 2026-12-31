/** A time zone may load on either side of the first draw. */
import { expect, it } from 'vitest';
import { blank, clockAt, LOADING } from '@av/feed';
import { xy } from '@av/pilot';
import { act, endScrub, msOf, remembered, S, scrubTo, setStartHour, startScrub, syncClock, timeOf } from '@av/state';
import { routeSpeedNow } from '@av/state/route';
import { readLink } from '@av/state/link';
import { follow } from '../src/places/follow.ts';
import { changed, DESKTOP, feed, go, open, resize, setLine, settle, use } from './app.ts';

const MORNING = Date.UTC(2026, 7, 13, 8);
const inUtah = (): void => use(changed({ clock: () => clockAt('America/Denver', MORNING) }));

async function storedUtah(): Promise<void> {
  await open();
  [S.map.x, S.map.y] = xy(40.46, -111.9);
  use(changed({ clock: () => ({ ...clockAt('Europe/Vienna', MORNING), lack: LOADING }) }));
  setStartHour(false);
  syncClock();
}

it('opens a saved view at local noon when the zones load after a retry', async () => {
  await storedUtah();
  use(changed({ clock: () => ({ ...clockAt('Europe/Vienna', MORNING), lack: blank('failed') }) }));
  syncClock();
  inUtah();
  syncClock();
  expect(S.t).toBe(13);
  // The next clock tick leaves that hour alone.
  use(changed({ clock: () => clockAt('America/Denver', Date.UTC(2026, 7, 13, 18)) }));
  syncClock();
  expect(S.t).toBe(13);
});

it.each([18, 13])('keeps a time picked on the bar, even a return to the initial hour (%i)', async hour => {
  await storedUtah();
  expect(S.t).toBe(13);
  startScrub();
  scrubTo(0, 18);
  scrubTo(0, hour);
  endScrub();
  inUtah();
  syncClock();
  // 05:00 falls before the first hour on the bar.
  expect(S.t).toBe(hour === 18 ? 10 : 6);
});

it.each([true, false])('opens a link without a time at the local hour (zones cached: %s)', async cached => {
  await open();
  const now = Date.UTC(2026, 7, 13, 11);
  [S.map.x, S.map.y] = xy(40.7, -74);
  use(changed({ clock: () => ({ ...clockAt('America/New_York', now), lack: LOADING }) }));
  setStartHour(false);
  follow(readLink('?lat=47.12&lon=11.33'));
  if (!cached) syncClock();
  use(changed({ clock: () => clockAt('Europe/Vienna', now) }));
  syncClock();
  expect(S.t).toBe(13);
});

it('honours a linked moment', async () => {
  await storedUtah();
  follow(readLink('?lat=40.46&lon=-111.9&t=2026-08-13T16:00Z'));
  inUtah();
  syncClock();
  expect(S.t).toBe(10);
});

it('opens tomorrow in Queenstown when the daylight there is over', async () => {
  await open();
  const now = Date.UTC(2026, 7, 13, 11);
  [S.map.x, S.map.y] = xy(-45.03, 168.66);
  use(changed({ clock: () => ({ ...clockAt('Europe/Vienna', now), lack: LOADING }) }));
  setStartHour(false);
  use(changed({ clock: () => clockAt('Pacific/Auckland', now) }));
  syncClock();
  expect(S.t).toBe(37);
});

it('keeps the first visit at noon on a bright morning', async () => {
  await open();
  const now = Date.UTC(2026, 7, 13, 16);
  [S.map.x, S.map.y] = xy(40.46, -111.9);
  use(changed({ clock: () => ({ ...clockAt('Europe/Vienna', now), lack: LOADING }) }));
  setStartHour(true);
  use(changed({ clock: () => clockAt('America/Denver', now) }));
  syncClock();
  expect(S.t).toBe(13);
});

it.each([true, false])('keeps the local default through the winter hours of a site link (cached: %s)', async cached => {
  await open();
  const now = Date.UTC(2026, 11, 13, 8);
  [S.map.x, S.map.y] = xy(40.46, -111.9);
  use(changed({ clock: () => ({ ...clockAt('Europe/Vienna', now), lack: LOADING }) }));
  setStartHour(false);
  follow(readLink('?site=40.46,-111.9'));
  if (!cached) syncClock();
  use(changed({ clock: () => clockAt('America/Denver', now) }));
  syncClock();
  expect(S.t).toBe(13);
});

it('corrects the restored default if a scrub is cancelled after the zones load', async () => {
  await open();
  const now = Date.UTC(2026, 7, 13, 11);
  [S.map.x, S.map.y] = xy(40.7, -74);
  use(changed({ clock: () => ({ ...clockAt('America/New_York', now), lack: LOADING }) }));
  setStartHour(false);
  follow(readLink('?lat=47.12&lon=11.33'));
  syncClock();
  const cancel = remembered();
  startScrub();
  scrubTo(0, 18);
  use(changed({ clock: () => clockAt('Europe/Vienna', now) }));
  syncClock();
  cancel();
  endScrub();
  syncClock();
  expect(S.t).toBe(13);
});

it.each([false, true])('keeps the highlighted day picked on the board (over a route: %s)', async overRoute => {
  if (overRoute) resize(DESKTOP);
  await open('open:elfer', 'save', ...(overRoute ? (['route'] as const) : []), 'board');
  if (overRoute) expect(S.pane).toBe('route');
  const now = Date.UTC(2026, 7, 13, 19);
  use(changed({ clock: () => ({ ...clockAt('Europe/Vienna', now), lack: LOADING }) }));
  setStartHour(false);
  expect(S.t).toBe(37);
  act('cell:elfer,1');
  expect(S.pane).toBe('launch');
  use(changed({ clock: () => clockAt('America/Denver', now) }));
  syncClock();
  expect(S.t).toBeGreaterThanOrEqual(24);
});

it('keeps the local default for a glide opened from a loading route and for the route below', async () => {
  await storedUtah();
  const start = xy(40.46, -111.9);
  use(changed({ clock: () => ({ ...clockAt('Europe/Vienna', MORNING), lack: LOADING }), along: () => LOADING }));
  await go(setLine(start, xy(40.5, -111.95)), 'route-pick:0', 'route-glide');
  expect(S.pane).toBe('glide');
  inUtah();
  syncClock();
  expect([S.t, timeOf('route')]).toEqual([13, 13]);
  await go('back');
  expect([S.pane, S.t]).toEqual(['route', 13]);
});

it('restores the first XC departure after the clock resolves under a second task', async () => {
  const noon = feed.clock({ lat: 47.12, lon: 11.33 }).ms(13);
  use(changed({ clock: () => ({ ...clockAt('America/New_York', noon), lack: LOADING }) }));
  await open('route', 'route-page:xc', 'route-xc:fai');
  const departure = S.route.scheduledStartMs;
  expect(departure).not.toBeNull();
  await go('route-page:xc', 'route-xc:oar');
  expect(S.route.suggestedMode).toBe('oar');
  use(feed);
  await settle();
  await go('route-undo');
  expect([S.route.suggestedMode, msOf(S.t)]).toEqual(['fai', departure]);
  expect(routeSpeedNow().schedule).not.toBeNull();
});

it('restores the provisional start rule on undo of the first XC task', async () => {
  await storedUtah();
  await go(setLine(xy(40.46, -111.9), xy(40.5, -111.95)), 'route-xc:fai');
  expect(S.route.suggestedMode).toBe('fai');
  inUtah();
  await settle();
  await go('route-undo');
  expect([S.route.suggestedMode, S.t]).toEqual([null, 13]);
});
