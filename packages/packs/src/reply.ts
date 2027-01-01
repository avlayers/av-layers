/** Marks the worker's stored copy of an API response (discovery, pack tiles, stored points, cached build files). */
export const DEVICE_HEADER = 'x-av-device';
/** Marks the worker's own 404 for something the device lacks, so a download never takes it for the API's. */
export const MISS_HEADER = 'x-av-miss';
/** Shared with pages checking for withdrawals before opening storage. */
export const PACK_DATABASE = 'av-packs';
/** Announces offline pack changes between tabs, the app, and the service worker. */
export const PACK_CHANNEL = 'av-packs';

/** Detect the worker's registry without creating one for a new profile. */
export async function hasPackRegistry(): Promise<boolean> {
  try {
    if ('databases' in indexedDB) return (await indexedDB.databases()).some(db => db.name === PACK_DATABASE);
    return !!navigator.serviceWorker?.controller;
  } catch {
    return false;
  }
}

/** The worker's answer for what the device lacks and the network could not give: the API's 404, which the loaders already handle. */
export const deviceMiss = (): Response => Response.json({ type: 'urn:windy-av:unknown-resource', title: 'unknown-resource', status: 404, detail: 'Not held on this device' },
  { status: 404, headers: { 'cache-control': 'no-store', [MISS_HEADER]: '1', 'access-control-expose-headers': MISS_HEADER } });
