/** Deletes all data of v1 and v2 on this device and reloads. */
import { define } from '@av/state';
import { PLACES, stopSaving, write } from '@av/state/store';
import { SHELL_PREFIX, WIPE_KEY } from '@av/versions';

/** The database of v1 with the saved areas. Firefox 124 and 125 cannot list databases. */
const KNOWN = ['av-packs'];
async function databases(): Promise<readonly string[]> {
  if (!('databases' in indexedDB)) return KNOWN;
  return (await indexedDB.databases()).flatMap(({ name }) => name ?? []);
}
async function wipe(): Promise<void> {
  /* a running download would write the database and the caches again */
  /* a page that cannot load the host never ran the engine either */
  await import('./offline.ts').then(({ stopAreas }) => stopAreas()).catch(() => {});
  stopSaving();
  localStorage.clear();
  write(localStorage, WIPE_KEY, String(Math.random()));
  /* Older v1 tabs reuse their previous list on a missing key. */
  write(localStorage, PLACES.key, '[]');
  /* before the caches, because a running worker would fill them again */
  const workers = (await navigator.serviceWorker?.getRegistrations()) ?? [];
  await Promise.all(workers.map(worker => worker.unregister()));
  const names = await caches.keys();
  await Promise.all(names.filter(name => !name.startsWith(SHELL_PREFIX)).map(name => caches.delete(name)));
  for (const name of await databases()) indexedDB.deleteDatabase(name);
}
define({
  wipe() {
    void wipe().finally(() => location.replace(location.pathname));
  }
});
