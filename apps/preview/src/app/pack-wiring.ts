import { signal } from '@preact/signals';
import type { maplibregl } from '../features/map/map-controller';
import { hasPacks } from '../features/packs/pack-flag';
import { constrainedNetwork } from '../platform/network';

/** Whether the download panel is open, how far the running download is (0–1) and whether the last one stopped short, for the rail button. */
export const packsOpen = signal(false), packsProgress = signal<number | null>(null), packsFailed = signal(false);

/** How long after the first forecast is on screen a device with packs waits before it checks them for new runs. */
const SYNC_DELAY_MS = 4_000;

interface PackSession {
  toggle(): void;
  /** Escape: closes the open panel; false when it was closed. */
  escape(): boolean;
  /** Brings the device's packs up to date, the packs of saved launches and the saved route among them. */
  sync(): void;
}

interface PackSessionDeps {
  readonly root: HTMLElement;
  readonly map: maplibregl.Map;
  /** The known launch nearest `at` within `radiusM` metres: a pack framed over it takes its name. */
  readonly launch: (at: { lat: number; lon: number }, radiusM: number) => { name?: string } | null;
  /** The launches the pilot saved and the ones opened lately. */
  readonly launches: () => { readonly saved: ReadonlyArray<{ lat: number; lon: number; name: string }>; readonly recent: ReadonlyArray<{ lat: number; lon: number }> };
  readonly opened: (open: boolean) => void;
  readonly progress: (fraction: number | null, failed: boolean) => void;
}

/** The packs chunk ([pack-panel.tsx](../features/packs/pack-panel.tsx)), loaded on first use. */
export interface PackPanelModule { createPackSession(deps: PackSessionDeps): PackSession }

export interface PackWiring extends Pick<PackSession, 'toggle' | 'escape'> {
  /** A launch was saved or unsaved: its pack follows. */
  saved(): void;
}

/** Whether the pilot saved a route (the planner's `av.route.v1`). */
const savedRoute = (): boolean => { try { return !!localStorage.getItem('av.route.v1'); } catch { return false; } };

/**
 * The download panel's handle in the startup bundle. Its chunk loads when the rail button is first
 * pressed, or shortly after start on a device that holds packs or has a saved launch or route, to refresh them.
 */
export function createPackWiring(deps: Omit<PackSessionDeps, 'opened' | 'progress'> & { readonly hint: (text: string) => void; readonly load: () => Promise<PackPanelModule>; readonly signal: AbortSignal }): PackWiring {
  let session: PackSession | null = null, loading: Promise<PackSession> | null = null;
  const ready = (): Promise<PackSession> => loading ??= deps.load().then(module => session = module.createPackSession({
    ...deps, opened: open => { packsOpen.value = open; deps.root.toggleAttribute('data-packs', open); }, progress: (fraction, failed) => { packsProgress.value = fraction; packsFailed.value = failed; }
  }), (error: unknown) => { loading = null; throw error; });
  // New runs download on their own, except where the browser asks for less data; the panel's retry still works there.
  const follows = () => hasPacks() || deps.launches().saved.length > 0 || savedRoute();
  if (follows() && !constrainedNetwork()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new PerformanceObserver(list => {
      if (!list.getEntriesByName('av:presented').length) return;
      observer.disconnect();
      timer = setTimeout(() => { if (follows()) void ready().then(packs => packs.sync(), () => {}); }, SYNC_DELAY_MS);
    });
    observer.observe({ type: 'mark', buffered: true });
    deps.signal.addEventListener('abort', () => { observer.disconnect(); clearTimeout(timer); }, { once: true });
  }
  return {
    toggle: () => { void ready().then(packs => { if (!deps.signal.aborted) packs.toggle(); }, () => deps.hint('Couldn\'t load downloads')); },
    escape: () => session?.escape() ?? false,
    saved: () => { if ((session || follows()) && !constrainedNetwork()) void ready().then(packs => packs.sync(), () => {}); }
  };
}
