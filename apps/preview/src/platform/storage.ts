export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** `localStorage`, which private modes and blocked storage make throw or absent: null when unavailable. */
export function safeStorage(): StorageLike | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/** `localStorage`, which private modes and blocked storage make throw or absent: a read gives null, a write lasts this page only. */
export function readStored(key: string): string | null {
  try { return safeStorage()?.getItem(key) ?? null; } catch { return null; }
}

/** Stores `value` under `key`; null removes it. */
export function writeStored(key: string, value: string | null): void {
  try {
    const storage = safeStorage();
    if (value === null) storage?.removeItem?.(key);
    else storage?.setItem(key, value);
  } catch { /* this page only */ }
}
