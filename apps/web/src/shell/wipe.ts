/** Deletes all data of v1 and v2 on this device and reloads. */
import { WIPE_KEY } from '@av/versions';
import { define } from '../core/run.ts';
import { stopSaving } from '../core/store/index.ts';
import { PLACES } from '../core/store/places.ts';
import { write } from '../core/store/storage.ts';

/** The caches with the files of the app itself. They stay, so that v1 still opens offline if it is open in another window. */
const APP_FILES = 'av-shell';
/** The database of v1 with the saved areas. Firefox 124 and 125 cannot list databases. */
const KNOWN = ['av-packs'];
async function databases(): Promise<readonly string[]> {
  if (!('databases' in indexedDB)) return KNOWN;
  return (await indexedDB.databases()).flatMap(({ name }) => name ?? []);
}
async function wipe(): Promise<void> {
  stopSaving();
  localStorage.clear();
  write(localStorage, WIPE_KEY, String(Math.random()));
  /* Older v1 tabs reuse their previous list on a missing key. */
  write(localStorage, PLACES.key, '[]');
  /* before the caches, because a running worker would fill them again */
  const workers = (await navigator.serviceWorker?.getRegistrations()) ?? [];
  await Promise.all(workers.map(worker => worker.unregister()));
  const names = await caches.keys();
  await Promise.all(names.filter(name => !name.startsWith(APP_FILES)).map(name => caches.delete(name)));
  for (const name of await databases()) indexedDB.deleteDatabase(name);
}
define({
  wipe() {
    void wipe().finally(() => location.replace(location.pathname));
  }
});
