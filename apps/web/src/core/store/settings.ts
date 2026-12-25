/**
 * Settings that are kept, and what each may be. What an older or a newer version of the app left behind, or something broken, counts as
 * not there, so no entry can keep the app from starting.
 */
import { PILOTS, WINGS, type Units } from '@av/pilot';
import { isLayer } from '../link/index.ts';
import type { State } from '../state.ts';
import { fieldsOf } from './shelf.ts';

type Fits = (value: unknown) => boolean;
type Table = Readonly<Record<string, Fits>>;
const flag: Fits = value => typeof value === 'boolean';
const oneOf =
  (...known: readonly string[]): Fits =>
  value =>
    typeof value === 'string' && known.includes(value);
const number =
  (least: number, most: number): Fits =>
  value =>
    typeof value === 'number' && value >= least && value <= most;
const all =
  (parts: Table): Fits =>
  value =>
    Object.entries(parts).every(([key, fits]) => fits(fieldsOf(value)[key]));
/** The same numbers as in an example, none of them wild. */
const numbersLike = (example: object): Fits =>
  all(Object.fromEntries(Object.keys(example).map(key => [key, number(0, 10_000)])));
const height: Fits = value => {
  const { kind, metres } = fieldsOf(value);
  if (kind === 'launch' || kind === 'top') return true;
  return (kind === 'sea' || kind === 'ground') && number(1, 9000)(metres);
};

export const SETTINGS = {
  pilot: oneOf(...Object.keys(PILOTS)),
  limits: numbersLike(PILOTS.local),
  wing: numbersLike(WINGS.std),
  wingId: oneOf(...Object.keys(WINGS)),
  theme: oneOf('stone', 'slate', 'chart', 'classic', 'sat'),
  model: value => value === null || typeof value === 'string',
  words: flag,
  keysOff: flag,
  above: flag
} satisfies Partial<Record<keyof State, Fits>>;
export const MAP_SETTINGS = {
  layer: value => typeof value === 'string' && isLayer(value),
  fade: number(0, 1),
  mark: oneOf('barb', 'arrow'),
  height,
  wind: flag,
  flow: flag,
  marks: flag,
  numbers: flag,
  peaks: flag,
  launches: flag,
  live: flag,
  airspace: flag,
  rain: flag,
  cloud: flag,
  meeting: flag,
  pressure: flag
} satisfies Partial<Record<keyof State['map'], Fits>>;
const isUnitSet = all({
  height: oneOf('m', 'ft'),
  distance: oneOf('km', 'mi'),
  wind: oneOf('km/h', 'mph', 'kt', 'm/s'),
  climb: oneOf('m/s', 'ft/min', 'kt'),
  temp: oneOf('°C', '°F')
});
export const isUnits = (value: unknown): value is Units => isUnitSet(value);

/** The entries of `from` that fit the table. */
export const fitting = (from: object, table: Table): object =>
  Object.fromEntries(Object.entries(from).filter(([key, value]) => Object.hasOwn(table, key) && table[key]!(value)));
