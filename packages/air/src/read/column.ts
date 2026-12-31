/** The column of air over a place: its levels, the values at any height, and its layers. */
import { at, liquidRh } from '../air.ts';
import { perObject } from '../cache.ts';
import type { Hour, Level } from '../hour.ts';
import { isNum, polar, type Wind } from '../math.ts';
import { RULES as R } from '../rules.ts';
import type { Band } from './model.ts';

/** The winds of an hour. */
export type WindColumn = Pick<Hour, 'ground' | 'u' | 'v' | 'levels'>;
type AirColumn = WindColumn & Partial<Pick<Hour, 'temp' | 'dew'>>;
/** Merge the 10 m wind with the temperature at 2 m. Ignore profile levels too close to that surface sample. */
const SURFACE_AGL_M = 2;
const MIN_PROFILE_AGL_M = 12;
export const column = perObject(({ ground, temp = null, dew = null, u, v, levels }: AirColumn): readonly Level[] => [
  { z: ground + SURFACE_AGL_M, temp, dew, u, v, up: null },
  ...levels.filter(({ z }) => z > ground + MIN_PROFILE_AGL_M)
]);
/** Change in temperature between two levels, °C per km. */
export const lapse = (a: Level, b: Level): number | null =>
  isNum(a.temp) && isNum(b.temp) && b.z > a.z ? ((b.temp - a.temp) / (b.z - a.z)) * 1000 : null;
/** The dew point, limited to the temperature because of rounding. */
export const moistureOf = ({ temp, dew }: Level): { readonly temp: number; readonly dew: number } | null =>
  isNum(temp) && isNum(dew) ? { temp, dew: Math.min(temp, dew) } : null;

/** Layers of levels for which `keep` returns a strength. Layers at most `join` apart are one. */
export function bands(
  levels: readonly Level[],
  keep: (below: Level, above: Level) => number | null,
  join: number
): Band[] {
  const out: Band[] = [];
  for (let i = 1; i < levels.length; i++) {
    const value = keep(levels[i - 1], levels[i]);
    if (value === null) continue;
    const { z: lo } = levels[i - 1];
    const { z: hi } = levels[i];
    const last = out.at(-1);
    if (last && lo - last.hi <= join) out[out.length - 1] = { lo: last.lo, hi, value: Math.max(last.value, value) };
    else out.push({ lo, hi, value });
  }
  return out;
}
const BORDER_BISECTIONS = 10;
/** Layers in which a value is at least `edge`, with their exact limits by bisection. */
export function bandsOver(levels: readonly Level[], valueAt: (z: number) => number | null, edge: number): Band[] {
  const border = (outside: number, inside: number): number => {
    let [out, within] = [outside, inside];
    for (let i = 0; i < BORDER_BISECTIONS; i++) {
      const middle = (out + within) / 2;
      if ((valueAt(middle) ?? 0) >= edge) within = middle;
      else out = middle;
    }
    return within;
  };
  const found: Band[] = [];
  let lo: number | null = null;
  let greatest = 0;
  let last: number | null = null;
  for (const { z } of levels) {
    const value = valueAt(z);
    if (value === null) continue;
    if (value < edge) {
      if (lo !== null && last !== null) found.push({ lo, hi: border(z, last), value: greatest });
      lo = null;
      greatest = 0;
    } else {
      lo ??= last === null ? z : border(last, z);
      greatest = Math.max(greatest, value);
    }
    last = z;
  }
  if (lo !== null && last !== null) found.push({ lo, hi: last, value: greatest });
  return found;
}

/** With its components to the east and north. */
export interface FullWind extends Wind {
  readonly u: number;
  readonly v: number;
}
/** Down to this far below its ground a forecast stands for the air of the real terrain, m. */
const BELOW_GROUND_M = 50;
export const isInAir = ({ ground }: Pick<WindColumn, 'ground'>, z: number): boolean => z >= ground - BELOW_GROUND_M;
/** Wind at a height. Below the lowest level it approaches the 10 m wind, which it also is below the ground (`isInAir`). */
export function windAt(hour: WindColumn, z: number): FullWind | null {
  const levels = column(hour);
  const height = Math.max(z, hour.ground + SURFACE_AGL_M);
  const u = at(levels, 'u', height);
  const v = at(levels, 'v', height);
  return u === null || v === null ? null : { u, v, ...polar(u, v) };
}
/** Whether the wind at `z` is interpolated between the surface and a single level aloft. */
export function isSparseWind(hour: WindColumn, z: number): boolean {
  if (!isNum(hour.u) || !isNum(hour.v)) return false;
  const levels = column(hour).filter(({ u, v }) => isNum(u) && isNum(v));
  if (levels.length !== 2) return false;
  const height = Math.max(z, hour.ground + SURFACE_AGL_M);
  return height > levels[0]!.z && height < levels[1]!.z;
}
/** The strongest known wind between two heights, m/s; null if none is known. */
export function strongestWind(hour: Hour, from: number, to: number): number | null {
  const ends = [windAt(hour, from), windAt(hour, to)].flatMap(wind => (wind ? [wind.speed] : []));
  const between = column(hour).flatMap(({ z, u, v }) =>
    z > from && z < to && u !== null && v !== null ? [Math.hypot(u, v)] : []
  );
  const speeds = [...ends, ...between];
  return speeds.length ? Math.max(...speeds) : null;
}
/** Change of the wind along a tow line, m/s. */
export function jump(hour: Hour, ground: number): number | null {
  const a = windAt(hour, ground + R.towLow);
  const b = windAt(hour, ground + R.towHigh);
  return a && b ? Math.hypot(b.u - a.u, b.v - a.v) : null;
}
/** Temperature, dew point and humidity at a height. */
export function airAt(
  hour: Hour,
  z: number
): { readonly temp: number; readonly dew: number | null; readonly rh: number | null } | null {
  const levels = column(hour);
  const temp = at(levels, 'temp', z);
  const dew = at(levels, 'dew', z);
  if (temp === null) return null;
  return { temp, dew, rh: dew === null ? null : liquidRh(temp, Math.min(temp, dew)) };
}
