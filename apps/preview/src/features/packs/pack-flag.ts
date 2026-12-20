import { readStored } from '../../platform/storage';

export { SHELL_CACHE_PARTS } from './pack-shell';

/** Set while the device holds a pack, so a visit without one never loads the packs chunk. */
export function hasPacks(): boolean {
  return readStored('av.packs') === '1';
}

/** Whether this browser can hold packs: a production build's worker serves them, from its caches and database. */
export const packsSupported = (): boolean => import.meta.env.PROD && 'serviceWorker' in navigator && typeof caches === 'object' && typeof indexedDB === 'object';

/** A controlling worker can serve a smaller tile span from a pack while a larger one needs the network. */
export function withoutPackWorker(): boolean {
  try { return !navigator.serviceWorker?.controller; }
  catch { return false; }
}

/** A pack can retain a withdrawal after the worker loses its catalog. */
export function deviceWithdrawals(load: () => Promise<Pick<typeof import('./pack-store'), 'deviceDecisions' | 'openPackStore'>>) {
  if (hasPacks() && packsSupported()) return load().then(async ({ openPackStore, deviceDecisions }) => {
    const db = await openPackStore();
    try { return await deviceDecisions(db); }
    finally { db.close(); }
  });
}
