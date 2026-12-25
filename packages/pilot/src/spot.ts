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

/** A field is gentle, and so is what is around it. null while the ground around is not known. */
function isField(relief: Relief, at: Pos, ground: number, grade: number): boolean | null {
  const around = range(relief, at, 900);
  return around && grade < FLAT_GRADE && Math.max(around.high - ground, ground - around.low) < FLAT_RISE;
}

/** null while the ground there is not known yet. */
export function spotOn(relief: Relief, place: Listed): Spot | null {
  const { id, name, area, lat, lon, kind, page, closed = false } = place;
  const at = xy(lat, lon);
  const ground = relief.at(...at);
  const lie = slope(relief, at);
  if (ground === null || !lie) return null;
  const listed = place.sectors?.some(fit => fit > 0) ? place.sectors : null;
  /* only a place nobody listed has to show its surroundings */
  const flat = place.flat ?? (listed ? false : isField(relief, at, ground, lie.grade));
  if (flat === null) return null;
  const spot = {
    id,
    name,
    area,
    lat,
    lon,
    kind,
    at,
    flat,
    alt: place.alt ?? Math.round(ground / 5) * 5,
    closed: saysClosed(name) || closed,
    ...(page ? { page } : {})
  };
  if (flat) return { ...spot, sectors: Array<Fit>(8).fill(2), guessed: false, faces: null };
  const guessed = place.guessed ?? !listed;
  if (!listed) return { ...spot, sectors: guess(lie.faces), guessed, faces: lie.faces };
  const any = listed.every(fit => fit === 2);
  return { ...spot, sectors: listed, guessed, faces: any ? null : (facing(listed) ?? lie.faces) };
}
/** The radius of ground `spotOn` needs, in world units. */
export const spotReach = (at: readonly [number, number]): number => 1000 / metresPerUnit(at[1]);
