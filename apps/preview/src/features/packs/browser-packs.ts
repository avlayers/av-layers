import { waitForRetry } from '@av/client/retry';
import { createLaunchPacks, createPacks } from './packs';
import { installedApp } from './pack-flag';
import { ensureWorker, removeWorker, switchedOff } from './worker-control';

/** Yield each pack request, including raw assets, while a foreground forecast loads. */
export function packFetch(foreground?: () => boolean): typeof fetch {
  return async (input, init) => {
    while (foreground?.()) await waitForRetry(100, init?.signal ?? AbortSignal.timeout(500));
    return fetch(input, { priority: 'low', ...init } as RequestInit);
  };
}

export function browserPacks(api: string, changed: () => void, foreground?: () => boolean) {
  return createPacks(environment(api, changed, foreground));
}

export function launchPacks(api: string) {
  return createLaunchPacks(environment(api));
}

function environment(api: string, changed?: () => void, foreground?: () => boolean): Parameters<typeof createPacks>[0] {
  return {
    api: api.replace(/\/+$/, ''), origin: window.location.origin, caches, locks: navigator.locks, storage: navigator.storage,
    fetch: packFetch(foreground),
    worker: async wanted => { try { await (wanted ? ensureWorker() : removeWorker()); } finally { changed?.(); } },
    keepWorker: installedApp, off: switchedOff,
    awake: async () => { const lock = await navigator.wakeLock.request('screen'); return () => { void lock.release().catch(() => {}); }; }
  };
}
