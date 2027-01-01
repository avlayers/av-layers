/** Deletes device data across both apps. A blocked database needs the other tabs to close. */
import { define } from '@av/state';
import { PLACES, stopSaving, write } from '@av/state/store';
import { SHELL_PREFIX, WIPE_KEY } from '@av/versions';

function drop(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Blocked'));
  });
}
async function databases(): Promise<void> {
  if (!('indexedDB' in globalThis)) return;
  if (!('databases' in indexedDB)) return drop('av-packs');
  let names: string[];
  try {
    names = (await indexedDB.databases()).flatMap(({ name }) => name ?? []);
  } catch (error) {
    await drop('av-packs');
    throw error;
  }
  await all(names.map(drop));
}
/** Wait for the other deletions even if one has failed. */
async function all(jobs: readonly Promise<unknown>[]): Promise<void> {
  if ((await Promise.allSettled(jobs)).some(result => result.status === 'rejected')) throw new Error('Incomplete');
}
async function clearSettings(): Promise<void> {
  localStorage.clear();
  const marked = write(localStorage, WIPE_KEY, String(Math.random()));
  /* Older v1 tabs reuse their previous list on a missing key. */
  if (!write(localStorage, PLACES.key, '[]') || !marked) throw new Error('Storage');
}
async function unregister(): Promise<void> {
  const workers = (await navigator.serviceWorker?.getRegistrations()) ?? [];
  await all(workers.map(worker => worker.unregister()));
}
async function clearCaches(): Promise<void> {
  if (!('caches' in globalThis)) return;
  const names = await caches.keys();
  await all(names.filter(name => !name.startsWith(SHELL_PREFIX)).map(name => caches.delete(name)));
}
async function wipe(): Promise<void> {
  /* a running download would write the database and the caches again */
  /* a page that cannot load the host never ran the engine either */
  await import('./offline.ts').then(({ stopAreas }) => stopAreas()).catch(() => {});
  stopSaving();
  try {
    /* Stop the workers before deleting the caches they fill. */
    const first = await Promise.allSettled([clearSettings(), unregister()]);
    await all([clearCaches(), databases()]);
    if (first.every(result => result.status === 'fulfilled')) return;
  } catch {
    /* A failed deletion can be retried with the other tabs closed. */
  }
  if (confirm('Deletion incomplete. Close other Windmark tabs. Retry?')) return wipe();
}
let deleting = false;
define({
  wipe() {
    if (deleting) return;
    deleting = true;
    void wipe().finally(() => {
      deleting = false;
      location.replace(location.pathname);
    });
  }
});
