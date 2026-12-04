import { signal } from '@preact/signals';
import type { maplibregl } from '../features/map/map-controller';
import { hasPacks } from '../features/packs/pack-flag';
import { constrainedNetwork } from '../platform/network';

/** For the rail button: whether the download panel is open, how far the running downloads are (0–1), whether one stopped short, and whether every area on the device is whole. */
export const packsOpen = signal(false), packsProgress = signal<number | null>(null), packsFailed = signal(false), packsHeld = signal(false);

/** How long after the first forecast is on screen a device with packs waits before it checks them for new runs. */
const SYNC_DELAY_MS = 4_000;
/** How long after a check the app, brought back to the front, checks again: models publish hours apart. */
const REFRESH_MS = 30 * 60_000;

interface PackSession {
  toggle(): void;
  /** Escape: closes the open panel; false when it was closed. */
  escape(): boolean;
  /** Brings the device's packs up to date, the packs of saved launches and the route among them. */
  sync(): void;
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
  readonly progress: (fraction: number | null, stopped: boolean, held: boolean) => void;
  readonly hint: (text: string) => void;
}

/** The packs chunk ([pack-panel.tsx](../features/packs/pack-panel.tsx)), loaded on first use. */
export interface PackPanelModule { createPackSession(deps: PackSessionDeps): PackSession }

export interface PackWiring extends Pick<PackSession, 'toggle' | 'escape'> {
  /** A launch was saved or unsaved: its pack follows. */
  saved(): void;
}

/**
 * The download panel's handle in the startup bundle. Its chunk loads when the rail button is first
 * pressed, or on a device that holds packs or has a saved launch: shortly after start, and when the
 * app comes back to the front `REFRESH_MS` after the last check, to fetch new runs.
 */
export function createPackWiring(deps: Omit<PackSessionDeps, 'opened' | 'progress'> & { readonly load: () => Promise<PackPanelModule>; readonly signal: AbortSignal }): PackWiring {
  let session: PackSession | null = null, loading: Promise<PackSession> | null = null, checked = Date.now();
  const ready = (): Promise<PackSession> => loading ??= deps.load().then(module => session = module.createPackSession({
    ...deps, opened: open => { packsOpen.value = open; deps.root.toggleAttribute('data-packs', open); }, progress: (fraction, stopped, held) => { packsProgress.value = fraction; packsFailed.value = stopped; packsHeld.value = held; }
  }), (error: unknown) => { loading = null; throw error; });
  // New runs download on their own, except where the browser asks for less data; the panel's retry still works there.
  const follows = () => (hasPacks() || deps.launches().saved.length > 0) && !constrainedNetwork();
  const sync = () => { if (!follows()) return; checked = Date.now(); void ready().then(packs => packs.sync(), () => {}); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const observer = new PerformanceObserver(list => {
    if (!list.getEntriesByName('av:presented').length) return;
    observer.disconnect();
    timer = setTimeout(sync, SYNC_DELAY_MS);
  });
  // A browser that does not replay the mark to a late observer is asked for it directly.
  if (follows()) { if (performance.getEntriesByName('av:presented').length) timer = setTimeout(sync, SYNC_DELAY_MS); else observer.observe({ type: 'mark', buffered: true }); }
  // Back at the front: a download the phone's lock or another app cut short goes on at once; new runs are checked for after `REFRESH_MS`.
  const resumed = () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - checked > REFRESH_MS) sync(); else session?.resume();
  };
  document.addEventListener('visibilitychange', resumed);
  deps.signal.addEventListener('abort', () => { observer.disconnect(); clearTimeout(timer); document.removeEventListener('visibilitychange', resumed); }, { once: true });
  return {
    toggle: () => { void ready().then(packs => { if (!deps.signal.aborted) packs.toggle(); }, () => deps.hint('Couldn\'t load downloads')); },
    escape: () => session?.escape() ?? false,
    saved: () => { if (session || follows()) sync(); }
  };
}
