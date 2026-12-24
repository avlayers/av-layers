/** The doors to the real servers: the forecast API, the files the site ships beside its pages, and the height tiles. */
import {
  ApiClient,
  createForecastRequestScheduler,
  createPreparationBudget,
  WindDataCache,
  type ForecastRequestSpec
} from '@av/client';
import { distance, isBare, latLon, xy, type LatLon, type Pos } from '@av/pilot';
import type { Hour } from '@av/sky';
import { clockAt, type Clock } from '../clock.ts';
import { insist } from '../insist.ts';
import type { AirColumn, Choice, Feed, Standing } from '../feed.ts';
import { known, LOADING, mapReading, ready, unserved, type Reading } from '../reading.ts';
import { createAsks } from './asks.ts';
import { createGround, readPicture, type ReadHeights } from './ground.ts';
import type { AirspaceOver } from './airspaces.ts';
import type { Maps } from './maps.ts';
import { createOnce } from './once.ts';
import { createPlaces } from './places.ts';
import { createRuns } from './runs.ts';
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
/** How often a new run is looked for, and how soon after a failure, ms. */
const NEWER_MS = 5 * 60_000;
const AGAIN_MS = 60_000;
/** Models this fine or finer can hold a mountain wave, km. */
const WAVE_KM = 3.5;
const COLUMNS = 48;
const mapterhorn = (z: number, x: number, y: number): string => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`;

export function createLiveFeed({
  api: base,
  files = '',
  airspace = '',
  ground = mapterhorn,
  readHeights = readPicture,
  fetch: outside = globalThis.fetch.bind(globalThis),
  now = Date.now,
  memory = 4
}: LiveOptions): LiveFeed {
  const budget = createPreparationBudget((memory <= 2 ? 64 : memory <= 4 ? 112 : 160) * MB, {
    foregroundReserveBytes: 24 * MB
  });
  const requests = createForecastRequestScheduler({
    fetchImpl: outside,
    budget,
    maxActive: MOST_REQUESTS,
    maxInFlightBytes: MOST_REQUESTS * MB,
    maxBackgroundActive: MOST_REQUESTS - 4,
    maxBackgroundBytes: (MOST_REQUESTS - 4) * MB
  });
  const api = new ApiClient({ baseUrl: base, fetchImpl: requests.fetch, budget, now });
  const cache = new WindDataCache(24 * MB, 512, budget);
  const asks = createAsks();
  const runs = createRuns(api, asks, now);
  const relief = createGround(asks, ground, readHeights, outside);

  /* one clock for places in the same zone, new every minute */
  const zones = new Map<string, string>();
  const clocks = new Map<string, { readonly minute: number; readonly clock: Clock }>();
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let zoneOf: ((lat: number, lon: number) => string) | null = null;
  const clock = ({ lat, lon }: LatLon): Clock => {
    const spot = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    const minute = Math.floor(now() / 60_000);
    let zone = zoneOf ? zones.get(spot) : own;
    if (!zone) {
      if (zones.size > 500) zones.clear();
      zones.set(spot, (zone = zoneOf!(lat, lon)));
    }
    let held = clocks.get(zone);
    if (held?.minute !== minute) clocks.set(zone, (held = { minute, clock: clockAt(zone, now()) }));
    return held.clock;
  };

  const weeks = createWeeks(api, asks, runs, clock);
  const places = createPlaces({ asks, base: files, fetchImpl: outside, relief });
  /* the first draw needs none of this: the time zones of the world, and all that reads map tiles */
  const zoned = insist(async () => (await import('@av/client/timezone')).mapClockTimeZone).then(found => {
    zoneOf = found;
    asks.tell();
  });
  let maps: Maps | null = null;
  let zonesOver: AirspaceOver | null = null;
  void insist(async () => {
    const { createAirspace, createMaps } = await import('./late.ts');
    return { createAirspace, createMaps };
  }).then(({ createAirspace, createMaps }) => {
    maps = createMaps({
      api,
      asks,
      runs,
      clockOf: clock,
      relief,
      source: {
        baseUrl: base,
        cache,
        budget,
        fetchImpl: requests.fetch,
        request: (spec: ForecastRequestSpec) => requests.request(spec),
        coalesceSpans: true
      }
    });
    zonesOver = createAirspace({ asks, base: files, release: airspace, fetchImpl: outside, relief });
    asks.tell();
  });

  let next = now() + NEWER_MS;
  let renewing = false;

  /* the same map for the same launches and hour, so a mark keeps its judgement between two frames */
  const once = createOnce();
  const lists = new Map<string, readonly Standing[]>();
  /** The hour at one of `all` places out of the map's own tiles. Places that lie together under one run share a read. */
  const hourAt = (place: Standing, all: readonly Standing[], t: number, choice: Choice): Reading<Hour | null> => {
    const [x, y] = squareOf(place);
    const beside = all.filter(other => {
      const [a, b] = squareOf(other);
      return a === x && b === y;
    });
    const read =
      maps?.hours([x * GROUP + 1, y * GROUP + 1, (x + 1) * GROUP - 1, (y + 1) * GROUP - 1], t, choice, beside, place) ??
      LOADING;
    const hour = mapReading(read, at => at(place));
    return hour.state === 'ready' ? (hour.value === undefined ? LOADING : ready(hour.value)) : hour;
  };

  return {
    subscribe: asks.subscribe,
    retry: asks.retry,
    get online() {
      return asks.online;
    },
    clock,
    runs: runs.over,
    week: weeks.week,
    along: weeks.along,
    cut(from: Pos, to: Pos, t: number, choice: Choice): Reading<readonly AirColumn[]> {
      const metres = distance(from, to);
      const chain = runs.chain(latLon(from), choice);
      if (chain.state !== 'ready') return chain;
      const run = chain.value.find(({ gridKm, end }) => gridKm <= WAVE_KM && end >= clock(latLon(from)).ms(t));
      if (!run || metres < 1000) return unserved('wave');
      const shot = maps?.shotAt(latLon(from), t, { ...choice, model: run.model }) ?? LOADING;
      if (shot.state !== 'ready') return shot;
      const { frame } = shot.value;
      const points = [from, to].map(latLon);
      return asks.ask(
        'cut',
        `${run.build.manifest.buildId}|${frame}|${points.map(({ lat, lon }) => `${lat.toFixed(4)},${lon.toFixed(4)}`).join(';')}`,
        async signal => {
          const { fetchTransect } = await import('@av/client/transect');
          const { columns } = await fetchTransect({ baseUrl: base, fetchImpl: requests.fetch, now }, run.build, {
            points,
            frame,
            columns: COLUMNS,
            signal
          });
          return columns.map((column): AirColumn => {
            const order = column.z
              .map((z, i) => ({ z, i }))
              .filter((one): one is { z: number; i: number } => one.z !== null)
              .sort((a, b) => a.z - b.z);
            const pick = (list: readonly (number | null)[]) => order.map(({ i }) => list[i] ?? null);
            return {
              metres: column.distanceM,
              ground: column.terrainM,
              z: order.map(({ z }) => z),
              rise: pick(column.w),
              along: pick(column.uAlong),
              humidity: pick(column.rh)
            };
          });
        },
        { most: 12, wait: 120 }
      );
    },

    launches: places.launches,
    launchHours(view, t, choice) {
      const all = places.launches(view);
      if (all.state !== 'ready') return all;
      const spots = once(all.value, places, () => all.value.filter(spot => !isBare(spot)));
      const read = maps?.hours(view, t, choice, spots) ?? LOADING;
      if (read.state === 'loading') return read;
      const own =
        read.state === 'ready'
          ? once(
              read.value,
              spots,
              () =>
                new Map(
                  spots.flatMap(spot => {
                    const hour = read.value(spot);
                    return hour ? [[spot.id, hour] as const] : [];
                  })
                )
            )
          : new Map<string, Hour>();
      /* where a fine forecast ends inside the view, the launches beyond its border are judged by the one that covers them */
      const rest =
        own.size < spots.length
          ? spots.filter(spot => !own.has(spot.id) && (read.state !== 'ready' || read.value(spot) === null))
          : [];
      const beyond = [
        ...rest.map(spot => [spot.id, known(hourAt(spot, rest, t, choice))] as const),
        ...places.lost(all.value).map(spot => [spot.id, null] as const)
      ].filter((one): one is readonly [string, Hour | null] => one[1] !== undefined);
      return ready(beyond.length ? new Map<string, Hour | null>([...own, ...beyond]) : own);
    },
    hoursAt(all, t, choice) {
      const key = all.map(({ lat, lon, alt }) => `${lat},${lon},${alt ?? ''}`).join(';');
      let list = lists.get(key);
      if (!list) {
        if (lists.size > 20) lists.clear();
        lists.set(key, (list = all));
      }
      const reads = list.map(place => hourAt(place, list, t, choice));
      if (reads.length && reads.every(({ state }) => state === 'blank')) return reads[0] as Reading<never>;
      /* what is there already shows at once; a far place must not hold back the near ones */
      return reads.length && reads.every(({ state }) => state === 'loading') ? LOADING : ready(reads.map(known));
    },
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
    airspace: view => zonesOver?.(view) ?? LOADING,

    areas: () => unserved('areas'),
    stations: () => unserved('live-wind'),
    observed: () => unserved('live-wind'),
    launchWeeks: () => unserved('launch-weeks'),
    zoned,
    renew() {
      if (renewing || now() < next) return;
      renewing = true;
      runs
        .renew(weeks.follow)
        .then(
          () => NEWER_MS,
          () => AGAIN_MS
        )
        .then(
          wait => {
            next = now() + wait;
            renewing = false;
          },
          () => {}
        );
    },
    dispose() {
      maps?.dispose();
      requests.dispose();
      cache.clear();
    }
  };
}
/** Side of the squares that lists of places are read in, world units: about 300 km. */
const GROUP = 4096;
const squareOf = ({ lat, lon }: LatLon): Pos => {
  const [x, y] = xy(lat, lon);
  return [Math.floor(x / GROUP), Math.floor(y / GROUP)];
};
