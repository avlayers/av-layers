import { packsOpen, reportPanel } from './exclusive-panels';
import { MINUTE_MS } from '@av/contracts/time';
import type { GeographicBounds } from '@av/contracts/geometry';
import { signal, type ReadonlySignal } from '@preact/signals';
import type { ModelId } from '@av/contracts/publication';
import type { maplibregl } from '../features/map/map-controller';
import { automatic } from '../features/packs/pack-policy';
import { hasPacks } from '../features/packs/pack-flag';
import { iosBrowserTab, keepToasted } from '@av/packs/keep';
import { KEEP_TEXT } from '../features/packs/ios-keep';
import { launchPack, ROUTE_PACK, routePackBounds } from '@av/packs/ids';
import { online, onNetworkChange } from '../platform/network';
import { ROUTE_OFFLINE_KEY } from '@av/versions';
import { keptRoute } from '@av/packs/places';
import type { PackStatus } from '@av/packs/status';
import { readStored, writeStored } from '../platform/storage';
import { PRESENTED_WAIT_MS, whenPresented } from '../platform/trace';

export { launchPack, ROUTE_PACK, routePackBounds };

export interface PackState { readonly status: PackStatus; readonly percent?: number; readonly route?: string; readonly noRoute?: boolean }

/** For the Settings button's mark and per-pack controls: open state, running progress (0–1), failure, whole flag, and per-pack states. */
export const packsProgress = signal<number | null>(null), packsFailed = signal(false), packsHeld = signal(false);
export const packStates = signal<ReadonlyMap<string, PackState>>(new Map());
/** Models with a live run held on the device, updated by the packs chunk once loaded. */
export const heldModels = signal<ReadonlySet<ModelId>>(new Set());
/** Saved area bounds whose stored run the device can draw offline, updated by the packs chunk once loaded. */
export const heldAreas = signal<readonly GeographicBounds[]>([]);

const selectedRoute = signal<string | null>(null);

/** Refresh the persisted selection. A held pack with the same id can still contain another route. */
export function offlineRoute(): string | null {
  const kept = keptRoute(readStored, writeStored);
  selectedRoute.value = kept;
  return kept;
}

export function routeDownload(route: string) {
  const offline = selectedRoute.value === route;
  const pack = offline ? packStates.value.get(ROUTE_PACK) : null;
  return { offline, offlinePack: pack?.route === route ? pack : null };
}

export function setOfflineRoute(route: string | null, hint?: (text: string) => void): boolean {
  writeStored(ROUTE_OFFLINE_KEY, route);
  if (offlineRoute() === route) return true;
  hint?.("Couldn't save offline choice");
  return false;
}
/**
 * The route kept offline after the route on screen went from `before` to `after`: it follows the pilot's `edited` changes of
 * that route, and goes when one leaves it past one pack. A link, Back, Clear or a recent route leave it where it is.
 */
export function offlineAfter(kept: string | null, before: string | null, after: string, edited: boolean, packable: boolean): string | null {
  if (!edited || kept === null || kept !== before || after === kept) return kept;
  return packable ? after : null;
}

function sameStates(a: ReadonlyMap<string, PackState>, b: ReadonlyMap<string, PackState>): boolean {
  if (a.size !== b.size) return false;
  for (const [id, entry] of b) {
    const prev = a.get(id);
    if (!prev || prev.status !== entry.status || prev.percent !== entry.percent || prev.route !== entry.route || prev.noRoute !== entry.noRoute) return false;
  }
  return true;
}

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const item of b) if (!a.has(item)) return false;
  return true;
}

function sameAreas(a: readonly GeographicBounds[], b: readonly GeographicBounds[]): boolean {
  return a.length === b.length && a.every((box, i) => box.every((value, j) => value === b[i]![j]));
}

