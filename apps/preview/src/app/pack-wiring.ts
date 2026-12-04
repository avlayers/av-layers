import { signal } from '@preact/signals';
import type { maplibregl } from '../features/map/map-controller';
import { hasPacks } from '../features/packs/pack-flag';

/** Whether the download panel is open, and how far the running download is (0–1), for the rail button. */
export const packsOpen = signal(false), packsProgress = signal<number | null>(null);

/** How long after start a device with packs waits before it checks them for new runs. */
const SYNC_DELAY_MS = 6_000;

export interface PackSession {
  toggle(): void;
  /** Escape: closes the open panel; false when it was closed. */
  escape(): boolean;
  /** Brings the device's packs up to date. */
  sync(): void;
}

export interface PackSessionDeps {
  readonly root: HTMLElement;
  readonly map: maplibregl.Map;
  /** The known launch nearest `at` within `radiusM` metres: a pack framed over it takes its name. */
  readonly launch: (at: { lat: number; lon: number }, radiusM: number) => { name?: string } | null;
  readonly opened: (open: boolean) => void;
  readonly progress: (fraction: number | null) => void;
}

/** The packs chunk ([pack-panel.tsx](../features/packs/pack-panel.tsx)), loaded on first use. */
export interface PackPanelModule { createPackSession(deps: PackSessionDeps): PackSession }

/**
 * The download panel's handle in the startup bundle. Its chunk loads when the rail button is first
 * pressed, or shortly after start on a device that holds packs, to refresh them.
 */
export function createPackWiring(deps: Omit<PackSessionDeps, 'opened' | 'progress'> & { readonly hint: (text: string) => void; readonly load: () => Promise<PackPanelModule>; readonly signal: AbortSignal }): Pick<PackSession, 'toggle' | 'escape'> {
  let session: PackSession | null = null, loading: Promise<PackSession> | null = null;
  const ready = (): Promise<PackSession> => loading ??= deps.load().then(module => session = module.createPackSession({
    ...deps, opened: open => { packsOpen.value = open; deps.root.toggleAttribute('data-packs', open); }, progress: fraction => { packsProgress.value = fraction; }
  }), (error: unknown) => { loading = null; throw error; });
  if (hasPacks()) {
    const timer = setTimeout(() => { void ready().then(packs => packs.sync(), () => {}); }, SYNC_DELAY_MS);
    deps.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  }
  return {
    toggle: () => { void ready().then(packs => { if (!deps.signal.aborted) packs.toggle(); }, () => deps.hint('Couldn\'t load downloads')); },
    escape: () => session?.escape() ?? false
  };
}
