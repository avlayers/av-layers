/** The air of one hour. Heights are in m above the sea. */
import type { Mixed } from '../climb.ts';
import type { Hour, Storm } from '../hour.ts';

/** A layer between two heights, with its strength. */
export interface Band {
  readonly lo: number;
  readonly hi: number;
  readonly value: number;
}
export interface Inversion extends Band {
  /** Increase in temperature, °C, and stability, 0.25 to 1. */
  readonly gain: number;
  readonly strength: number;
  readonly onGround: boolean;
}
export interface Deck extends Band {
  /** Cover, 0 to 1 (= k). */
  readonly cover: number;
  readonly ice: boolean;
  readonly level: 'low' | 'mid' | 'high';
  /** The model has no cover for this height, so this is the total cover. */
  readonly isEstimate: boolean;
  /** Thin broken cloud in a wave: a lens cloud. */
  readonly isLens?: true;
}
export interface ThermalCloud extends Band {
  readonly cover: number;
  readonly kind: 'cumulus' | 'spread' | 'tower';
  readonly ice: boolean;
  /** Deep enough above strong lift to pull a glider in. */
  readonly cloudSuck: boolean;
}
export interface Precipitation {
  readonly rate: number;
  readonly kind: 'rain' | 'snow' | 'sleet' | 'freezing-rain';
  /** Height at which snow melts; null if it does not. */
  readonly melts: number | null;
  readonly from: number;
}
export interface Lift {
  readonly top: number;
  /** The greatest climb rate. */
  readonly climb: number;
  readonly mixed: Mixed;
  /** Torn by the wind. */
  readonly torn: boolean;
}
/** Cloud of the forecast that no level shows, so its height is not known. */
interface Unplaced {
  /** Cover, 0 to 1. */
  readonly cover: number;
  /** Its least height, m above the sea; −Infinity for low cloud. */
  readonly from: number;
  /** The forecast has no value for this band, only the total cover. */
  readonly canBeHigh: boolean;
}
type Input = 'wind' | 'gust' | 'cloud' | 'rain' | 'storm' | 'levels' | 'lift';

export interface Air {
  readonly hour: Hour;
  readonly inversions: readonly Inversion[];
  /** Cloud layers to draw, without the cumulus and the fog. */
  readonly decks: readonly Deck[];
  /** All cloud layers, for the cloud check. */
  readonly layers: readonly Deck[];
  readonly thermalCloud: ThermalCloud | null;
  /** Cumulus base of the forecast at any height; null for none. */
  readonly cumulus: number | null;
  /** Base of the lowest cloud: the cumulus, or a layer of more than a few clouds. Fog and high cloud do not count. Null for none. */
  readonly cloudBase: number | null;
  /** Top of the fog, or null. */
  readonly fog: number | null;
  readonly unplaced: readonly Unplaced[];
  /** Cover of the high cloud above the levels of the model. */
  readonly highCloud: number;
  /** The greatest height with 0 °C, or the ground if it is below 0 °C at all heights. */
  readonly freezingLevel: number | null;
  readonly precipitation: Precipitation | null;
  readonly storm: Storm | null;
  readonly wave: readonly Band[];
  readonly sink: readonly Band[];
  readonly shear: readonly Band[];
  readonly icing: readonly Band[];
  readonly lift: Lift | null;
  readonly haze: number;
  /** Values that this hour does not have. */
  readonly missing: ReadonlySet<Input>;
}
