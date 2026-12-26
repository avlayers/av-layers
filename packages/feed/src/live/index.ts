/** The feed with live data: the forecast API, the files of the site, and the height tiles. */
import type { Feed } from '../feed.ts';
import { LOADING, unserved } from '../reading.ts';
import { loadWithRetry } from '../retry.ts';
import { HEIGHT_TILES } from '../terrain.ts';
import type { AirspaceOver } from './airspace/index.ts';
import { createAlong } from './along/index.ts';
import { createPacks } from './along/packs.ts';
import { Clocks } from './clocks.ts';
import { sectionBetween } from './cut.ts';
import { createGround, readPicture, type ReadHeights } from './ground.ts';
import { createLaunchHours } from './launches.ts';
import type { Maps } from './maps/index.ts';
import { connectNetwork } from './network.ts';
import { createPlaces } from './places/index.ts';
import { createRenewal } from './renewal.ts';
import { RequestCache } from './requests.ts';
import { createRuns } from './runs/index.ts';
import { createSeries } from './series.ts';
import { connectServer } from './server.ts';
import { withStallTimeout } from './timeout.ts';
import { createWeeks } from './weeks.ts';

interface LiveOptions {
  /** Address of the forecast API. */
  readonly api: string;
  /** Address of the files of the site: launches and airspace. Empty for the address of the page. */
  readonly files?: string;
  /** The airspace release of this build; empty for none. */
  readonly airspace?: string;
  /** Address of a height tile. */
  readonly ground?: (z: number, x: number, y: number) => string;
  readonly readHeights?: ReadHeights;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** Memory of the device, GB. */
  readonly memory?: number;
}
export interface LiveFeed extends Feed {
  /** Resolves once the time zones have loaded. Until then all places have the time zone of the device. */
  readonly zoned: Promise<void>;
  /** Called once a minute and when the device wakes up. Looks for newer runs at intervals. */
  renew(): void;
  dispose(): void;
}

const heightTile = (z: number, x: number, y: number): string =>
  HEIGHT_TILES.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

/** Data that no server supplies yet. A new server replaces its row here. */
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
  ground = heightTile,
  readHeights = readPicture,
  fetch: fetchImpl = globalThis.fetch.bind(globalThis),
  now = Date.now,
  memory = 4
}: LiveOptions): LiveFeed {
  const network = connectNetwork({ fetchImpl, api: base, onChange: () => requests.notify() });
  const server = connectServer({ baseUrl: base, fetchImpl: network.fetch, now, memory });
  const { api } = server;
  const requests = new RequestCache(network.isOnline);
  const runs = createRuns(api, requests, now, network);
  const clocks = new Clocks(now);
  const clockOf = clocks.at.bind(clocks);
  const fetchFile = withStallTimeout(network.fetch);
  const relief = createGround(requests, ground, readHeights, fetchFile);
  const series = createSeries(api, requests, runs.leaveOut);
  const weeks = createWeeks(series, runs, clockOf);
  const along = createAlong({ weeks, runs, packs: createPacks(api, requests), clockOf });
  const places = createPlaces({ requests, base: files, fetchImpl: fetchFile, relief });

  /* the first draw does not need the code for map tiles and the time zones */
  let maps: Maps | null = null;
  let airspaceOver: AirspaceOver | null = null;
  void loadWithRetry(async () => (await import('./tilereaders.ts')).createTileReaders).then(create => {
    ({ maps, airspaceOver } = create({
      maps: { api, requests, runs, clockOf, source: server.tiles, missedTiles: network.missedTiles, fetchFile },
      airspace: { requests, base: files, release, fetchImpl: fetchFile }
    }));
    requests.notify();
  });
  const zoned = loadWithRetry(
    async () => (await import('@av/client/timezone')).mapClockTimeZone,
    () => {
      clocks.miss();
      requests.notify();
    }
  ).then(zoneOf => {
    clocks.know(zoneOf);
    requests.notify();
  });

  const launches = createLaunchHours(places, () => maps);
  const renewal = createRenewal({ now, renew: runs.renew });
  return {
    subscribe: listener => requests.subscribe(listener),
    retry() {
      network.tryAgain();
      requests.retry();
      renewal.renewNow();
    },
    get online() {
      return network.isOnline();
    },
    clock: clockOf,
    runs: runs.over,
    week: weeks.week,
    along,
    cut: (from, to, ms, choice) =>
      sectionBetween({ requests, runs, maps, server: server.source }, from, to, ms, choice),

    launches: places.launches,
    ...launches,
    spot: places.spot,
    find: places.find,
    finds: ['launch', 'town'],

    relief,
    field: (id, ms, view, choice, step) => maps?.field(id, ms, view, choice, step) ?? LOADING,
    wind: (height, ms, view, choice) => maps?.wind(height, ms, view, choice) ?? LOADING,
    winds: (ms, view, choice) => maps?.winds(ms, view, choice) ?? LOADING,
    lines: (id, ms, view, choice) => maps?.lines(id, ms, view, choice) ?? LOADING,
    airspace: view => airspaceOver?.(view) ?? LOADING,

    ...UNSERVED,
    zoned,
    renew: renewal.renewIfDue,
    dispose() {
      maps?.dispose();
      server.dispose();
    }
  };
}
