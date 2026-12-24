/** The doors to the real servers: the forecast API, the files the site ships beside its pages, and the height tiles. */
import {
  ApiClient,
  createForecastRequestScheduler,
  createPreparationBudget,
  WindDataCache,
  type ForecastRequestSpec
} from '@av/client';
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

const MB = 1024 * 1024;
const MOST_REQUESTS = 24;
/** Requests that are kept free for what is on the screen. */
const RESERVED = 4;
const WIND_CACHE = { bytes: 24 * MB, entries: 512 };
/** Map data held at once, by the memory of the device in gigabytes. */
function budgetFor(memory: number): number {
  if (memory <= 2) return 64 * MB;
  return memory <= 4 ? 112 * MB : 160 * MB;
}
const mapterhorn = (z: number, x: number, y: number): string => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`;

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
  const budget = createPreparationBudget(budgetFor(memory), { foregroundReserveBytes: 24 * MB });
  const requests = createForecastRequestScheduler({
    fetchImpl: outside,
    budget,
    maxActive: MOST_REQUESTS,
    maxInFlightBytes: MOST_REQUESTS * MB,
    maxBackgroundActive: MOST_REQUESTS - RESERVED,
    maxBackgroundBytes: (MOST_REQUESTS - RESERVED) * MB
  });
  const api = new ApiClient({ baseUrl: base, fetchImpl: requests.fetch, budget, now });
  const cache = new WindDataCache(WIND_CACHE.bytes, WIND_CACHE.entries, budget);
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
  void insist(() => import('./late.ts')).then(({ createAirspace, createMaps }) => {
    const source = {
      baseUrl: base,
      cache,
      budget,
      fetchImpl: requests.fetch,
      request: (spec: ForecastRequestSpec) => requests.request(spec),
      coalesceSpans: true
    };
    maps = createMaps({ api, asks, runs, clockOf, relief, source });
    airspaceOver = createAirspace({ asks, base: files, release, fetchImpl: outside, relief });
    asks.tell();
  });
  const zoned = insist(() => import('@av/client/timezone')).then(({ mapClockTimeZone }) => {
    clocks.know(mapClockTimeZone);
    asks.tell();
  });

  const launches = createLaunchHours(places, () => maps);
  const server = { baseUrl: base, fetchImpl: requests.fetch, now };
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
    cut: (from, to, t, choice) =>
      cutBetween({ asks, runs, maps, server, msAt: (place, at) => clockOf(place).ms(at) }, from, to, t, choice),

    launches: places.launches,
    ...launches,
    spot: places.spot,
    landing: () => unserved('landings'),
    landings: () => unserved('landings'),
    lift: () => unserved('lifts'),
    find: places.find,
    finds: ['launch', 'town'],

    relief,
    field: (id, t, view, choice) => maps?.field(id, t, view, choice) ?? LOADING,
    wind: (height, t, view, choice) => maps?.wind(height, t, view, choice) ?? LOADING,
    lines: (id, t, view, choice) => maps?.lines(id, t, view, choice) ?? LOADING,
    airspace: view => airspaceOver?.(view) ?? LOADING,

    areas: () => unserved('areas'),
    stations: () => unserved('live-wind'),
    observed: () => unserved('live-wind'),
    launchWeeks: () => unserved('launch-weeks'),
    zoned,
    renew: createRenewal({ now, renew: () => runs.renew(series.follow) }),
    dispose() {
      maps?.dispose();
      requests.dispose();
      cache.clear();
    }
  };
}
