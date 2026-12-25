/** What the screens look at until the real feed is here: every door says "loading", and the clock is the phone's own. */
import { clockAt } from './clock.ts';
import type { Feed } from './feed.ts';
import { LOADING } from './reading.ts';

const wait = () => LOADING;
export const waitingFeed = (now: () => number = Date.now): Feed => ({
  subscribe: () => () => {},
  retry() {},
  online: true,
  clock: () => clockAt(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', now()),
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
  lines: wait,
  airspace: wait,
  areas: wait,
  stations: wait,
  observed: wait,
  launchWeeks: wait
});
