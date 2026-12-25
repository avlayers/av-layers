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
/** null takes the entry away. */
export function write(shelf: Shelf | null, key: string, value: string | null): void {
  try {
    if (value === null) shelf?.removeItem(key);
    else if (shelf?.getItem(key) !== value) shelf?.setItem(key, value);
  } catch {
    /* full or blocked: the next visit starts without it */
  }
}

type Fields = Readonly<Record<string, unknown>>;
export const fieldsOf = (value: unknown): Fields => (value && typeof value === 'object' ? (value as Fields) : {});
function parsed(text: string | null): unknown {
  try {
    return JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
}
/** An entry that should be an object, or a list of them. Anything else counts as empty. */
export const readFields = (shelf: Shelf | null, key: string): Fields => fieldsOf(parsed(read(shelf, key)));
export const readList = (shelf: Shelf | null, key: string): readonly Fields[] => {
  const list = parsed(read(shelf, key));
  return Array.isArray(list) ? list.map(fieldsOf) : [];
};
