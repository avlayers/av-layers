/** Reads values that anybody may have written: each one that makes no sense stays as it is now. */
import { fieldsOf } from './shelf.ts';

export type Reader<T> = (value: unknown, now: T) => T;
export const flag: Reader<boolean> = (value, now) => (typeof value === 'boolean' ? value : now);
export const oneOf =
  <T extends string>(known: readonly T[]): Reader<T> =>
  (value, now) =>
    known.find(one => one === value) ?? now;
export const within =
  (least: number, most: number): Reader<number> =>
  (value, now) =>
    typeof value === 'number' && value >= least && value <= most ? value : now;
/** Every field by its own reader. */
export const each =
  <T extends object>(readers: { readonly [K in keyof T]: Reader<T[K]> }): Reader<T> =>
  (value, now) => {
    const fields = fieldsOf(value);
    const names = Object.keys(readers) as (keyof T & string)[];
    return Object.fromEntries(names.map(name => [name, readers[name](fields[name], now[name])])) as T;
  };
