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
export function writeStored(key: string, value: string | null): boolean {
  try {
    const storage = safeStorage();
    if (!storage) return false;
    if (value === null) {
      if (!storage.removeItem) return false;
      storage.removeItem(key);
    } else storage.setItem(key, value);
    return true;
  } catch { return false; }
}

/** A clear action must not claim success when a blocked browser left the key behind. */
export function removeStored(storage: StorageLike | null, key: string): boolean {
  try {
    if (!storage?.removeItem) return false;
    storage.removeItem(key);
    return storage.getItem(key) === null;
  } catch { return false; }
}
