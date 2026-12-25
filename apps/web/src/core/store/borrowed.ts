/** Values that a link sets. They are not stored: the storage keeps the value from before the link until the pilot changes it. */
type Values = Readonly<Record<string, unknown>>;
let borrowed: { readonly own: Values; readonly link: Values } | null = null;
/** `change` applies a link. `now` returns the current values by name. */
export function borrow(now: () => Values, change: () => void): void {
  const own = now();
  change();
  borrowed = { own, link: now() };
}
export function endBorrowing(): void {
  borrowed = null;
}
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** The value to store. */
export const ownValue = <T>(name: string, value: T): T =>
  borrowed && isSame(value, borrowed.link[name]) ? (borrowed.own[name] as T) : value;
