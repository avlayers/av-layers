import { waitForRetry } from '@av/client/retry';
import { createLaunchPacks, createPacks } from './packs';
import { installedApp } from './pack-shell';
import { ensureWorker, removeWorker, switchedOff } from './worker-control';

const lowPriorityFetch: typeof fetch = (input, init) => fetch(input, { priority: 'low', ...init } as RequestInit);

/** Yield each pack request, including raw assets, while a foreground forecast loads. */
export function packFetch(foreground?: () => boolean): typeof fetch {
  return async (input, init) => {
    while (foreground?.()) await waitForRetry(100, init?.signal ?? AbortSignal.timeout(500));
    return lowPriorityFetch(input, init);
  };
}

export function browserPacks(api: string, changed: () => void, foreground?: () => boolean) {
  return createPacks(environment(api, packFetch(foreground), changed));
}

export function launchPacks(api: string) {
  return createLaunchPacks(environment(api, lowPriorityFetch));
}

function environment(api: string, fetchImpl: typeof fetch, changed?: () => void): Parameters<typeof createPacks>[0] {
  return {
    api: api.replace(/\/+$/, ''), origin: window.location.origin, caches, locks: navigator.locks, storage: navigator.storage,
    fetch: fetchImpl,
    worker: async wanted => { try { await (wanted ? ensureWorker() : removeWorker()); } finally { changed?.(); } },
    keepWorker: installedApp, off: switchedOff,
    awake: async () => { const lock = await navigator.wakeLock.request('screen'); return () => { void lock.release().catch(() => {}); }; }
  };
}
