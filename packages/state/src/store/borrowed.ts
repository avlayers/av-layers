/** A link applies for this visit. Storage keeps the pilot's own settings until they choose another one. */
type Values = Readonly<Record<string, unknown>>;
interface Borrowed {
  /** The pilot's preference can change in another tab. */
  own: unknown;
  readonly link: unknown;
}
const borrowed = new Map<string, Borrowed>();
export const clearBorrowed = (): void => borrowed.clear();
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** `change` applies a link. `now` returns the current values by name. */
export function borrow(now: () => Values, change: () => void): void {
  const before = now();
  change();
  for (const [name, link] of Object.entries(now()))
    if (!isSame(link, before[name])) borrowed.set(name, { own: before[name], link });
}
/** The pilot has chosen this setting, perhaps with the value of the link. */
export const choose = (name: string): void => {
  borrowed.delete(name);
};
/** A change in another window updates the stored preference underneath an active link. */
export function receive<T>(name: string, current: T, stored: T | undefined): T {
  if (stored === undefined) return current;
  const one = borrowed.get(name);
  if (!one) return stored;
  one.own = stored;
  return current;
}
/** The value to store. A value that has changed since the link is the choice of the pilot from then on. */
export function ownValue<T>(name: string, value: T): T {
  const one = borrowed.get(name);
  if (!one) return value;
  if (isSame(value, one.link)) return one.own as T;
  choose(name);
  return value;
}
