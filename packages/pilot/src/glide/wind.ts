/** The wind over an area, for the search and the flight of a glide. */
import { windAt, type WindColumn } from '@av/sky';
import type { Pos } from '../geo.ts';

/** m/s to the east and to the north. */
type Blow = readonly [east: number, north: number];
/** The wind over an area at every height. */
export interface AreaWind {
  /** At a height above the sea, m. Null where it is not known. */
  at(x: number, y: number, z: number): Blow | null;
}

/** Height of a level with one wind, m. */
const LEVEL = 25;
type Levels = (z: number) => Blow | null;
const known = new WeakMap<WindColumn, Levels>();
/** Every level of a column is read once. */
function levelsOf(column: WindColumn): Levels {
  const held = known.get(column);
  if (held) return held;
  const levels = new Map<number, Blow | null>();
  const made: Levels = z => {
    const level = Math.round(z / LEVEL);
    if (!levels.has(level)) {
      const wind = windAt(column, level * LEVEL);
      levels.set(level, wind && [wind.u, wind.v]);
    }
    return levels.get(level)!;
  };
  known.set(column, made);
  return made;
}

/** Places this far apart have different columns, world units: about 1 km. */
const APART = 14;
/** The wind from a column of winds at every place. Each column is read once. */
export function windFromColumns(columnAt: (at: Pos) => WindColumn | null | undefined): AreaWind {
  const columns = new Map<string, Levels | null>();
  const read = (at: Pos): Levels | null => {
    const column = columnAt(at);
    return column ? levelsOf(column) : null;
  };
  return {
    at(x, y, z) {
      const [i, j] = [Math.round(x / APART), Math.round(y / APART)];
      const key = `${i},${j}`;
      if (!columns.has(key)) columns.set(key, read([i * APART, j * APART]));
      return columns.get(key)?.(z) ?? null;
    }
  };
}
