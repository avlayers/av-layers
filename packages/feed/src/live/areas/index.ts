/**
 * Offline areas of the live feed, from `@av/packs`: the engine that v1 runs too, over the same database and service worker. Its own chunk,
 * loaded when a page reads areas or the withdrawals recorded by its packs.
 */
import type { ApiClient } from '@av/client';
import type { GeographicBounds } from '@av/contracts/geometry';
import { browserEnvironment, packFetch } from '@av/packs/browser';
import { readWithdrawals } from '@av/packs/parent';
import { iosBrowserTab } from '@av/packs/keep';
import { readPolicy } from '@av/packs/policy';
import { heldWindgrams, type ListedPack } from '@av/packs/inventory';
import { ROUTE_PACK, routePackBounds } from '@av/packs/ids';
import { packRouteDays } from '@av/packs/route';
import { createAreaPacks, followsSaved, type AreaPacks, type PacksState, type SavedPlaces } from '@av/packs/session';
import { hasRoom } from '@av/packs/sizing';
import { covering, fallbackCycle, listOrder, MAX_TIMER_MS, nextExpiry, packStatus, type Kept } from '@av/packs/status';
import { keptUntil, packAsOf, packCoverage, packMap, packRetained, servedBuilds, type Pack } from '@av/packs/store';
import { MINUTE_MS } from '@av/air/math';
import { latLon, xy, type Box, type Pos } from '@av/pilot';
import type { Areas, Extent, SavedArea, Weight } from '../../areas.ts';
import { aroundLaunch, boundsOf } from '../../bounds.ts';
import { blank, LOADING, ready, type Reading } from '../../reading.ts';
import { follow } from './follow.ts';

/** What the app gives the engine: its service worker, its settings and its link. */
export interface OfflineHost {
  /** Registers the worker and lets it claim the page, or removes it and what it stored. */
  worker(wanted: boolean): Promise<void>;
  /** Whether a worker serves the page. */
  serving(): boolean;
  /** Calls `listen` whenever another worker starts to serve the page; null stops. */
  watchServing(listen: (() => void) | null): void;
  readonly settings: { read(key: string): string | null; write(key: string, value: string | null): void };
  /** Whether the browser tells a Wi-Fi link from a cellular one. */
  readonly knowsWifi: boolean;
  /** Whether a download runs, so that a new version does not reload the page under it. */
  holdReloads(busy: boolean): void;
  /** Takes what stops every download and closes the database, which a wipe awaits before it deletes them. */
  stopWith(stop: () => Promise<void>): void;
  /** The starred launches, the launches opened lately and the kept route, shaped as v1 passes them: any difference deletes its areas. */
  saved(): SavedPlaces;
  /** What the page knows of its link, for `autoDownload`. */
  link(): { readonly offline: boolean; readonly constrained: boolean; readonly wifi: boolean };
  /** Calls `link` when the policy or the link changes, `front` when the page comes back to the front, `saved` when the stars change. */
  watch(on: { link(): void; front(): void; saved(): void }): () => void;
  /** Tells the pilot one short line. */
  tell(text: string): void;
}
interface AreaOptions {
  readonly api: string;
  readonly airspaceTag: string;
  readonly host: OfflineHost;
  /** Whether the screen waits for a forecast: downloads wait for it. */
  readonly foreground: () => boolean;
  readonly isOnline: () => boolean;
  readonly onChange: () => void;
  /** Resolves once the first forecast is on screen. */
  readonly shown: Promise<void>;
  readonly now?: () => number;
  /** The session to read, for tests. */
  readonly packs?: AreaPacks;
}
/** Longest wait for an estimate, ms. */
const ESTIMATE_MS = 60_000;
/** Longest wait for a stopped download to end, ms. */
const STOP_MS = 5000;

const boxOf = ([west, south, east, north]: GeographicBounds): Box =>
  [...xy(north, west), ...xy(south, east < west ? east + 360 : east)] as Box;
const FOLLOWS = { route: 'route', site: 'launch' } as const;
const followOf = (pack: Pack): SavedArea['follows'] =>
  followsSaved(pack) ? FOLLOWS[pack.id === ROUTE_PACK ? 'route' : 'site'] : null;

