/** The doors to the real servers: the forecast API, the files the site ships beside its pages, and the height tiles. */
import type { LatLon } from '@av/pilot';
import type { Feed } from '../feed.ts';
import { insist } from '../insist.ts';
import { LOADING, unserved } from '../reading.ts';
import type { AirspaceOver } from './airspace/index.ts';
import { airAlong } from './along.ts';
import { Asks } from './asks.ts';
import { Clocks } from './clocks.ts';
import { cutBetween } from './cut.ts';
import { createGround, readPicture, type ReadHeights } from './ground.ts';
import { createLaunchHours } from './launches.ts';
import type { Maps } from './maps/index.ts';
import { createPlaces } from './places/index.ts';
import { createRenewal } from './renewal.ts';
import { createRuns } from './runs.ts';
import { createSeries } from './series.ts';
import { connectServer } from './server.ts';
import { createWeeks } from './weeks.ts';

interface LiveOptions {
  /** Where the forecast API answers. */
  readonly api: string;
  /** Where the site's own files lie: launches and airspace. Empty for the same address as the page. */
  readonly files?: string;
  /** The airspace release this build was deployed with; empty for none. */
  readonly airspace?: string;
  /** Address of a height tile. */
  readonly ground?: (z: number, x: number, y: number) => string;
  readonly readHeights?: ReadHeights;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** Gigabytes of memory the device reports. */
  readonly memory?: number;
}
export interface LiveFeed extends Feed {
  /** Settles once places know their own time zone. Until then the clock is the phone's own. */
  readonly zoned: Promise<void>;
  /** Called once a minute and when the phone wakes up: looks for newer runs from time to time. */
  renew(): void;
  dispose(): void;
}

const mapterhorn = (z: number, x: number, y: number): string => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`;

/** Doors no server answers yet. A new server takes its door out of this list. */
const UNSERVED = {
  landing: () => unserved('landings'),
  landings: () => unserved('landings'),
  lift: () => unserved('lifts'),
  areas: () => unserved('areas'),
  stations: () => unserved('live-wind'),
  observed: () => unserved('live-wind'),
  launchWeeks: () => unserved('launch-weeks')
} satisfies Partial<Feed>;

export function createLiveFeed({
  api: base,
  files = '',
  airspace: release = '',
  ground = mapterhorn,
  readHeights = readPicture,
  fetch: outside = globalThis.fetch.bind(globalThis),
  now = Date.now,
  memory = 4
}: LiveOptions): LiveFeed {
  const server = connectServer({ baseUrl: base, fetchImpl: outside, now, memory });
  const { api } = server;
  const asks = new Asks();
  const runs = createRuns(api, asks, now);
  const clocks = new Clocks(now);
  const clockOf = clocks.at.bind(clocks);
  const relief = createGround(asks, ground, readHeights, outside);
  const series = createSeries(api, asks);
  const weeks = createWeeks(series, runs, clockOf);
  const places = createPlaces({ asks, base: files, fetchImpl: outside, relief });

  /* the first draw needs none of this: all that reads map tiles, and the time zones of the world */
  let maps: Maps | null = null;
  let airspaceOver: AirspaceOver | null = null;
  void insist(async () => (await import('./late.ts')).createTileReaders).then(create => {
    ({ maps, airspaceOver } = create({
      maps: { api, asks, runs, clockOf, relief, source: server.tiles },
      airspace: { asks, base: files, release, fetchImpl: outside, relief }
    }));
    asks.tell();
  });
  const zoned = insist(async () => (await import('@av/client/timezone')).mapClockTimeZone).then(zoneOf => {
    clocks.know(zoneOf);
    asks.tell();
  });

  const launches = createLaunchHours(places, () => maps);
  const msAt = (place: LatLon, t: number): number => clockOf(place).ms(t);
  return {
    subscribe: listener => asks.subscribe(listener),
    retry: () => asks.retry(),
    get online() {
      return asks.online;
    },
    clock: clockOf,
    runs: runs.over,
    week: weeks.week,
    along: (points, choice) => airAlong(weeks, runs, points, choice),
    cut: (from, to, t, choice) => cutBetween({ asks, runs, maps, server: server.door, msAt }, from, to, t, choice),

    launches: places.launches,
    ...launches,
    spot: places.spot,
    find: places.find,
    finds: ['launch', 'town'],

    relief,
    field: (id, t, view, choice) => maps?.field(id, t, view, choice) ?? LOADING,
    wind: (height, t, view, choice) => maps?.wind(height, t, view, choice) ?? LOADING,
    lines: (id, t, view, choice) => maps?.lines(id, t, view, choice) ?? LOADING,
    airspace: view => airspaceOver?.(view) ?? LOADING,

    ...UNSERVED,
    zoned,
    renew: createRenewal({ now, renew: () => runs.renew(series.follow) }),
    dispose() {
      maps?.dispose();
      server.dispose();
    }
  };
}
