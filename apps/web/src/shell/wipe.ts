/** Deletes all data of v1 and v2 on this device and reloads. */
import { define } from '../core/run.ts';
import { stopSaving } from '../core/store/index.ts';

/** The database of v1 with the saved areas. Firefox 124 and 125 cannot list databases. */
const KNOWN = ['av-packs'];
async function databases(): Promise<readonly string[]> {
  if (!('databases' in indexedDB)) return KNOWN;
  return (await indexedDB.databases()).flatMap(({ name }) => name ?? []);
}
async function wipe(): Promise<void> {
  stopSaving();
  localStorage.clear();
  /* before the caches, because a running worker would fill them again */
  const workers = (await navigator.serviceWorker?.getRegistrations()) ?? [];
  await Promise.all(workers.map(worker => worker.unregister()));
  const names = await caches.keys();
  await Promise.all(names.map(name => caches.delete(name)));
  for (const name of await databases()) indexedDB.deleteDatabase(name);
}
define({
  wipe() {
    void wipe().finally(() => location.replace(location.pathname));
  }
});
