/** The feed until the live one has loaded: every answer is "loading", and the clock is the one of the device. */
import { deviceClock } from './clock.ts';
import type { Feed } from './feed.ts';
import { LOADING } from './reading.ts';

const wait = () => LOADING;
/** Of a feed that loads nothing: draws and reads ahead are plain reads. */
export const LOADS_NOTHING: Pick<Feed, 'beginDraw' | 'endDraw' | 'ahead' | 'aheadLost' | 'canCompare' | 'canPrime'> = {
  beginDraw() {},
  endDraw() {},
  ahead: read => read(),
  canCompare: true,
  canPrime: true,
  aheadLost: { any: 0, room: 0 }
};
export const waitingFeed = (): Feed => ({
  subscribe: () => () => {},
  ...LOADS_NOTHING,
  retry() {},
  online: true,
  savesAreas: false,
  clock: () => deviceClock(Date.now(), LOADING),
  runs: wait,
  week: wait,
  day: wait,
  along: wait,
  cut: wait,
  launches: wait,
  launchHours: wait,
  launchWeek: wait,
  hoursAt: wait,
  spot: wait,
  find: wait,
  finds: ['launch'],
  relief: wait,
  field: wait,
  xc: wait,
  xcRoutes: wait,
  wind: wait,
  winds: wait,
  lines: wait,
  airspace: wait,
  layerLack: wait,
  areas: wait
});
