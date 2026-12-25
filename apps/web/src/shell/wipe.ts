/** Clears all that either app has put on this phone, and starts over as on a first visit. */
import { define } from '../core/run.ts';
import { stopKeeping } from '../core/store/index.ts';

async function wipe(): Promise<void> {
  stopKeeping();
  localStorage.clear();
  const names = await caches.keys();
  await Promise.all(names.map(name => caches.delete(name)));
  for (const { name } of await indexedDB.databases()) if (name) indexedDB.deleteDatabase(name);
}
define({
  wipe() {
    void wipe().finally(() => location.replace(location.pathname));
  }
});
