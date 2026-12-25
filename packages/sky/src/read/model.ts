/** The air of one hour. Heights are in m above the sea. */
import type { Hour, Storm } from '../hour.ts';

/** A layer between two heights, with its strength. */
export interface Band {
  readonly lo: number;
  readonly hi: number;
  readonly k: number;
}
export interface Lid extends Band {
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
  readonly guess: boolean;
}
export interface Heap extends Band {
  readonly cover: number;
  readonly kind: 'cumulus' | 'spread' | 'tower';
  readonly ice: boolean;
  /** Deep enough above strong lift to pull a glider in. */
  readonly suck: boolean;
}
export interface Wet {
  readonly rate: number;
  readonly kind: 'rain' | 'snow' | 'sleet' | 'glaze';
  /** Height at which snow melts; null if it does not. */
  readonly melts: number | null;
  readonly from: number;
}
interface Lift {
  readonly top: number;
  readonly climb: number;
  /** Thermals without clouds. */
  readonly blue: boolean;
  /** Torn by the wind. */
  readonly torn: boolean;
}
type Input = 'wind' | 'gust' | 'cloud' | 'rain' | 'storm' | 'levels' | 'lift';

export interface Air {
  readonly hour: Hour;
  readonly lids: readonly Lid[];
  /** Cloud layers to draw, without the cumulus and the fog. */
  readonly decks: readonly Deck[];
  /** All cloud layers, for the cloud check. */
  readonly layers: readonly Deck[];
  readonly heap: Heap | null;
  /** Cumulus base of the forecast at any height; null for none. */
  readonly cumulus: number | null;
  /** Top of the fog, or null. */
  readonly fog: number | null;
  /** Height bands with cloud in the forecast but without a level that shows its height. */
  readonly unplaced: readonly ('low' | 'mid')[];
  /** Cover of the high cloud above the levels of the model. */
  readonly veil: number;
  /** The greatest height with 0 °C, or the ground if it is below 0 °C at all heights. */
  readonly freeze: number | null;
  /** A warm layer above freezing ground, which causes freezing rain. */
  readonly nose: Band | null;
  readonly wet: Wet | null;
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
