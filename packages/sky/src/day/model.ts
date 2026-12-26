/** A day as a list of features with a duration. */
import type { Air, Band, Deck, Inversion, Lift, Precipitation, ThermalCloud } from '../read/index.ts';

/** New air at the ground. */
export type Arrival = 'front' | 'breeze' | 'outflow';
export type Kind =
  | Arrival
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
  | 'haze';

type Fall = Band & Pick<Precipitation, 'melts'>;
/** The kinds that have more than heights and a value. */
interface Known {
  readonly lift: Band & Lift;
  readonly inversion: Inversion;
  readonly deck: Deck;
  readonly cumulus: ThermalCloud;
  readonly rain: Fall;
  readonly snow: Fall;
  readonly sleet: Fall;
  readonly 'freezing-rain': Fall;
}
/** The layer of each kind in one hour. */
export type Layers = { readonly [K in Kind]: K extends keyof Known ? Known[K] : Band };
/** One feature over time. The arrays have an entry per item of `hours`. Heights are in m above the sea. */
export interface Feature<K extends Kind = Kind> {
  readonly kind: K;
  readonly hours: readonly number[];
  readonly layers: readonly Layers[K][];
  /** Heights and values of the layers. */
  readonly lo: readonly number[];
  readonly hi: readonly number[];
  readonly values: readonly number[];
}
export interface Day {
  readonly airs: readonly Air[];
  readonly features: readonly Feature[];
}