/** A frame that was kept and does not list yet: it waits. */
const pendingPack = (id: string, name: string, bounds: GeographicBounds, now: number): Pack => ({
  id,
  name,
  bounds,
  detail: [],
  createdAt: now,
  builds: []
});

/** What every area of one read is measured against. */
interface Moment {
  readonly state: PacksState;
  readonly at: number;
  readonly served: ReadonlyMap<string, string>;
  readonly serving: boolean;
  readonly airspaceTag: string;
  readonly pending: Pack | null;
  /** Deleted, and listed no more. */
  readonly dropped: ReadonlySet<string>;
  readonly progress: number | null;
}
const statusIn = (pack: Pack, m: Moment) =>
  pack === m.pending ? 'waiting' : packStatus(pack, m.state, m.at, m.served, m.serving, m.airspaceTag);
function areaOf(pack: ListedPack, m: Moment): SavedArea {
  const { at, served, serving } = m;
  const status = statusIn(pack, m);
  const held = pack.builds.filter(build => build.held);
  const days = pack.line ? packRouteDays(pack, at, served) : undefined;
  const project = ({ lat, lon }: { lat: number; lon: number }): Pos => xy(lat, lon);
  const line = pack.line?.map(project);
  const previous = pack.coveredLine?.map(project);
  return {
    id: pack.id,
    name: pack.name,
    extent: line ? { line } : { box: boxOf(pack.bounds) },
    status,
    progress: status === 'active' ? m.progress : null,
    heldFor(model) {
      const box = serving ? packCoverage(pack, served, at, model) : null;
      if (!box) return null;
      const bounds = { box: boxOf(box) };
      return box === pack.covered ? { ...bounds, previous: previous ? { line: previous } : bounds } : bounds;
    },
    made: packAsOf(pack),
    until: held.length ? Math.max(...held.map(keptUntil)) : null,
    cycle: fallbackCycle(pack, m.state.packs, at, served),
    retained: packRetained(pack),
    map: packMap(pack),
    windgrams: heldWindgrams(pack, at, served),
    routeDays: pack.line ? { held: days?.held ?? 0, total: days?.total ?? 0 } : null,
    follows: followOf(pack)
  };
}

/** The list, the storage and what covers a frame, at one moment. */
function areasIn(m: Moment, kept: Kept | null, host: OfflineHost): Omit<Areas, 'weigh' | keyof Commands> {
  const { state, at, served, serving, airspaceTag, pending } = m;
  /* a deleted area neither lists nor covers a frame */
  const stored = m.dropped.size ? state.packs.filter(pack => !m.dropped.has(pack.id)) : state.packs;
  const held = stored === state.packs ? state : { ...state, packs: stored };
  const listed = pending ? [pending, ...stored] : stored;
  return {
    list: listOrder(listed, pack => statusIn(pack, m)).map(pack => areaOf(pack, m)),
    room: state.quota,
    used: state.usage,
    persisted: state.persisted,
    full: state.failed === 'full',
    busy: state.busy || pending !== null,
    policy: readPolicy(host.settings.read),
    knowsWifi: host.knowsWifi,
    inTab: iosBrowserTab(),
    covering: extent =>
      'box' in extent
        ? (covering(held, boundsOf(extent.box), kept, at, served, serving, airspaceTag)?.status ?? null)
        : null,
    forLaunch(point) {
      const pack = aroundLaunch(
        stored.filter(one => followOf(one) === 'launch'),
        one => boxOf(one.bounds),
        point
      );
      return pack ? areaOf(pack, m) : null;
    }
  };
}
type Commands = Pick<Areas, 'keep' | 'refresh' | 'stop' | 'retry' | 'drop' | 'choose' | 'routeFits' | 'routeKept'>;

/** Rejects when `signal` aborts, also while the estimate waits on a run that ignores it. */
const until = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> =>
  Promise.race([
    work,
    new Promise<never>((_, fail) => signal.addEventListener('abort', () => fail(signal.reason), { once: true }))
  ]);

