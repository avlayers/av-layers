/** Turns a named point into a spot: how high it lies, which way it faces, which winds it works in. */
import { isClosed } from './bare.ts';
import type { Fit, Spot } from './facts.ts';
import { metresPerUnit, xy, type LatLon } from './geo.ts';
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
  readonly page?: string;
}

const RAD = Math.PI / 180;
/** Ground this gentle, with no more than this rise and fall within 900 m, is a field. */
const FLAT_GRADE = 0.07;
const FLAT_RISE = 130;
const apart = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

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
/** Sectors of a slope that faces `faces`: straight on is good, up to 70° off is possible. */
const guess = (faces: number): Fit[] =>
  Array.from({ length: 8 }, (_, i) => {
    const off = apart(i * 45, faces);
    return off < 25 ? 2 : off < 70 ? 1 : 0;
  });

/** null while the ground there is not known yet. */
export function spotOn(relief: Relief, place: Listed): Spot | null {
  const at = xy(place.lat, place.lon);
  const ground = relief.at(...at);
  const lie = slope(relief, at);
  if (ground === null || !lie) return null;
  const listed = place.sectors && !place.sectors.every(fit => fit === 0) ? place.sectors : null;
  /* only a place nobody listed has to show its surroundings: is this a field? */
  const near = place.flat === undefined && !listed ? range(relief, at, 900) : null;
  if (place.flat === undefined && !listed && !near) return null;
  const flat =
    place.flat ??
    (near !== null && lie.grade < FLAT_GRADE && Math.max(near.high - ground, ground - near.low) < FLAT_RISE);
  const open = flat || (listed?.every(fit => fit === 2) ?? false);
  const { id, name, area, lat, lon, kind } = place;
  return {
    id,
    name,
    area,
    lat,
    lon,
    kind,
    at,
    flat,
    alt: place.alt ?? Math.round(ground / 5) * 5,
    sectors: flat ? Array<Fit>(8).fill(2) : (listed ?? guess(lie.faces)),
    guessed: !flat && (place.guessed ?? !listed),
    faces: open ? null : ((listed && facing(listed)) ?? lie.faces),
    closed: isClosed(name),
    ...(place.page ? { page: place.page } : {})
  };
}
/** The radius of ground `spotOn` needs, in world units. */
export const spotReach = (at: readonly [number, number]): number => 1000 / metresPerUnit(at[1]);
