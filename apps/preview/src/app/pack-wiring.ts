import { signal } from '@preact/signals';
import type { maplibregl } from '../features/map/map-controller';
import { hasPacks } from '../features/packs/pack-flag';
import { launchPack, ROUTE_PACK, routePackBounds } from '../features/packs/pack-ids';
import { constrainedNetwork, online } from '../platform/network';
import { readStored, writeStored } from '../platform/storage';
import { whenPresented } from '../platform/trace';

export { launchPack, ROUTE_PACK, routePackBounds };

/** Where a pack stands: downloading, waiting its turn, whole, or stopped short of whole with nothing running. */
export type PackStatus = 'active' | 'waiting' | 'whole' | 'stopped';
export interface PackState { readonly status: PackStatus; readonly percent?: number }

/** For the rail button and per-pack controls: open state, running progress (0–1), failure, whole flag, and per-pack states. */
export const packsOpen = signal(false), packsProgress = signal<number | null>(null), packsFailed = signal(false), packsHeld = signal(false);
export const packStates = signal<ReadonlyMap<string, PackState>>(new Map());

/** Stored flag for keeping the saved route offline. */
const ROUTE_OFFLINE_KEY = 'av.route.offline';
export const routeOfflineEnabled = (): boolean => readStored(ROUTE_OFFLINE_KEY) === '1';
export const routeOffline = signal(routeOfflineEnabled());
export function setRouteOffline(on: boolean): void {
  writeStored(ROUTE_OFFLINE_KEY, on ? '1' : null);
  routeOffline.value = on;
}

function sameStates(a: ReadonlyMap<string, PackState>, b: ReadonlyMap<string, PackState>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, entry] of b) {
    const prev = a.get(id);
    if (!prev || prev.status !== entry.status || prev.percent !== entry.percent) return false;
  }
  return true;
}

/** How long after the first forecast is on screen a device with packs waits before it checks them for new runs. */
const SYNC_DELAY_MS = 4_000;
/** How long after a check the app, brought back to the front, checks again: models publish hours apart. */
const REFRESH_MS = 30 * 60_000;

interface PackSession {
  toggle(): void;
  /** Escape: closes the open panel; false when it was closed. */
  escape(): boolean;
  /** Brings the device's packs up to date, the packs of saved launches and the route among them. */
  sync(awake?: boolean): Promise<void>;
  /** A saved place was renamed: its pack takes the new name and a download already running keeps going. */
  retitle(): void;
  /** Retries downloads that stopped short. */
  retry(): Promise<void>;
  /** Picks up a download that stopped short. */
  resume(): void;
}

export interface PackSessionDeps {
  readonly root: HTMLElement;
  readonly map: maplibregl.Map;
  /** The known launch nearest `at` within `radiusM` metres: a pack framed over it takes its name. */
  readonly launch: (at: { lat: number; lon: number }, radiusM: number) => { name?: string } | null;
  /** The launches the pilot saved and the ones opened lately. */
  readonly launches: () => { readonly saved: ReadonlyArray<{ lat: number; lon: number; name: string }>; readonly recent: ReadonlyArray<{ lat: number; lon: number }> };
  readonly opened: (open: boolean) => void;
  readonly progress: (fraction: number | null, stopped: boolean, held: boolean, states: ReadonlyMap<string, PackState>) => void;
  readonly hint: (text: string) => void;
}

/** The packs chunk ([pack-panel.tsx](../features/packs/pack-panel.tsx)), loaded on first use. */
export interface PackPanelModule { createPackSession(deps: PackSessionDeps): PackSession }

export interface PackWiring extends Pick<PackSession, 'toggle' | 'escape' | 'retitle'> {
  /** A launch was saved or unsaved: its pack follows. */
  saved(): void;
  /** The route's offline switch or saved route changed: its pack follows. */
  route(awake?: boolean): void;
  /** Retries downloads that stopped short. */
  retry(): void;
}