// Retry a transient failure once. A stalled database can still invalidate a run after the page stops waiting.
export async function mergeWithdrawals(api: ApiClient, now: () => number, signal: AbortSignal) {
  const read = () => {
    signal.throwIfAborted();
    return readWithdrawals();
  };
  const decisions = await read().catch(read);
  if (!signal.aborted) api.rollbacks.merge(decisions, now());
}

/**
 * The size of the last frame, until the list or the storage changes, or the link comes back after a failure. A new
 * frame stops the estimate of the one before.
 */
function createWeights(packs: AreaPacks, host: OfflineHost, isOnline: () => boolean, changed: () => void) {
  let last: { key: string; size: Reading<Weight>; online: boolean; stop: AbortController } | null = null;
  /* a download reports its storage every 2 s */
  const facts = ({ packs: list, usage, quota, busy }: PacksState): readonly unknown[] =>
    busy ? [list] : [list, usage, quota];
  let seen = facts(packs.state());
  const forget = (): void => {
    last?.stop.abort();
    last = null;
  };
  return {
    forget,
    /** Forgets the size when the list or the storage changes, not on each progress step. */
    seen(state: PacksState): void {
      const now = facts(state);
      if (now.some((value, i) => value !== seen[i])) forget();
      seen = now;
    },
    weigh(extent: Extent, { usage, quota }: PacksState): Reading<Weight> {
      if (!('box' in extent)) return blank('failed');
      const bounds = boundsOf(extent.box);
      const key = bounds.join();
      if (last?.key === key && (last.size.state !== 'blank' || last.online === isOnline())) return last.size;
      forget();
      const stop = new AbortController();
      const mine = { key, size: LOADING as Reading<Weight>, online: isOnline(), stop };
      last = mine;
      const settle = (size: Reading<Weight>): void => {
        if (last !== mine) return;
        mine.size = size;
        mine.online = isOnline();
        changed();
      };
      until(
        packs.estimate(bounds, stop.signal, host.saved()),
        AbortSignal.any([stop.signal, AbortSignal.timeout(ESTIMATE_MS)])
      ).then(
        size => settle(ready({ bytes: size.map + size.weather, fits: hasRoom(size, usage, quota) })),
        () => settle(blank(isOnline() ? 'failed' : 'offline'))
      );
      return LOADING;
    }
  };
}

/** A kept frame, listed as waiting from the press until its area lists, and what covers it after. */
function createKeeping(packs: AreaPacks, now: () => number, changed: () => void) {
  let pending: Pack | null = null;
  let kept: Kept | null = null;
  /** Deleted before they listed: removed once they list. */
  const waiting = new Set<string>();
  /** Deleted and not yet gone. */
  const dropped = new Set<string>();
  /* listed no more from the press; the id is forgotten once the area is gone */
  const drop = (id: string): void => {
    waiting.delete(id);
    dropped.add(id);
    /* a failure reaches the page's reporter; the area lists again */
    void packs.remove(id).finally(() => {
      dropped.delete(id);
      changed();
    });
  };
  return {
    pending: () => pending,
    dropped: () => dropped as ReadonlySet<string>,
    kept: () => kept,
    listed(state: PacksState): void {
      if (pending && state.packs.some(({ id }) => id === pending!.id)) pending = null;
      for (const id of waiting) if (state.packs.some(pack => pack.id === id)) drop(id);
    },
    /** Deletes an area, also one pressed that has not listed yet: it goes once it lists. */
    drop(id: string): void {
      if (kept?.id === id) kept = null;
      if (pending?.id === id) {
        pending = null;
        waiting.add(id);
        dropped.add(id);
        changed();
        return;
      }
      drop(id);
      changed();
    },
    keep(name: string, extent: Extent, saved: SavedPlaces): void {
      if (!('box' in extent)) return;
      const bounds = boundsOf(extent.box);
      const id = crypto.randomUUID();
      kept = { frame: bounds.join(), id };
      pending = pendingPack(id, name, bounds, now());
      const settled = (): void => {
        if (pending?.id === id) pending = null;
        if (kept?.id === id && !packs.state().packs.some(pack => pack.id === id)) kept = null;
        if (waiting.has(id)) drop(id);
        changed();
      };
      void packs.add({ id, name, bounds }, saved).finally(settled);
      changed();
    }
  };
}

