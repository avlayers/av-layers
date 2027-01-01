import { signal, type ReadonlySignal } from '@preact/signals';
import { browserEnvironment, packFetch } from '@av/packs/browser';
import { createLaunchPacks, createPacks, type Packs, type PacksState } from '@av/packs/session';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { readStored, writeStored } from '../../platform/storage';
import { ensureWorker, removeWorker } from './worker-control';

/** `packs` with its state as a signal, which the components read. */
function withSignal<T extends Pick<Packs, 'state' | 'subscribe'>>(packs: T): Omit<T, 'state' | 'subscribe'> & { readonly state: ReadonlySignal<PacksState> } {
  const { state: read, subscribe, ...rest } = packs, state = signal(read());
  subscribe(next => { state.value = next; });
  return { ...rest, state };
}
export type BrowserPacks = ReturnType<typeof browserPacks>;

const environment = (api: string, fetch: typeof globalThis.fetch, changed?: () => void) => browserEnvironment({
  api, airspaceTag: AIRSPACE_TAG, fetch, settings: { read: readStored, write: writeStored },
  worker: wanted => (wanted ? ensureWorker() : removeWorker()), changed
});

export function browserPacks(api: string, changed: () => void, foreground?: () => boolean) {
  return withSignal(createPacks(environment(api, packFetch(foreground), changed)));
}

export function launchPacks(api: string) {
  return withSignal(createLaunchPacks(environment(api, packFetch())));
}
