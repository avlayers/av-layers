/** The air at one height, for the values at a touch. */
import type { Kind } from './day/index.ts';
import { airAt, windAt, type Air, type Band, type Inversion } from './read/index.ts';
import { isStormy } from './rules.ts';

interface Probe {
  readonly z: number;
  readonly wind: { readonly speed: number; readonly from: number } | null;
  readonly temp: number | null;
  /** Relative humidity, 0 to 1. */
  readonly rh: number | null;
  /** Climb rate if the height is within the lift, m/s. */
  readonly climb: number | null;
  /** Features at this height, most important first. */
  readonly kinds: readonly Kind[];
}
/** An inversion is drawn as a line, so a touch this close to it counts, m. */
const INVERSION_MARGIN = 60;
export const inversionAt = ({ inversions }: Air, z: number): Inversion | null =>
  inversions.find(({ lo, hi }) => z >= lo - INVERSION_MARGIN && z <= hi + INVERSION_MARGIN) ?? null;

/** The features at a height, most important first. */
function kindsAt(air: Air, z: number): Kind[] {
  const { storm, thermalCloud, fog, icing, decks, wave, shear, lift, sink, precipitation } = air;
  const has = (list: readonly Band[]) => list.some(({ lo, hi }) => z >= lo && z <= hi);
  const climbing = lift !== null && z <= lift.top;
  const found: Partial<Record<Kind, boolean>> = {
    storm: isStormy(storm) && thermalCloud !== null && z >= thermalCloud.lo,
    fog: fog !== null && z <= fog,
    icing: has(icing),
    cumulus: thermalCloud !== null && has([thermalCloud]),
    deck: has(decks),
    inversion: inversionAt(air, z) !== null,
    wave: has(wave),
    shear: climbing && has(shear),
    lift: climbing,
    sink: has(sink)
  };
  const kinds = (Object.keys(found) as Kind[]).filter(kind => found[kind]);
  if (!precipitation || z > precipitation.from) return kinds;
  return [...kinds, precipitation.melts !== null && z > precipitation.melts ? 'snow' : precipitation.kind];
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
    kinds: kindsAt(air, z)
  };
}
