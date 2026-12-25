/** A day as a list of things with a duration. */
import type { Air } from '../read/index.ts';

export type Kind =
  | 'lift'
  | 'lid'
  | 'deck'
  | 'heap'
  | 'fog'
  | 'veil'
  | 'rain'
  | 'snow'
  | 'sleet'
  | 'glaze'
  | 'storm'
  | 'wave'
  | 'sink'
  | 'shear'
  | 'icing'
  | 'front'
  | 'breeze'
  | 'outflow'
  | 'haze';

export type Facts = Readonly<Record<string, number | string | boolean>>;
/** One thing over time. The arrays have an entry per item of `hours`. Heights are in m above the sea. */
export interface Thing {
  readonly kind: Kind;
  readonly hours: readonly number[];
  readonly lo: readonly number[];
  readonly hi: readonly number[];
  readonly k: readonly number[];
  /** Additional facts: degrees for an inversion, cover for a cloud layer, old and new wind for a front. */
  readonly fact: Facts;
}
export interface Day {
  readonly airs: readonly Air[];
  readonly things: readonly Thing[];
}
