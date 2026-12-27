/** Remembers what was made for an object while the object exists. */
export function perObject<K extends object, V>(make: (key: K) => V): (key: K) => V {
  const made = new WeakMap<K, V>();
  return key => {
    if (!made.has(key)) made.set(key, make(key));
    return made.get(key)!;
  };
}

type Value = NonNullable<unknown>;
type Missing = null | undefined;
interface Entry<V> {
  readonly value: V;
  readonly inputs: readonly unknown[];
}
const NO_INPUTS: readonly unknown[] = [];
const isSame = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((input, i) => input === b[i]);

/** Results by key. Holds the last `count` used ones, and at most twice as many. */
export class Cache<K, V extends Value> {
  private readonly count: number;
  private current = new Map<K, Entry<V>>();
  private previous = new Map<K, Entry<V>>();
  constructor(count: number) {
    this.count = count;
  }
  get(key: K): V | undefined {
    return this.entryOf(key)?.value;
  }
  put(key: K, value: V): V {
    return this.store(key, { value, inputs: NO_INPUTS }).value;
  }
  /**
   * The result for a key, made on first use and again when one of `inputs` is not identical to the last time. `null` and `undefined` are not
   * stored.
   */
  of<R extends V | Missing>(key: K, make: () => R, inputs = NO_INPUTS): V | Extract<R, Missing> {
    const entry = this.entryOf(key);
    if (entry && isSame(entry.inputs, inputs)) return entry.value;
    const value = make();
    if (value !== null && value !== undefined) this.store(key, { value, inputs });
    return value as V | Extract<R, Missing>;
  }
  clear(): void {
    this.current.clear();
    this.previous.clear();
  }
  private entryOf(key: K): Entry<V> | undefined {
    const entry = this.current.get(key);
    if (entry) return entry;
    const older = this.previous.get(key);
    return older && this.store(key, older);
  }
  private store(key: K, entry: Entry<V>): Entry<V> {
    if (this.current.size >= this.count && !this.current.has(key)) {
      this.previous = this.current;
      this.current = new Map();
    }
    this.current.set(key, entry);
    return entry;
  }
}