/**
 * The download panel's handle in the startup bundle. Its chunk loads when the rail button is first
 * pressed, or on a device that holds packs, has a saved launch or keeps the route offline: shortly
 * after start, and when the app comes back to the front `REFRESH_MS` after the last check, to fetch new runs.
 */
export function createPackWiring(deps: Omit<PackSessionDeps, 'opened' | 'progress'> & { readonly load: () => Promise<PackPanelModule>; readonly signal: AbortSignal }): PackWiring {
  let session: PackSession | null = null, loading: Promise<PackSession> | null = null, checked = Date.now();
  const ready = (): Promise<PackSession> => loading ??= deps.load().then(module => session = module.createPackSession({
    ...deps,
    opened: open => { packsOpen.value = open; deps.root.toggleAttribute('data-packs', open); },
    progress: (fraction, stopped, held, states) => {
      packsProgress.value = fraction; packsFailed.value = stopped; packsHeld.value = held;
      if (!sameStates(packStates.peek(), states)) packStates.value = states;
    }
  }), (error: unknown) => { loading = null; throw error; });
  // New runs download on their own, except where the browser asks for less data; explicit actions still run there.
  const tracked = () => hasPacks() || deps.launches().saved.length > 0 || routeOfflineEnabled();
  const follows = () => tracked() && !constrainedNetwork();
  // How many syncs this wiring started and has not finished. A check from the timer or the network leaves a running one alone:
  // calling sync again would abort it, and the replacement would not keep the screen lock the first one took.
  let passes = 0;
  const begin = (start: (packs: PackSession) => Promise<void> | void) => {
    if (deps.signal.aborted) return;
    checked = Date.now(); passes++;
    // `start` returns the download's promise, so this stays raised until that pass finishes.
    void ready().then(packs => (deps.signal.aborted ? undefined : start(packs))).catch(() => {}).finally(() => { passes--; });
  };
  const runSync = (awake = false) => { begin(packs => packs.sync(awake)); };
  // A download the panel started does not raise `passes`. Its progress does, and either one means a new check would abort it.
  const quiet = () => passes === 0 && packsProgress.peek() === null;
  const autoSync = () => { if (quiet() && follows() && online.peek()) runSync(); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (tracked()) void whenPresented(deps.signal).then(() => {
    if (deps.signal.aborted) return;
    // A device that holds packs draws its outlines, scrim and per-pack states right after first paint, including offline.
    if (hasPacks()) void ready().catch(() => {});
    if (follows() && online.peek()) timer = setTimeout(autoSync, SYNC_DELAY_MS);
  });
  // Back at the front: a download the phone's lock or another app cut short goes on at once; new runs are checked for after `REFRESH_MS`.
  const resumed = () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - checked > REFRESH_MS) autoSync(); else session?.resume();
  };
  document.addEventListener('visibilitychange', resumed, { signal: deps.signal });
  // A start while offline never armed the delayed check, and the session that would resume it was never loaded.
  // Once that session exists it resumes on `online` itself, including a check for new runs.
  window.addEventListener('online', () => { if (quiet() && !session && follows()) runSync(); }, { signal: deps.signal });
  deps.signal.addEventListener('abort', () => { clearTimeout(timer); packStates.value = new Map(); }, { once: true });
  return {
    toggle: () => { void ready().then(packs => { if (!deps.signal.aborted) packs.toggle(); }, () => deps.hint('Couldn\'t load downloads')); },
    escape: () => session?.escape() ?? false,
    saved: () => { if (session || hasPacks() || deps.launches().saved.length > 0) runSync(deps.launches().saved.length > 0); },
    retitle: () => { if (session || follows()) void ready().then(packs => packs.retitle(), () => {}); },
    route: (awake = false) => { if (session || hasPacks() || routeOfflineEnabled()) runSync(awake); },
    retry: () => { begin(packs => packs.retry()); }
  };
}
