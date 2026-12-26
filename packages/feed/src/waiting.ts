/** The feed until the live one has loaded: every answer is "loading", and the clock is the one of the device. */
import { deviceClock } from './clock.ts';
import type { Feed } from './feed.ts';
import { LOADING } from './reading.ts';

const wait = () => LOADING;
export const waitingFeed = (now: () => number = Date.now): Feed => ({
  subscribe: () => () => {},
  beginDraw() {},
  retry() {},
  online: true,
  clock: () => deviceClock(now(), LOADING),
  runs: wait,
  week: wait,
  along: wait,
  cut: wait,
  launches: wait,
  launchHours: wait,
  hoursAt: wait,
  spot: wait,
  landing: wait,
  landings: wait,
  lift: wait,
  find: wait,
  finds: ['launch'],
  relief: wait,
  field: wait,
  wind: wait,
  winds: wait,
  lines: wait,
  airspace: wait,
  areas: wait,
  stations: wait,
  observed: wait,
  launchWeeks: wait
});