/** How long after the first forecast is on screen a device with packs waits before it checks them for new runs. */
const SYNC_DELAY_MS = 4_000;
/** How long after a check the app, brought back to the front, checks again: models publish hours apart. */
const REFRESH_MS = 30 * MINUTE_MS;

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
  readonly pin?: () => { lat: number; lon: number } | null;
  readonly instant?: () => string | null;
  readonly zone?: (at: { lat: number; lon: number }) => string | undefined;
  readonly foreground?: () => boolean;
  readonly map: maplibregl.Map;
  /** The known launch nearest `at` within `radiusM` metres: a pack framed over it takes its name. */
  readonly launch: (at: { lat: number; lon: number }, radiusM: number) => { name?: string } | null;
  /** The launches the pilot saved and the ones opened lately. */
  readonly launches: () => { readonly saved: ReadonlyArray<{ lat: number; lon: number; name: string }>; readonly recent: ReadonlyArray<{ lat: number; lon: number }> };
  /** The resolved forecast model currently displayed on the map, if any. */
  readonly model?: ReadonlySignal<ModelId | null>;
  readonly opened: (open: boolean) => void;
  readonly progress: (fraction: number | null, stopped: boolean, held: boolean, states: ReadonlyMap<string, PackState>, models: ReadonlySet<ModelId>, areas?: readonly GeographicBounds[]) => void;
  readonly hint: (text: string, tone?: 'info' | 'warn') => void;
}

/** The packs chunk ([pack-panel.tsx](../features/packs/pack-panel.tsx)), loaded on first use. */
export interface PackPanelModule { createPackSession(deps: PackSessionDeps): PackSession }

export interface PackWiring extends Pick<PackSession, 'escape' | 'retitle'> {
  toggle(): Promise<void>;
  /** A launch was saved or unsaved: its pack follows. */
  saved(): void;
  /** The route's offline switch or saved route changed: its pack follows. */
  route(awake?: boolean): void;
  /** Retries downloads that stopped short. */
  retry(): void;
}

/**
 * The download panel's handle in the startup bundle. Its chunk loads when Offline areas is first
 * pressed, or on a device that holds packs, has a saved launch or keeps the route offline: shortly
 * after start, and when the app comes back to the front `REFRESH_MS` after the last check, to fetch new runs.
 */
