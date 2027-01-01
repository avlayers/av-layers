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
/** Missing is null. Inaccessible is undefined, so a failed sync never clears good data. */
export function tryRead(store: Store | null, key: string): string | null | undefined {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return undefined;
  }
}
export const read = (store: Store | null, key: string): string | null => tryRead(store, key) ?? null;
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
/** Parses an object. Any other text counts as empty. */
export const fieldsIn = (text: string | null): Fields => fieldsOf(parsed(text));
function list(text: string | null): readonly unknown[] {
  const rows = parsed(text);
  return Array.isArray(rows) ? rows : [];
}
/** Keep unrelated edits from other windows, including fields only the other version knows. */
export function mergeFields(base: unknown, own: unknown, latest: unknown): Fields {
  const before = fieldsOf(base);
  const local = fieldsOf(own);
  const merged = { ...fieldsOf(latest) };
  for (const key of Object.keys({ ...before, ...local })) {
    if (JSON.stringify(before[key]) !== JSON.stringify(local[key])) merged[key] = local[key];
  }
  return merged;
}
/** A stored list. Rows in an unknown format are written back unchanged. */
export class Rows<T> {
  private readonly rowIn: (row: unknown) => T | null;
  private unknown: readonly unknown[] = [];
  private isStored = false;
  constructor(rowIn: (row: unknown) => T | null) {
    this.rowIn = rowIn;
  }
  read(text: string | null): readonly T[] {
    this.isStored = text !== null;
    const rows: T[] = [];
    const unknown: unknown[] = [];
    for (const row of list(text)) {
      const value = this.rowIn(row);
      if (value === null) unknown.push(row);
      else rows.push(value);
    }
    this.unknown = unknown;
    return rows;
  }
  /** Apply this window's edits to the latest list. Unchanged and unrecognized rows come from storage. */
  merge(id: (value: T) => string): NonNullable<Entry['merge']> {
    const key = (row: unknown) => {
      const value = this.rowIn(row);
      return value === null ? undefined : id(value);
    };
    const byId = (text: string | null) => new Map(list(text).map(row => [key(row), row]));
    return (before, own, latest) => {
      const base = byId(before);
      const local = byId(own);
      // Start from the stored rows so a rename never resurrects a deletion in either window.
      const additions = new Map([...local].filter(([k]) => k !== undefined && !base.has(k)));
      const rest: unknown[] = [];
      for (const row of list(latest)) {
        const k = key(row);
        if (k === undefined || !local.has(k)) {
          if (k === undefined || !base.has(k)) rest.push(row);
          continue;
        }
        additions.delete(k);
        rest.push(mergeFields(base.get(k), local.get(k), row));
      }
      return JSON.stringify([...additions.values(), ...rest]);
    };
  }
  /** Null while there was never a row. */
  write(rows: readonly object[]): string | null {
    return rows.length || this.isStored ? JSON.stringify([...rows, ...this.unknown]) : null;
  }
}

/** An entry of the storage, and the part of the state that it contains. */
export interface Entry {
  readonly key: string;
  /** Read if there is no entry under `key`. */
  readonly formerKey?: string;
  /** The text for the current state; null to remove the entry. */
  write(): string | null;
  /** Reads a stored text into the state. Values that are missing or not valid are skipped. */
  read(text: string | null, store?: Store | null): void;
  /** A legacy field replaced by this entry. Only remove it after the replacement was saved. */
  readonly obsoleteKey?: string;
  /** Choose a backward-compatible encoding at write time, independently of local change detection. */
  forStorage?(text: string, store: Store | null): string;
  merge?(before: string | null, own: string | null, latest: string | null): string;
  /** All windows share the entry, so another one can change it. */
  readonly isShared?: true;
  /** Saved by the pilot. A failure to store it is reported. */
  readonly isUserData?: true;
}
