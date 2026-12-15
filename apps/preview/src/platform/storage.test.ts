import { afterEach, describe, expect, it } from 'vitest';
import { readStored, safeStorage, writeStored, type StorageLike } from './storage';

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

function restoreLocalStorage(): void {
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
  } else {
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

function defineLocalStorage(descriptor: PropertyDescriptor): void {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...descriptor });
}

describe('platform/storage', () => {
  afterEach(() => {
    restoreLocalStorage();
  });

  it('reads, writes, and removes values when localStorage is available', () => {
    const entries = new Map<string, string>();
    const backing: StorageLike = {
      getItem: key => entries.get(key) ?? null,
      setItem: (key, value) => { entries.set(key, value); },
      removeItem: key => { entries.delete(key); }
    };
    defineLocalStorage({ value: backing, writable: true });

    expect(safeStorage()).toBe(backing);
    expect(readStored('k')).toBeNull();
    writeStored('k', 'v');
    expect(readStored('k')).toBe('v');
    writeStored('k', null);
    expect(readStored('k')).toBeNull();
  });

  it('returns null and no-ops when localStorage getter throws SecurityError', () => {
    defineLocalStorage({
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      }
    });

    expect(safeStorage()).toBeNull();
    expect(readStored('k')).toBeNull();
    expect(() => writeStored('k', 'v')).not.toThrow();
    expect(() => writeStored('k', null)).not.toThrow();
  });

  it('returns null and no-ops when localStorage is undefined or null', () => {
    for (const absent of [undefined, null]) {
      defineLocalStorage({ value: absent, writable: true });

      expect(safeStorage()).toBeNull();
      expect(readStored('k')).toBeNull();
      expect(() => writeStored('k', 'v')).not.toThrow();
      expect(() => writeStored('k', null)).not.toThrow();
    }
  });

  it('falls back silently when getItem, setItem, or removeItem throw SecurityError or QuotaExceededError', () => {
    for (const name of ['SecurityError', 'QuotaExceededError'] as const) {
      const throwing: StorageLike = {
        getItem: () => { throw new DOMException('blocked', name); },
        setItem: () => { throw new DOMException('blocked', name); },
        removeItem: () => { throw new DOMException('blocked', name); }
      };
      defineLocalStorage({ value: throwing, writable: true });

      expect(safeStorage()).toBe(throwing);
      expect(readStored('k')).toBeNull();
      expect(() => writeStored('k', 'v')).not.toThrow();
      expect(() => writeStored('k', null)).not.toThrow();
    }
  });
});
