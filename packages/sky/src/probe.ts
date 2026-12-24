/** What the air is like at one height: the reading under a finger. */
import type { Kind } from './day.ts';
import { airAt, windAt, type Air } from './read.ts';

interface Probe {
  readonly z: number;
  readonly wind: { readonly speed: number; readonly from: number } | null;
  readonly temp: number | null;
  /** Relative humidity, 0–1. */
  readonly rh: number | null;
  /** Climb if this height is inside the lift, m/s. */
  readonly climb: number | null;
  /** What you are pointing at, the most telling thing first. */
  readonly inside: readonly Kind[];
}
export function probe(air: Air, z: number): Probe {
  const h = air.hour,
    w = windAt(h, z),
    a = airAt(h, z),
    near = 60,
    has = (list: readonly { lo: number; hi: number }[], pad = 0) => list.some(b => z >= b.lo - pad && z <= b.hi + pad),
    inside: Kind[] = [];
  if ((air.storm ?? 0) >= 2 && air.heap && z >= air.heap.lo) inside.push('storm');
  if (air.fog !== null && z <= air.fog) inside.push('fog');
  if (has(air.icing)) inside.push('icing');
  if (air.heap && z >= air.heap.lo && z <= air.heap.hi) inside.push('heap');
  if (has(air.decks)) inside.push('deck');
  if (has(air.lids, near)) inside.push('lid');
  if (has(air.wave)) inside.push('wave');
  if (has(air.shear) && air.lift && z <= air.lift.top) inside.push('shear');
  if (air.lift && z <= air.lift.top) inside.push('lift');
  if (has(air.sink)) inside.push('sink');
  if (air.wet && z <= air.wet.from) inside.push(air.wet.melts !== null && z > air.wet.melts ? 'snow' : air.wet.kind);
  return {
    z,
    wind: w && { speed: w.speed, from: w.from },
    temp: a?.temp ?? null,
    rh: a?.rh ?? null,
    climb: air.lift && z <= air.lift.top && z >= h.ground ? air.lift.climb : null,
    inside
  };
}