export function createPackWiring(deps: Omit<PackSessionDeps, 'opened' | 'progress'> & {
  readonly load: () => Promise<PackPanelModule>;
  readonly requestPanel?: () => () => boolean;
  readonly signal: AbortSignal;
  /** Resolves once the first forecast is visible, or after the startup fallback timeout. */
  readonly whenReady?: (signal: AbortSignal) => Promise<void>;
  /** Fires when the download view opens or closes. */
  readonly onOpenChange?: (open: boolean) => void;
}): PackWiring {
  let session: PackSession | null = null, loading: Promise<PackSession> | null = null, checked = Date.now(), keepWarned = false, keepArmed = false;
  const armKeep = () => {
    if (!keepWarned && !hasPacks() && packStates.peek().size === 0) keepArmed = true;
  };
  offlineRoute();
  window.addEventListener('storage', event => {
    if (event.key === ROUTE_OFFLINE_KEY || event.key === null) offlineRoute();
  }, { signal: deps.signal });
  const sessionDeps: PackSessionDeps = {
    ...deps,
    opened: open => {
      const was = packsOpen.peek();
      reportPanel('packs', open);
      deps.root.toggleAttribute('data-packs', open);
      if (open !== was) deps.onOpenChange?.(open);
    },
    progress: (fraction, stopped, held, states, models, areas) => {
      packsProgress.value = fraction; packsFailed.value = stopped; packsHeld.value = held;
      if (!sameStates(packStates.peek(), states)) packStates.value = states;
      if (!sameSet(heldModels.peek(), models)) heldModels.value = models;
      if (areas && !sameAreas(heldAreas.peek(), areas)) heldAreas.value = areas;
      if (states.size > 0) {
        if (keepArmed && !keepWarned && keepToasted(iosBrowserTab(), 0)) {
          keepWarned = true;
          deps.hint(KEEP_TEXT, 'warn');
        }
        keepArmed = false;
      }
    }
  };
  const ready = (): Promise<PackSession> => loading ??= deps.load().then(module => {
    deps.signal.throwIfAborted();
    return session = module.createPackSession(sessionDeps);
  }).catch((error: unknown) => { loading = null; throw error; });
  const tracked = () => hasPacks() || deps.launches().saved.length > 0 || selectedRoute.peek() !== null;
  const follows = () => tracked() && automatic();
  const retitle = () => {
    if (deps.signal.aborted || (!session && !tracked())) return;
    void ready().then(packs => { if (!deps.signal.aborted) packs.retitle(); }).catch(() => {});
  };
  // How many syncs this wiring started and has not finished. A check from the timer or the network leaves a running one alone:
  // calling sync again would abort it, and the replacement would not keep the screen lock the first one took.
  let passes = 0;
  const begin = (start: (packs: PackSession) => Promise<void> | void) => {
    if (deps.signal.aborted) return;
    checked = Date.now(); passes++;
    // `start` returns the download's promise, so this stays raised until that pass finishes.
    void ready().then(packs => (deps.signal.aborted ? undefined : start(packs))).catch(() => {}).finally(() => { passes--; });
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A full pass covers the delayed check; an awake pass syncs only the route pack, so the check stays due.
  const runSync = (awake = false) => { if (!awake) clearTimeout(timer); begin(packs => packs.sync(awake)); };
  // A download the panel started does not raise `passes`. Its progress does, and either one means a new check would abort it.
  const quiet = () => passes === 0 && packsProgress.peek() === null;
  const armSync = () => {
    clearTimeout(timer);
    timer = setTimeout(autoSync, SYNC_DELAY_MS);
  };
  // A busy check comes back every `SYNC_DELAY_MS` until the running download ends, unless the link turns metered or offline.
  const autoSync = (): boolean => {
    if (!follows() || !online.peek()) return false;
    if (!quiet()) { armSync(); return false; }
    runSync();
    return true;
  };
  if (tracked()) void (deps.whenReady ? deps.whenReady(deps.signal) : whenPresented(deps.signal, PRESENTED_WAIT_MS)).then(() => {
    if (deps.signal.aborted) return;
    // A device that holds packs draws its outlines, scrim and per-pack states right after first paint, including offline.
    if (hasPacks()) void ready().catch(() => {});
    if (follows() && online.peek()) armSync();
  });
  // Back at the front: a download the phone's lock or another app cut short goes on at once; new runs are checked for after `REFRESH_MS`.
  // When `autoSync()` does not start a network pass (offline, metered, or busy), `session.resume()` still refreshes local expiry state.
  const resumed = () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - checked > REFRESH_MS && autoSync()) return;
    session?.resume();
  };
  document.addEventListener('visibilitychange', resumed, { signal: deps.signal });
  // A start while offline never armed the delayed check, and the session that would resume it was never loaded.
  // Once that session exists it resumes on `online` itself, including a check for new runs.
  const reconnect = () => { if (!session) autoSync(); };
  window.addEventListener('online', reconnect, { signal: deps.signal });
  deps.signal.addEventListener('abort', onNetworkChange(reconnect), { once: true });
  deps.signal.addEventListener('abort', () => { clearTimeout(timer); packStates.value = new Map(); heldModels.value = new Set(); heldAreas.value = []; }, { once: true });
  return {
    toggle() {
      const accept = deps.requestPanel?.() ?? (() => !deps.signal.aborted);
      armKeep();
      return ready().then(packs => { if (accept()) packs.toggle(); }, () => { if (accept()) deps.hint("Couldn't load downloads"); });
    },
    escape: () => session?.escape() ?? false,
    // On a metered link or offline, a star only lists its pack and an unstar drops and sweeps it locally without starting a download.
    saved: () => {
      const hasSaved = deps.launches().saved.length > 0;
      if (!session && !hasPacks() && !hasSaved) return;
      if (hasSaved) armKeep();
      if (!automatic()) retitle();
      else runSync();
    },
    retitle,
    route: (awake = false) => {
      const enabled = offlineRoute() !== null;
      if (!session && !hasPacks() && !enabled) return;
      if (enabled) armKeep();
      if (!online.peek() || (!(enabled && awake) && !automatic())) retitle();
      else runSync(awake);
    },
    retry: () => { if (online.peek()) begin(packs => packs.retry()); }
  };
}
