/** A day as things that last. */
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
/** One thing over time. The arrays run along `hours`; heights are metres above sea level. */
export interface Thing {
  readonly kind: Kind;
  readonly hours: readonly number[];
  readonly lo: readonly number[];
  readonly hi: readonly number[];
  readonly k: readonly number[];
  /** Extra facts for words and readouts: degrees for a lid, cover for a deck, old and new wind for a front. */
  readonly fact: Facts;
}
export interface Day {
  readonly airs: readonly Air[];
  readonly things: readonly Thing[];
}
