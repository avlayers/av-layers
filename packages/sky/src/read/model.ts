/** What the air of one hour does. Heights are metres above sea level. */
import type { Hour, Storm } from '../hour.ts';

/** A layer between two heights, with how strong it is. */
export interface Band {
  readonly lo: number;
  readonly hi: number;
  readonly k: number;
}
export interface Lid extends Band {
  /** °C warmer at the top than at the bottom, and how well it holds, 0.25 to 1. */
  readonly gain: number;
  readonly strength: number;
  readonly onGround: boolean;
}
export interface Deck extends Band {
  /** Share of sky, 0–1 (= k). */
  readonly cover: number;
  readonly ice: boolean;
  readonly level: 'low' | 'mid' | 'high';
  /** The model gave no cover for this height, so total cover stands in. */
  readonly guess: boolean;
}
export interface Heap extends Band {
  readonly cover: number;
  readonly kind: 'cumulus' | 'spread' | 'tower';
  readonly ice: boolean;
  /** Deep enough over strong climbs to pull a glider in. */
  readonly suck: boolean;
}
export interface Wet {
  readonly rate: number;
  readonly kind: 'rain' | 'snow' | 'sleet' | 'glaze';
  /** Height where falling snow turns to rain; null if it does not. */
  readonly melts: number | null;
  readonly from: number;
}
interface Lift {
  readonly top: number;
  readonly climb: number;
  /** No clouds mark it. */
  readonly blue: boolean;
  /** Wind tears it. */
  readonly torn: boolean;
}
type Input = 'wind' | 'gust' | 'cloud' | 'rain' | 'storm' | 'levels' | 'lift';

export interface Air {
  readonly hour: Hour;
  readonly lids: readonly Lid[];
  /** Layers of cloud to draw: without those that are the cumulus, or the fog. */
  readonly decks: readonly Deck[];
  /** Every layer of cloud, for whoever could end up in one. */
  readonly layers: readonly Deck[];
  readonly heap: Heap | null;
  /** Base of the cumulus as the forecast has it, however low; null for none. */
  readonly cumulus: number | null;
  /** Top of the fog, or null. */
  readonly fog: number | null;
  /** Height bands the forecast covers with cloud, without a level that tells how high it is. */
  readonly unplaced: readonly ('low' | 'mid')[];
  /** High cloud above the levels the model gives us, share of sky. */
  readonly veil: number;
  /** Highest point where the air passes 0 °C, or the ground if it is freezing all the way up. */
  readonly freeze: number | null;
  /** A warm layer over freezing ground: rain that turns to ice. */
  readonly nose: Band | null;
  readonly wet: Wet | null;
  readonly storm: Storm | null;
  readonly wave: readonly Band[];
  readonly sink: readonly Band[];
  readonly shear: readonly Band[];
  readonly icing: readonly Band[];
  readonly lift: Lift | null;
  readonly haze: number;
  /** Inputs this hour does not have. */
  readonly missing: ReadonlySet<Input>;
}
