/** Creates a spot from a position and a name: its height, its direction, and its wind directions. */
import type { Fit } from '@av/sky';
import { angleBetween, compass, towards } from '@av/sky/math';
import { isClosedByName } from './bare.ts';
import type { Spot } from './facts.ts';
import { metresPerUnit, xy, type LatLon, type Pos } from './geo.ts';
import { range, slope, type Relief } from './relief.ts';

export interface Listed extends LatLon {
  readonly id: string;
  readonly name: string;
  readonly area: string;
  readonly kind: Spot['kind'];
  /** Listed height. Without it the height comes from the terrain. */
  readonly alt?: number;
  /** Listed wind directions, or those that the build estimated from the terrain (`guessed`). Without them they are estimated here. */
  readonly sectors?: readonly Fit[];
  readonly guessed?: boolean;
  /** Flat ground, such as a tow field: every wind direction is possible. */
  readonly flat?: boolean;
  /** Closed, according to the source; null if it does not say. Without a value the name decides. */
  readonly closed?: boolean | null;
  readonly page?: string;
}

/** Greatest gradient, and greatest difference in height within 900 m, of flat ground. */
const FLAT_GRADE = 0.07;
const FLAT_RISE = 130;

/** Heights at a tow field count from the field. */
export const isTowField = ({ flat, kind }: Pick<Spot, 'flat' | 'kind'>): boolean => flat && kind === 'launch';
/** Mean direction of the good sectors; null if they cancel each other out. */
export function facing(sectors: readonly Fit[]): number | null {
  let east = 0;
  let north = 0;
  sectors.forEach((fit, i) => {
    const [x, y] = towards(i * 45, fit * fit);
    east += x;
    north += y;
  });
  return Math.hypot(east, north) > 0.5 ? compass(east, north) : null;
}
/** Suitability of a wind direction, by its difference from the direction of the slope, degrees. */
function fitFor(off: number): Fit {
  if (off < 25) return 2;
  return off < 70 ? 1 : 0;
}
/** Sectors of a slope: directions straight at it are good, up to 70° beside it possible. */
const guess = (faces: number): Fit[] => Array.from({ length: 8 }, (_, i) => fitFor(angleBetween(i * 45, faces)));

/** Height and gradient at a place; null if the ground is not known. */
interface Surface {
  readonly ground: number;
  readonly faces: number;
  readonly grade: number;
}
function surfaceAt(relief: Relief, at: Pos): Surface | null {
  const ground = relief.at(...at);
  const incline = slope(relief, at);
  return ground === null || !incline ? null : { ground, ...incline };
}
/** Whether a place and its surroundings are flat; null if the ground is not known. */
function isField(relief: Relief, at: Pos, { ground, grade }: Surface): boolean | null {
  const around = range(relief, at, 900);
  return around && grade < FLAT_GRADE && Math.max(around.high - ground, ground - around.low) < FLAT_RISE;
}
type Winds = Pick<Spot, 'sectors' | 'guessed' | 'faces'>;
const ANY_WIND: Winds = { sectors: Array<Fit>(8).fill(2), guessed: false, faces: null };
/** Listed wind directions. */
function listedWinds({ sectors, guessed = false }: Listed, lie: Surface | null): Winds | null {
  if (!sectors?.some(fit => fit > 0)) return null;
  const isAny = sectors.every(fit => fit === 2);
  return { sectors, guessed, faces: isAny ? null : (facing(sectors) ?? lie?.faces ?? null) };
}

/** Null while the ground is not known. A place with a listed height and listed directions does not need it. */
export function spotOn(relief: Relief | null, place: Listed): Spot | null {
  const { id, name, area, lat, lon, kind, page, closed = false, guessed = true } = place;
  const at = xy(lat, lon);
  const lie = relief && surfaceAt(relief, at);
  const listed = listedWinds(place, lie);
  const alt = place.alt ?? (lie && Math.round(lie.ground / 5) * 5);
  if (alt === null || !(listed || lie)) return null;
  /* the surroundings matter only for places that are not listed */
  const flat = place.flat ?? (listed ? false : isField(relief!, at, lie!));
  if (flat === null) return null;
  const slopeWinds = (): Winds => ({ sectors: guess(lie!.faces), guessed, faces: lie!.faces });
  /* level ground between mountains has no direction of its own */
  const isLevel = flat || (!listed && kind !== 'launch' && lie!.grade < FLAT_GRADE);
  return {
    id,
    name,
    area,
    lat,
    lon,
    kind,
    at,
    flat,
    alt,
    closed: isClosedByName(name) || closed,
    ...(page ? { page } : {}),
    ...(isLevel ? ANY_WIND : (listed ?? slopeWinds()))
  };
}
/** Radius of the ground that `spotOn` needs, units. */
export const spotReach = (at: readonly [number, number]): number => 1000 / metresPerUnit(at[1]);
