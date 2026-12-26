/** A cut through the air along the wind over the start of the route, with its rotors and lens clouds. */
import { blank, mapReading, type AirColumn, type Reading } from '@av/feed';
import { bearing, latLon, step, windOver, type Pos } from '@av/pilot';
import type { Wind } from '@av/sky';
import { fullHour } from '../../core/clock.ts';
import { chosen, feed } from '../../core/feed.ts';
import { hourAt, weekOf } from '../../core/forecast.ts';
import { S } from '../../core/state.ts';

export interface Wave {
  readonly at: Pos;
  /** Wind direction, degrees. The left end of the cut is upwind. */
  readonly from: number;
  readonly columns: readonly AirColumn[];
}
/** Length of the cut, and the height of the wind it follows, m. */
const LENGTH = 26_000;
const STEER = 3200;
/** Wind at the current hour. */
export function windAt(at: Pos, z: number): Wind | null {
  const hour = hourAt(latLon(at), S.t);
  return hour ? windOver(hour, z) : null;
}
export function waveThrough(at: Pos): Reading<Wave> {
  const week = weekOf(latLon(at));
  if (week.state !== 'ready') return week;
  const wind = windAt(at, STEER);
  if (!wind) return blank('outside');
  const start = step(at, wind.from, LENGTH / 2);
  const end = step(at, wind.from + 180, LENGTH / 2);
  return mapReading(feed().cut(start, end, fullHour(S.t), chosen()), columns => ({
    at,
    from: bearing(at, start),
    columns
  }));
}

/** A place in the cut: metres from its start, and height. */
interface Place {
  readonly metres: number;
  readonly z: number;
}
/** The middle one of each group of neighbours. */
function groups(columns: readonly AirColumn[], heightOf: (column: AirColumn) => number | null): readonly Place[] {
  const all: Place[][] = [[]];
  for (const column of columns) {
    const z = heightOf(column);
    if (z === null) all.push([]);
    else all.at(-1)!.push({ metres: column.metres, z });
  }
  return all.filter(group => group.length).map(group => group[group.length >> 1]!);
}
/** A rotor: air that flows back at this speed, m/s, up to this height above the ground, m. */
const BACK = -0.5;
const ROTOR = 1600;
/** Height of its sign above the ground, m. */
const CURL = 350;
export const rotorsIn = (columns: readonly AirColumn[]): readonly Place[] =>
  groups(columns, ({ ground, z, along }) => {
    const low = z.findIndex((height, i) => (along[i] ?? 0) < BACK && height - (ground ?? 0) < ROTOR);
    return low < 0 ? null : (ground ?? z[low]!) + CURL;
  });
/** Humidity of a lens cloud, %, and its least height, m. */
const CLOUDS = 90;
const LENS = 2600;
export const lensesIn = (columns: readonly AirColumn[]): readonly Place[] =>
  groups(columns, ({ z, humidity }) => z.find((height, i) => height > LENS && (humidity[i] ?? 0) >= CLOUDS) ?? null);
