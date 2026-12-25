/** Turns a named point into a spot: how high it lies, which way it faces, which winds it works in. */
import { turn } from '@av/sky/math';
import { saysClosed } from './bare.ts';
import type { Fit, Spot } from './facts.ts';
import { metresPerUnit, xy, type LatLon, type Pos } from './geo.ts';
import { range, slope, type Relief } from './relief.ts';

export interface Listed extends LatLon {
  readonly id: string;
  readonly name: string;
  readonly area: string;
  readonly kind: Spot['kind'];
  /** Known height; otherwise the ground says. */
  readonly alt?: number;
  /** Winds somebody listed, or the build guessed from the terrain (`guessed`). Missing: guessed here. */
  readonly sectors?: readonly Fit[];
  readonly guessed?: boolean;
  /** A tow field or another place where any wind will do. */
  readonly flat?: boolean;
  /** Nobody may launch there, by what its source says about it; null where that is not known. Missing: only its name tells. */
  readonly closed?: boolean | null;
  readonly page?: string;
}

const RAD = Math.PI / 180;
/** Ground this gentle, with no more than this rise and fall within 900 m, is a field. */
const FLAT_GRADE = 0.07;
const FLAT_RISE = 130;

/** The direction the good sectors point to on average, or null when they cancel out. */
export function facing(sectors: readonly Fit[]): number | null {
  let east = 0;
  let north = 0;
  sectors.forEach((fit, i) => {
    east += Math.sin(i * 45 * RAD) * fit * fit;
    north += Math.cos(i * 45 * RAD) * fit * fit;
  });
  return Math.hypot(east, north) > 0.5 ? (Math.atan2(east, north) / RAD + 360) % 360 : null;
}
/** How well a wind this far off the slope's own direction works, degrees. */
function fitFor(off: number): Fit {
  if (off < 25) return 2;
  return off < 70 ? 1 : 0;
}
/** Sectors of a slope that faces `faces`: straight on is good, up to 70° off is possible. */
const guess = (faces: number): Fit[] => Array.from({ length: 8 }, (_, i) => fitFor(turn(i * 45, faces)));

/** What the ground says about a place: its height, and how it falls. null while it is not known. */
interface Lie {
  readonly ground: number;
  readonly faces: number;
  readonly grade: number;
}
function lieOf(relief: Relief, at: Pos): Lie | null {
  const ground = relief.at(...at);
  const fall = slope(relief, at);
  return ground === null || !fall ? null : { ground, ...fall };
}
/** A field is gentle, and so is what is around it. null while the ground around is not known. */
function isField(relief: Relief, at: Pos, { ground, grade }: Lie): boolean | null {
  const around = range(relief, at, 900);
  return around && grade < FLAT_GRADE && Math.max(around.high - ground, ground - around.low) < FLAT_RISE;
}
type Winds = Pick<Spot, 'sectors' | 'guessed' | 'faces'>;
const ANY_WIND: Winds = { sectors: Array<Fit>(8).fill(2), guessed: false, faces: null };
/** Winds somebody listed. */
function listedWinds({ sectors, guessed = false }: Listed, lie: Lie | null): Winds | null {
  if (!sectors?.some(fit => fit > 0)) return null;
  const isAny = sectors.every(fit => fit === 2);
  return { sectors, guessed, faces: isAny ? null : (facing(sectors) ?? lie?.faces ?? null) };
}

/** null while the ground there is not known. A place with a listed height and listed winds needs none. */
export function spotOn(relief: Relief | null, place: Listed): Spot | null {
  const { id, name, area, lat, lon, kind, page, closed = false, guessed = true } = place;
  const at = xy(lat, lon);
  const lie = relief && lieOf(relief, at);
  const listed = listedWinds(place, lie);
  const alt = place.alt ?? (lie && Math.round(lie.ground / 5) * 5);
  if (alt === null || !(listed || lie)) return null;
  /* only a place nobody listed has to show its surroundings */
  const flat = place.flat ?? (listed ? false : isField(relief!, at, lie!));
  if (flat === null) return null;
  const winds = listed ?? { sectors: guess(lie!.faces), guessed, faces: lie!.faces };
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
    closed: saysClosed(name) || closed,
    ...(page ? { page } : {}),
    ...(flat ? ANY_WIND : winds)
  };
}
/** The radius of ground `spotOn` needs, in world units. */
export const spotReach = (at: readonly [number, number]): number => 1000 / metresPerUnit(at[1]);
