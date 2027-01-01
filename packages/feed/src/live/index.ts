/** The feed with live data: the forecast API, the files of the site, and the height tiles. */
import type { Feed, WindHeight } from '../feed.ts';
import { blank, lackOf, LOADING, ready, unserved, type Reading } from '../reading.ts';
import { clearMissingPart, loadWithRetry, markMissingPart } from '../retry.ts';
import { HEIGHT_TILES } from '../terrain.ts';
import { createAlong } from './along/index.ts';
import { createPacks } from './along/packs.ts';
import { Clocks } from './clocks.ts';
import { sectionBetween } from './cut.ts';
import { createDays } from './days.ts';
import { createGround, readPicture, type ReadHeights } from './ground.ts';
import { createLaunchFiles } from './launchfiles.ts';
import { createLaunchHours } from './launches.ts';
import { connectNetwork } from './network.ts';
import { createPlaceHours } from './placehours.ts';
import { createPlaces } from './places/index.ts';
import { createRenewal } from './renewal.ts';
import { RequestCache } from './requests.ts';
import { createRuns } from './runs/index.ts';
import { connectServer } from './server.ts';
import type { createTileReaders, TileReaders } from './tilereaders.ts';
import { createStallTimeout } from '@av/client';
import { createWeeks } from './weeks.ts';
import type { createXcReaders, XcReaders } from './xc/index.ts';
import type { createLiveAreas, OfflineHost } from './areas/index.ts';

type XcModule = typeof import('./xc/index.ts');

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
  /** The launches of a view load their terrain after this. */
  readonly landAfter?: Promise<unknown>;
  /** Greatest number of cells of the model for which the marks are read like pages. Tests of the tiles set it to 0. */
  readonly fewCells?: number;
  /** Whether the map moves. Checks of which models have a place wait until it stops. */
  readonly isMoving?: () => boolean;
  /** Override for loading the lazy XC readers chunk (used by tests). */
  readonly loadXc?: () => Promise<typeof import('./xc/index.ts')>;
  /** The app's part of offline areas. Without it the feed saves none. */
  readonly offline?: () => Promise<OfflineHost>;
  /** Whether the device keeps areas or has stars: their engine starts after the first forecast, and when the link comes back. */
  readonly tracksAreas?: () => boolean;
  /** Override for loading the offline areas chunk (used by tests). */
  readonly loadAreas?: () => Promise<{ readonly createLiveAreas: typeof createLiveAreas }>;
}
export type { OfflineHost };
export interface LiveFeed extends Feed {
  /** Resolves once the time zones have loaded. Until then all places have the time zone of the device. */
  readonly zoned: Promise<void>;
  /** Called once a minute and when the device wakes up. Looks for newer runs at intervals. */
  renew(): void;
  dispose(): void;
}

const heightTile = (z: number, x: number, y: number): string =>
  HEIGHT_TILES.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));

/** The code for map tiles, which the first draw does not need. */
function laterReaders(
  options: Parameters<typeof createTileReaders>[0],
  onLoad: () => void,
  signal: AbortSignal
): () => TileReaders | null {
  let readers: TileReaders | null = null;
  void loadWithRetry(async () => (await import('./tilereaders.ts')).createTileReaders, undefined, signal).then(
    create => {
      if (signal.aborted) return;
      readers = create(options);
      onLoad();
    },
    () => {}
  );
  return () => readers;
}

/**
 * Code loaded on first use and then made, unless the feed is gone by then: its value, or why it is missing. A failed load
 * is tried again on the next read online, or on `retry`.
 */
function later<M, T>(load: () => Promise<M>, make: (loaded: M) => T, isOnline: () => boolean, onChange: () => void) {
  let value: T | null = null;
  let state: '' | 'loading' | 'failed' | 'offline' = '';
  let disposed = false;
  const token = Symbol('later');
  return {
    read: (): T | 'loading' | 'failed' | 'offline' => {
      if (value) return value;
      if (state === 'offline' && isOnline()) state = '';
      if (!state && !disposed) {
        state = 'loading';
        /* a throw while it is made reads as a failed load */
        void load()
          .then(loaded => {
            if (disposed) return;
            value = make(loaded);
            clearMissingPart(token);
            onChange();
          })
          .catch(() => {
            if (disposed) return;
            markMissingPart(token);
            state = isOnline() ? 'failed' : 'offline';
            onChange();
          });
      }
      return state || 'loading';
    },
    retry: () => {
      if (!disposed && !value && state && state !== 'loading') {
        state = '';
        onChange();
      }
    },
    peek: (): T | null => value,
    dispose: () => {
      disposed = true;
      clearMissingPart(token);
    }
  };
}
type Later<T> = ReturnType<typeof later<unknown, T>>;

