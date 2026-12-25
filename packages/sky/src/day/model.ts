/** A day as a list of features with a duration. */
import type { Air } from '../read/index.ts';

export type Kind =
  | 'lift'
  | 'inversion'
  | 'deck'
  | 'cumulus'
  | 'fog'
  | 'high-cloud'
  | 'rain'
  | 'snow'
  | 'sleet'
  | 'freezing-rain'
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
/** One feature over time. The arrays have an entry per item of `hours`. Heights are in m above the sea. */
export interface Feature {
  readonly kind: Kind;
  readonly hours: readonly number[];
  readonly lo: readonly number[];
  readonly hi: readonly number[];
  readonly values: readonly number[];
  /** Additional facts: degrees for an inversion, cover for a cloud layer, old and new wind for a front. */
  readonly facts: Facts;
}
export interface Day {
  readonly airs: readonly Air[];
  readonly features: readonly Feature[];
}
