/** Creates a spot from a position and a name: its height, its direction, and its wind directions. */
import { OCTANTS, OCTANT_DEG } from '@av/contracts/weather';
import type { Fit } from '@av/air';
import { angleBetween, compass, towards } from '@av/air/math';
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

/** Terrain estimates for unlisted launches (#1542). Grade alone can mistake the bottom of a valley for a field. */
const FLAT = { grade: 0.07, riseM: 130, radiusM: 900 } as const;
const HEIGHT_STEP_M = 5;
/** Request enough terrain for the rounded search radius. */
const SPOT_REACH_M = 1000;
const SECTOR = { count: OCTANTS, degrees: OCTANT_DEG, goodBelow: 25, possibleBelow: 70, minResultant: 0.5 } as const;

/** Heights at a tow field count from the field. */
export const isTowField = ({ flat, kind }: Pick<Spot, 'flat' | 'kind'>): boolean => flat && kind === 'launch';
/** Mean direction of the good sectors; null if they cancel each other out. */
export function facing(sectors: readonly Fit[]): number | null {
  let east = 0;
  let north = 0;
  sectors.forEach((fit, i) => {
    const [x, y] = towards(i * SECTOR.degrees, fit * fit);
    east += x;
    north += y;
  });
  return Math.hypot(east, north) > SECTOR.minResultant ? compass(east, north) : null;
}
/** Suitability of a wind direction, by its difference from the direction of the slope, degrees. */
function fitFor(off: number): Fit {
  if (off < SECTOR.goodBelow) return 2;
  return off < SECTOR.possibleBelow ? 1 : 0;
}
const guess = (faces: number): Fit[] =>
  Array.from({ length: SECTOR.count }, (_, i) => fitFor(angleBetween(i * SECTOR.degrees, faces)));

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
  const around = range(relief, at, FLAT.radiusM);
  return around && grade < FLAT.grade && Math.max(around.high - ground, ground - around.low) < FLAT.riseM;
}
type Winds = Pick<Spot, 'sectors' | 'guessed' | 'faces'>;
const ANY_WIND: Winds = { sectors: Array<Fit>(SECTOR.count).fill(2), guessed: false, faces: null };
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
  const alt = place.alt ?? (lie && Math.round(lie.ground / HEIGHT_STEP_M) * HEIGHT_STEP_M);
  if (alt === null || !(listed || lie)) return null;
  /* the surroundings matter only for places that are not listed */
  const flat = place.flat ?? (listed ? false : isField(relief!, at, lie!));
  if (flat === null) return null;
  const slopeWinds = (): Winds => ({ sectors: guess(lie!.faces), guessed, faces: lie!.faces });
  /* level ground between mountains has no direction of its own */
  const isLevel = flat || (!listed && kind !== 'launch' && lie!.grade < FLAT.grade);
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
export const spotReach = (at: readonly [number, number]): number => SPOT_REACH_M / metresPerUnit(at[1]);
