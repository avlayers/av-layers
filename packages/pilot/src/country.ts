/** The country below a flight, and the air over it. */
import type { AirAt } from './facts.ts';
import type { Pos } from './geo.ts';

export interface Country {
  /** m above the sea; null if it is not known. */
  readonly groundAt: (at: Pos) => number | null;
  /** Null if it is not known. */
  readonly airAt: (at: Pos, t: number) => AirAt | null;
}