/** Reads the areas again when a run they hold ends, which turns them old. */
function watchExpiry(packs: AreaPacks, now: () => number, changed: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timed: PacksState['packs'] | null = null;
  const seen = (list: PacksState['packs']): void => {
    if (list === timed) return;
    timed = list;
    clearTimeout(timer);
    const at = now();
    const next = nextExpiry(list, at);
    if (next === null) return;
    timer = setTimeout(
      () => {
        timed = null;
        seen(packs.state().packs);
        changed();
      },
      Math.min(Math.max(1, next - at), MAX_TIMER_MS)
    );
  };
  return { seen, stop: () => clearTimeout(timer) };
}

/** Stops every download, waits for the running one to end, and closes the database. */
async function stopAll(packs: AreaPacks): Promise<void> {
  packs.cancel();
  const idle = new Promise<void>(done => packs.subscribe(state => !state.busy && done()));
  if (packs.state().busy) await Promise.race([idle, new Promise(done => setTimeout(done, STOP_MS))]);
  packs.dispose();
}

/** What a pilot does to the areas. */
function commandsOf(
  packs: AreaPacks,
  keeping: ReturnType<typeof createKeeping>,
  host: OfflineHost,
  { asked, choose, routeKept }: ReturnType<typeof follow>
): Commands {
  return {
    routeFits: line => routePackBounds(line.map(latLon)) !== null,
    routeKept,
    keep(name, extent) {
      asked();
      keeping.keep(name, extent, host.saved());
    },
    /* A download's own failure shows on the area (`failed`) and a stop rejects nothing; what rejects reaches the page's reporter. */
    refresh: id => void packs.sync(host.saved(), true, id),
    stop: () => packs.cancel(),
    retry: () => void packs.sync(host.saved(), true),
    drop(id) {
      if (!followsSaved({ id })) keeping.drop(id);
    },
    choose
  };
}

/** The areas, read again after each change and each minute. */
export function createLiveAreas({
  api,
  airspaceTag,
  host,
  foreground,
  isOnline,
  onChange,
  shown,
  now = Date.now,
  packs: given
}: AreaOptions) {
  let made: Areas | null = null;
  let madeIn = NaN;
  const changed = (): void => {
    made = null;
    onChange();
  };
  let serving = host.serving();
  /* a worker that starts to serve the page turns its areas whole */
  const servingChanged = (): void => {
    serving = host.serving();
    changed();
  };
  host.watchServing(servingChanged);
  const packs =
    given ??
    createAreaPacks(
      browserEnvironment({ api, airspaceTag, fetch: packFetch(foreground), ...host, changed: servingChanged })
    );
  const keeping = createKeeping(packs, now, changed);
  const expiry = watchExpiry(packs, now, changed);
  const weights = createWeights(packs, host, isOnline, changed);
  packs.subscribe(state => {
    keeping.listed(state);
    host.holdReloads(state.busy);
    weights.seen(state);
    expiry.seen(state.packs);
    changed();
  });
  const follower = follow({ packs, host, airspaceTag, shown, now, changed });
  const commands = commandsOf(packs, keeping, host, follower);
  function read(): Areas {
    const at = now();
    if (made && Math.floor(at / MINUTE_MS) === madeIn) return made;
    const state = packs.state();
    const m = {
      state,
      at,
      served: servedBuilds(state.packs, at),
      serving,
      airspaceTag,
      pending: keeping.pending(),
      dropped: keeping.dropped(),
      progress: packs.progress()
    };
    madeIn = Math.floor(at / MINUTE_MS);
    made = {
      ...areasIn(m, keeping.kept(), host),
      weigh: extent => weights.weigh(extent, state),
      ...commands
    };
    return made;
  }
  host.stopWith(() => stopAll(packs));
  return {
    read,
    dispose(): void {
      follower.stop();
      expiry.stop();
      weights.forget();
      host.holdReloads(false);
      host.watchServing(null);
      host.stopWith(async () => {});
      packs.dispose();
    }
  };
}
