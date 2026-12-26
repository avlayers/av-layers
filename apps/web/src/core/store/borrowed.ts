/** Settings that a link sets. They are not stored: the storage keeps the value from before the link until the pilot chooses another one. */
type Values = Readonly<Record<string, unknown>>;
interface Borrowed {
  /** Before the link, and from it. */
  readonly own: unknown;
  readonly link: unknown;
}
const borrowed = new Map<string, Borrowed>();
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** `change` applies a link. `now` returns the current values by name. */
export function borrow(now: () => Values, change: () => void): void {
  const before = now();
  change();
  for (const [name, link] of Object.entries(now()))
    if (!isSame(link, before[name])) borrowed.set(name, { own: before[name], link });
}
export const endBorrowing = (): void => borrowed.clear();
/** The pilot has chosen this setting, perhaps with the value of the link. */
export const choose = (name: string): void => {
  borrowed.delete(name);
};
/** The value to store. A value that has changed since the link is the choice of the pilot from then on. */
export function ownValue<T>(name: string, value: T): T {
  const one = borrowed.get(name);
  if (!one) return value;
  if (isSame(value, one.link)) return one.own as T;
  choose(name);
  return value;
}
