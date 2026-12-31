import { waitForRetry } from '@av/client/retry';
import { signal, type ReadonlySignal } from '@preact/signals';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { readStored, writeStored } from '../../platform/storage';
import { createLaunchPacks, createPacks, type Packs, type PacksState } from '@av/packs/session';
import { ensureWorker, removeWorker, switchedOff } from './worker-control';

const lowPriorityFetch: typeof fetch = (input, init) => fetch(input, { priority: 'low', ...init } as RequestInit);

/** Yield each pack request, including raw assets, while a foreground forecast loads. */
export function packFetch(foreground?: () => boolean): typeof fetch {
  return async (input, init) => {
    while (foreground?.()) await waitForRetry(100, init?.signal ?? AbortSignal.timeout(500));
    return lowPriorityFetch(input, init);
  };
}

/** `packs` with its state as a signal, which the components read. */
function withSignal<T extends Pick<Packs, 'state' | 'subscribe'>>(packs: T): Omit<T, 'state' | 'subscribe'> & { readonly state: ReadonlySignal<PacksState> } {
  const { state: read, subscribe, ...rest } = packs, state = signal(read());
  subscribe(next => { state.value = next; });
  return { ...rest, state };
}
export type BrowserPacks = ReturnType<typeof browserPacks>;

export function browserPacks(api: string, changed: () => void, foreground?: () => boolean) {
  return withSignal(createPacks(environment(api, packFetch(foreground), changed)));
}

export function launchPacks(api: string) {
  return withSignal(createLaunchPacks(environment(api, lowPriorityFetch)));
}

function environment(api: string, fetchImpl: typeof fetch, changed?: () => void): Parameters<typeof createPacks>[0] {
  return {
    api: api.replace(/\/+$/, ''), origin: window.location.origin, airspaceTag: AIRSPACE_TAG, caches, locks: navigator.locks, storage: navigator.storage,
    settings: { read: readStored, write: writeStored },
    fetch: fetchImpl,
    worker: async wanted => { try { await (wanted ? ensureWorker() : removeWorker()); } finally { changed?.(); } },
    off: switchedOff,
    awake: async () => { const lock = await navigator.wakeLock.request('screen'); return () => { void lock.release().catch(() => {}); }; }
  };
}