/**
 * Offline areas, from the engine chunk and the app's host, both loaded on the first read, or after the first forecast on a device that
 * keeps areas. Without a host the feed saves none.
 */
function laterAreas(opts: LiveOptions, requests: RequestCache, isOnline: () => boolean, onChange: () => void) {
  const { offline, tracksAreas = () => false, loadAreas = () => import('./areas/index.ts') } = opts;
  const shown = Promise.resolve(opts.landAfter).then(
    () => {},
    () => {}
  );
  const engine =
    offline &&
    later(
      () => Promise.all([loadAreas(), offline()]),
      ([{ createLiveAreas }, host]) =>
        createLiveAreas({
          api: opts.api,
          airspaceTag: opts.airspace ?? '',
          host,
          foreground: () => requests.isLoadingVisible(),
          isOnline,
          onChange,
          shown
        }),
      isOnline,
      onChange
    );
  /* the engine keeps their areas up to date */
  const start = (): void => void (engine && tracksAreas() && engine.read());
  void shown.then(start);
  return {
    feed: {
      savesAreas: !!engine,
      areas: () => (engine ? fromLater(engine.read(), made => ready(made.read())) : unserved('areas'))
    } satisfies Partial<Feed>,
    /* the app retries when the link comes back */
    retry(): void {
      engine?.retry();
      start();
    },
    dispose(): void {
      if (!engine) return;
      engine.dispose();
      engine.peek()?.dispose();
    }
  };
}
/** The code for XC tiles and route suggestions, loaded only on first XC use. */
function laterXc(options: Parameters<typeof createXcReaders>[0], onChange: () => void, load?: () => Promise<XcModule>) {
  const loaded = load ?? (() => import('./xc/index.ts'));
  return later(loaded, xc => xc.createXcReaders(options), options.isOnline, onChange);
}

/** The parts that load on first use: XC, and offline areas. */
function laterParts(opts: LiveOptions, xcOptions: Parameters<typeof createXcReaders>[0], onChange: () => void) {
  const xc = laterXc(xcOptions, onChange, opts.loadXc);
  const areas = laterAreas(opts, xcOptions.requests, xcOptions.isOnline, onChange);
  return {
    readXc: xc.read,
    feed: areas.feed,
    retry(): void {
      xc.retry();
      areas.retry();
    },
    dispose(): void {
      xc.dispose();
      areas.dispose();
    }
  };
}

const SURFACE: WindHeight = { kind: 'surface' };
function peekMap(
  r: TileReaders,
  ...args: Parameters<Feed['layerLack']>
):
  | ReturnType<Feed['field'] | Feed['wind'] | Feed['lines'] | Feed['airspace']>
  | ReturnType<TileReaders['maps']['xcLack']> {
  const [what, ms, view, choice, step = 0, height = SURFACE, day] = args;
  if (what === 'airspace') return r.airspaceOver(view);
  if (what === 'xc') return r.maps.xcLack(ms, view, choice, day);
  if (what === 'wind') return r.maps.wind(height, ms, view, choice, step);
  if (what === 'meeting' || what === 'pressure') return r.maps.lines(what, ms, view, choice);
  return r.maps.field(what, ms, view, choice, step);
}

