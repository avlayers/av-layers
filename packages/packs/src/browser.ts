// The browser's parts of a pack session: storage, locks, wake lock, the off switch, and a fetch that yields to the forecast on screen.
import { waitForRetry } from '@av/client/retry';
import { switchedOff } from './off';
import type { createPacks } from './session';

type Environment = Parameters<typeof createPacks>[0];

const lowPriorityFetch: typeof fetch = (input, init) => fetch(input, { priority: 'low', ...init } as RequestInit);

/** A low-priority fetch that yields each pack request, raw assets included, while `foreground` says a forecast loads. */
export function packFetch(foreground?: () => boolean): typeof fetch {
  if (!foreground) return lowPriorityFetch;
  return async (input, init) => {
    while (foreground()) await waitForRetry(100, init?.signal ?? AbortSignal.timeout(500));
    return lowPriorityFetch(input, init);
  };
}

/** The session environment of this page: `worker` registers or removes its service worker, then `changed` runs. */
export function browserEnvironment({ api, airspaceTag, fetch, settings, worker, changed }: Pick<Environment, 'airspaceTag' | 'fetch' | 'settings'> & {
  readonly api: string;
  readonly worker: (wanted: boolean) => Promise<void>;
  readonly changed?: () => void;
}): Environment {
  return {
    api: api.replace(/\/+$/, ''), origin: window.location.origin, airspaceTag, caches, locks: navigator.locks, storage: navigator.storage,
    settings,
    fetch,
    worker: async wanted => { try { await worker(wanted); } finally { changed?.(); } },
    off: switchedOff,
    awake: async () => { const lock = await navigator.wakeLock.request('screen'); return () => { void lock.release().catch(() => {}); }; }
  };
}
