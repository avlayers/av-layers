/** The local storage of the browser. It can be blocked or full, and can contain data in any format. */
export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export function localStore(): Store | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}
export function read(store: Store | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
/** Null removes the entry. Returns false if the browser did not store it. */
export function write(store: Store | null, key: string, value: string | null): boolean {
  if (!store) return value === null;
  try {
    if (value === null) store.removeItem(key);
    else store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

type Fields = Readonly<Record<string, unknown>>;
export const fieldsOf = (value: unknown): Fields =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
function parsed(text: string | null): unknown {
  try {
    return JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
}
/** Parses an object or a list. Any other text counts as empty. */
export const fieldsIn = (text: string | null): Fields => fieldsOf(parsed(text));
export const listIn = (text: string | null): readonly unknown[] => {
  const list = parsed(text);
  return Array.isArray(list) ? list : [];
};

/** An entry of the storage, and the part of the state that it contains. */
export interface Entry {
  readonly key: string;
  /** Read if there is no entry under `key`. */
  readonly formerKey?: string;
  /** The text for the current state; null to remove the entry. */
  write(): string | null;
  /** Reads a stored text into the state. Values that are missing or not valid are skipped. */
  read(text: string | null): void;
  /** All windows share the entry, so another one can change it. */
  readonly isShared?: true;
  /** Saved by the pilot. A failure to store it is reported. */
  readonly isUserData?: true;
}