function fromLater<V extends object, T>(r: V | 'loading' | 'failed' | 'offline', fn: (v: V) => Reading<T>): Reading<T> {
  if (typeof r === 'object') return fn(r);
  return r === 'loading' ? LOADING : blank(r);
}
function mapReaders(
  readers: ReturnType<typeof laterReaders>,
  readXc: Later<XcReaders>['read'],
  requests: RequestCache,
  isOnline: () => boolean
): Pick<LiveFeed, 'field' | 'xc' | 'xcRoutes' | 'wind' | 'winds' | 'lines' | 'airspace' | 'layerLack'> {
  return {
    field: (id, ms, view, choice, step) => readers()?.maps.field(id, ms, view, choice, step) ?? LOADING,
    xc: (options, ms, view, choice, day) => fromLater(readXc(), r => r.xc(options, ms, view, choice, day)),
    xcRoutes: (...args) => (isOnline() ? fromLater(readXc(), r => r.xcRoutes(...args)) : blank('offline')),
    wind: (height, ms, view, choice, step) => readers()?.maps.wind(height, ms, view, choice, step) ?? LOADING,
    winds: (ms, view, choice) => readers()?.maps.winds(ms, view, choice) ?? LOADING,
    lines: (id, ms, view, choice) => readers()?.maps.lines(id, ms, view, choice) ?? LOADING,
    airspace: view => readers()?.airspaceOver(view) ?? LOADING,
    layerLack(...args) {
      const r = readers();
      if (!r) return LOADING;
      const online = (this as Partial<Feed> | undefined)?.online ?? isOnline();
      return lackOf(requests.peek(() => peekMap(r, ...args), online));
    }
  };
}

export function createLiveFeed(opts: LiveOptions): LiveFeed {
  const { api: base, files = '', airspace: release = '', ground = heightTile, readHeights = readPicture } = opts;
  const { fetch: fetchImpl = globalThis.fetch.bind(globalThis), now = Date.now, memory = 4, fewCells } = opts;
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  const notify = () => requests.notify();
  const network = connectNetwork({ fetchImpl, api: base, onChange: notify });
  const load = createStallTimeout()(network.fetch);
  const server = connectServer({ baseUrl: base, fetchImpl: load, now, memory });
  const { api } = server;
  const requests = new RequestCache(network.isOnline);
  const runs = createRuns(api, requests, now, network, signal, opts.isMoving);
  const clocks = new Clocks(now);
  const clockOf = clocks.at.bind(clocks);
  const relief = createGround(requests, ground, readHeights, load);
  const wholeDay = createDays(api, requests, runs.leaveOut);
  const weeks = createWeeks({ requests, runs, dayOf: wholeDay, clockOf });
  const landAfter = opts.landAfter ?? Promise.resolve();
  const places = createPlaces({ requests, base: files, fetchImpl: load, relief, landAfter });
  const maps = {
    api,
    requests,
    runs,
    clockOf,
    source: server.tiles,
    missedTiles: network.missedTiles,
    fetchFile: load
  };
  const readers = laterReaders({ maps, airspace: { requests, base: files, release, fetchImpl: load } }, notify, signal);
  const parts = laterParts(opts, { server: server.xc, requests, runs, clockOf, isOnline: network.isOnline }, notify);
  const launches = createLaunchHours(places, {
    requests,
    maps: () => readers()?.maps ?? null,
    files: createLaunchFiles({ api, requests, runs, clockOf, weeks, wholeDay }),
    single: createPlaceHours({ api, requests, runs, weeks, clockOf, few: fewCells })
  });
  const renewal = createRenewal({ now, renew: runs.renew, checkDevice: runs.checkDevice });
  return {
    subscribe: listener => requests.subscribe(listener),
    beginDraw: hour => requests.beginDraw(hour),
    endDraw: () => requests.endDraw(),
    ahead: (read, pass) => requests.ahead(read, pass),
    get aheadLost() {
      return requests.aheadLost;
    },
    retry: () => {
      network.tryAgain();
      requests.retry();
      parts.retry();
      renewal.renewNow();
    },
    get online() {
      return network.isOnline();
    },
    clock: clockOf,
    runs: runs.over,
    ...weeks,
    along: createAlong({ weeks, runs, packs: createPacks(api, requests), clockOf }),
    cut: (from, to, ms, choice) =>
      sectionBetween({ requests, runs, clockOf, server: server.source }, from, to, ms, choice),
    launches: places.launches,
    ...launches,
    spot: places.spot,
    find: places.find,
    finds: ['launch', 'town'],
    relief,
    ...mapReaders(readers, parts.readXc, requests, network.isOnline),
    ...parts.feed,
    zoned: clocks.load(async () => (await import('@av/client/timezone')).mapClockTimeZone, notify, signal),
    renew: renewal.renewIfDue,
    dispose: () => {
      lifecycle.abort();
      parts.dispose();
      renewal.stop();
      requests.dispose();
      readers()?.maps.dispose();
      server.dispose();
    }
  };
}
