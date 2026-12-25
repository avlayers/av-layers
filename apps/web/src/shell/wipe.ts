/** Deletes everything either app has stored on this device and reloads. */
import { define } from '../core/run.ts';
import { stopKeeping } from '../core/store/index.ts';

async function wipe(): Promise<void> {
  stopKeeping();
  localStorage.clear();
  /* first of all: a running worker would fill the caches again */
  const workers = (await navigator.serviceWorker?.getRegistrations()) ?? [];
  await Promise.all(workers.map(worker => worker.unregister()));
  const names = await caches.keys();
  await Promise.all(names.map(name => caches.delete(name)));
  for (const { name } of await indexedDB.databases()) if (name) indexedDB.deleteDatabase(name);
}
define({
  wipe() {
    void wipe().finally(() => location.replace(location.pathname));
  }
});
