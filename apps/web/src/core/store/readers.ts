/** Readers for stored values. A value that is not valid is replaced by the current one. */
import { isWithin, type ValueRange } from '@av/pilot';
import { fieldsOf } from './storage.ts';

export type Reader<T> = (value: unknown, now: T) => T;
export const flag: Reader<boolean> = (value, now) => (typeof value === 'boolean' ? value : now);
export const oneOf =
  <T extends string>(known: readonly T[]): Reader<T> =>
  (value, now) =>
    known.find(one => one === value) ?? now;
export const within =
  (range: ValueRange): Reader<number> =>
  (value, now) =>
    typeof value === 'number' && isWithin(value, range) ? value : now;
/** An object with a reader for every field. */
export const each =
  <T extends object>(readers: { readonly [K in keyof T]: Reader<T[K]> }): Reader<T> =>
  (value, now) => {
    const fields = fieldsOf(value);
    const names = Object.keys(readers) as (keyof T & string)[];
    return Object.fromEntries(names.map(name => [name, readers[name](fields[name], now[name])])) as T;
  };
