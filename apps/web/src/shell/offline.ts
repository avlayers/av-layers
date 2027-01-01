/** The app's part of offline areas, which the engine of the live feed loads with itself. */
import type { OfflineHost } from '@av/feed/live';
import { knowsWifi } from '@av/state';
import { switchedOff } from '@av/packs/off';
import { localStore, read, write } from '@av/state/store';
import { PACKS_KEY, SHELL_CACHE } from '@av/versions';
import { holdReloads } from './reload.ts';
import { container } from './worker.ts';

/** Whether a worker serves the page, which offline areas need. */
const serving = (): boolean => !!container()?.controller;
/**
 * For offline areas: registers the worker, which claims the page, even on a metered link. Switched off, the page forgets its areas and
 * removes the worker and the app it stored.
 */
async function keepAreas(wanted: boolean): Promise<void> {
  const serviceWorker = container();
  if (!serviceWorker) return;
  if (wanted && !(await switchedOff())) {
    await serviceWorker.register('/sw.js', { scope: '/' });
    return;
  }
  write(localStore(), PACKS_KEY, null);
  for (const registration of await serviceWorker.getRegistrations()) await registration.unregister();
  await caches.delete(SHELL_CACHE);
}

let onServing: (() => void) | null = null;
let isWatching = false;
function watchServing(listen: (() => void) | null): void {
  onServing = listen;
  if (isWatching) return;
  isWatching = true;
  container()?.addEventListener('controllerchange', () => onServing?.());
}

let stop = async (): Promise<void> => {};
/** Stops every download and closes the database of the areas, if the engine runs. */
export const stopAreas = (): Promise<void> => stop();

export const host: OfflineHost = {
  worker: keepAreas,
  serving,
  watchServing,
  settings: { read: key => read(localStore(), key), write: (key, value) => void write(localStore(), key, value) },
  knowsWifi: knowsWifi(),
  holdReloads,
  stopWith: given => {
    stop = given;
  }
};
