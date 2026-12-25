/** What the air is like at one height: the reading under a finger. */
import type { Kind } from './day/index.ts';
import { airAt, windAt, type Air, type Band, type Lid } from './read/index.ts';
import { isStormy } from './rules.ts';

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
/** A lid is a line: pointing this close to it is enough, m. */
const NEAR_LID = 60;
export const lidAt = ({ lids }: Air, z: number): Lid | null =>
  lids.find(({ lo, hi }) => z >= lo - NEAR_LID && z <= hi + NEAR_LID) ?? null;

/** What there is at a height, the most telling thing first. */
function insideAt(air: Air, z: number): Kind[] {
  const { storm, heap, fog, icing, decks, wave, shear, lift, sink, wet } = air;
  const has = (list: readonly Band[]) => list.some(({ lo, hi }) => z >= lo && z <= hi);
  const climbing = lift !== null && z <= lift.top;
  const found: Partial<Record<Kind, boolean>> = {
    storm: isStormy(storm) && heap !== null && z >= heap.lo,
    fog: fog !== null && z <= fog,
    icing: has(icing),
    heap: heap !== null && has([heap]),
    deck: has(decks),
    lid: lidAt(air, z) !== null,
    wave: has(wave),
    shear: climbing && has(shear),
    lift: climbing,
    sink: has(sink)
  };
  const kinds = (Object.keys(found) as Kind[]).filter(kind => found[kind]);
  if (!wet || z > wet.from) return kinds;
  return [...kinds, wet.melts !== null && z > wet.melts ? 'snow' : wet.kind];
}
export function probe(air: Air, z: number): Probe {
  const { hour, lift } = air;
  const wind = windAt(hour, z);
  const at = airAt(hour, z);
  return {
    z,
    wind: wind && { speed: wind.speed, from: wind.from },
    temp: at?.temp ?? null,
    rh: at?.rh ?? null,
    climb: lift && z <= lift.top && z >= hour.ground ? lift.climb : null,
    inside: insideAt(air, z)
  };
}
