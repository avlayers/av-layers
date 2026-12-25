/** The air cut open along the wind through the start of the route, and what turns over or clouds in it. */
import { blank, mapReading, type AirColumn, type Reading } from '@av/feed';
import { bearing, latLon, step, windOver, type Blow, type Pos } from '@av/pilot';
import { S } from '../../core/state.ts';
import { chosen, feed, fullHour, hourAt, weekOf } from '../../core/world.ts';

export interface Wave {
  readonly at: Pos;
  /** Where the wind comes from, degrees: the left end of the cut. */
  readonly from: number;
  readonly columns: readonly AirColumn[];
}
/** Length of the cut, and the height whose wind says which way it runs, m. */
const LENGTH = 26_000;
const STEER = 3200;
/** Wind of the hour on the screen. */
export function windAt(at: Pos, z: number): Blow | null {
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
/** One mark for each group of neighbours: the middle one of them. */
function groups(columns: readonly AirColumn[], heightOf: (column: AirColumn) => number | null): readonly Place[] {
  const all: Place[][] = [[]];
  for (const column of columns) {
    const z = heightOf(column);
    if (z === null) all.push([]);
    else all.at(-1)!.push({ metres: column.metres, z });
  }
  return all.filter(group => group.length).map(group => group[group.length >> 1]!);
}
/** Air that flows backwards this fast, m/s, this near the ground, m, turns over. */
const BACK = -0.5;
const ROTOR = 1600;
/** Its curl is drawn this far over the ground, m. */
const CURL = 350;
export const rotorsIn = (columns: readonly AirColumn[]): readonly Place[] =>
  groups(columns, ({ ground, z, along }) => {
    const low = z.findIndex((height, i) => (along[i] ?? 0) < BACK && height - (ground ?? 0) < ROTOR);
    return low < 0 ? null : (ground ?? z[low]!) + CURL;
  });
/** Humidity from which a wave clouds, %, and the least height of its lens, m. */
const CLOUDS = 90;
const LENS = 2600;
export const lensesIn = (columns: readonly AirColumn[]): readonly Place[] =>
  groups(columns, ({ z, humidity }) => z.find((height, i) => height > LENS && (humidity[i] ?? 0) >= CLOUDS) ?? null);
