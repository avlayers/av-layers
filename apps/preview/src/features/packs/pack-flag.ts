import { PACKS_KEY } from '@av/versions';
import { readStored } from '../../platform/storage';

/** Set while the device holds a pack, so a visit without one never loads the packs chunk. */
export function hasPacks(): boolean {
  return readStored(PACKS_KEY) === '1';
}

/** Whether this browser can hold packs: a production build's worker serves them, from its caches and database. */
export const packsSupported = (): boolean => import.meta.env.PROD && 'serviceWorker' in navigator && typeof caches === 'object' && typeof indexedDB === 'object';

/** A controlling worker can serve a smaller tile span from a pack while a larger one needs the network. */
export function withoutPackWorker(): boolean {
  try { return !navigator.serviceWorker?.controller; }
  catch { return false; }
}

/** True when an active service worker controls this page and can serve cached packs across a reload. */
export function hasPackWorker(): boolean {
  try { return Boolean(navigator.serviceWorker?.controller); }
  catch { return false; }
}

/** A pack can retain a withdrawal after the worker loses its catalog. */
export function deviceWithdrawals(load: typeof import('@av/packs/parent').readWithdrawals) {
  if (hasPacks() && packsSupported()) return load();
}
