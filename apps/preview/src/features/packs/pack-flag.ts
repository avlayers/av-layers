/** Set while the device holds a pack, so a visit without one never loads the packs chunk. */
const FLAG = 'av.packs';

export function hasPacks(): boolean {
  try { return localStorage.getItem(FLAG) === '1'; } catch { return false; }
}

export function flagPacks(held: boolean): void {
  try { if (held) localStorage.setItem(FLAG, '1'); else localStorage.removeItem(FLAG); } catch { /* private mode */ }
}

/** Whether this browser can hold packs: a production build's worker serves them, from its caches and database. */
export const packsSupported = (): boolean => import.meta.env.PROD && 'serviceWorker' in navigator && typeof caches === 'object' && typeof indexedDB === 'object';

/** The worker's precache of the app's own files, as Workbox names it from these three parts. */
export const SHELL_CACHE_PARTS = { prefix: 'av', precache: 'shell', suffix: 'v1' };
export const SHELL_CACHE = `${SHELL_CACHE_PARTS.prefix}-${SHELL_CACHE_PARTS.precache}-${SHELL_CACHE_PARTS.suffix}`;
