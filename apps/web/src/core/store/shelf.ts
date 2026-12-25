/** The memory of the phone, which may be blocked, full, or hold what another version of the app left behind. */
export interface Shelf {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export function phone(): Shelf | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}
export function read(shelf: Shelf | null, key: string): string | null {
  try {
    return shelf?.getItem(key) ?? null;
  } catch {
    return null;
  }
}
/** null takes the entry away. False when the phone did not keep it. */
export function write(shelf: Shelf | null, key: string, value: string | null): boolean {
  if (!shelf) return value === null;
  try {
    if (value === null) shelf.removeItem(key);
    else shelf.setItem(key, value);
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
/** A text that should be an object, or a list. Anything else counts as empty. */
export const fieldsIn = (text: string | null): Fields => fieldsOf(parsed(text));
export const listIn = (text: string | null): readonly unknown[] => {
  const list = parsed(text);
  return Array.isArray(list) ? list : [];
};

/** One entry of the phone's memory, and the part of the state it holds. */
export interface Entry {
  readonly key: string;
  /** Former key, read while the entry does not exist under its own. */
  readonly formerKey?: string;
  /** The text for the state as it is now; null for nothing to keep. */
  write(): string | null;
  /** Takes over what the phone has, value by value: what is missing or makes no sense stays as it is. */
  read(text: string | null): void;
  /** Belongs to the pilot and not to this window: another window, or the old app, may change it meanwhile. */
  readonly isShared?: true;
  /** Kept on purpose, so the pilot has to hear of it when the phone does not keep it. */
  readonly isPrecious?: true;
}
