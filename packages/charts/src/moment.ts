/** The air between two hours, interpolated, for smooth scrubbing. Pictures of weather only show full hours. */
import { facts } from '@av/pilot';
import { isStormy, rises, RULES, windAt, type Rough, type Storm, type Wind } from '@av/air';
import { mix, polar, vector } from '@av/air/math';
import type { Forecast } from './view.ts';

export interface Moment {
  readonly wind: Wind | null;
  readonly gust: number | null;
  /** 0 where nothing rises. */
  readonly climb: number;
  readonly top: number;
  /** The lowest cloud. */
  readonly base: number | null;
  readonly storm: Storm;
  /** The lift is that of the app (`Hour.lift.isGiven`). */
  readonly isGiven: boolean;
  /** The ground of the forecast. */
  readonly ground: number;
  readonly rough: Rough | null;
}
interface Between<T> {
  readonly before: T;
  readonly after: T;
  /** 0 at the hour before, 1 at the one after. */
  readonly share: number;
  readonly nearest: T;
}
function between<T>(t: number, at: (hour: number) => T): Between<T> {
  const hour = Math.floor(t);
  const share = t - hour;
  const before = at(hour);
  const after = share ? at(hour + 1) : before;
  return { before, after, share, nearest: share < 0.5 ? before : after };
}
/** If one side is unknown, the value of the nearest hour, known or not. */
function blend<T>({ before, after, share, nearest }: Between<T | null>, valueOf: (of: T) => number | null) {
  const value = (of: T | null): number | null => (of === null ? null : valueOf(of));
  const [a, b] = [value(before), value(after)];
  return a === null || b === null ? value(nearest) : mix(a, b, share);
}

/** Interpolated as a vector: it turns the shorter way, and slows down where it reverses. */
export function windBetween({ hourAt }: Pick<Forecast, 'hourAt'>, z: number, t: number): Wind | null {
  const { before, after, share, nearest } = between(t, hour => {
    const air = hourAt(hour);
    return air ? windAt(air, z) : null;
  });
  if (!before || !after) return nearest;
  const [east, north] = vector(before);
  const [nextEast, nextNorth] = vector(after);
  return polar(mix(east, nextEast, share), mix(north, nextNorth, share));
}
export function momentOf(forecast: Forecast, t: number): Moment {
  const { spot, hourAt, launchWind } = forecast;
  const own = launchWind?.(t);
  const known = between(t, hour => {
    const air = hourAt(hour);
    return air ? facts(air, spot) : null;
  });
  return {
    wind: own ? own.wind : windBetween(forecast, spot.alt + RULES.overLaunch, t),
    gust: own ? own.gust : blend(known, ({ gust }) => gust),
    climb: blend(known, ({ climb }) => climb) ?? 0,
    top: blend(known, ({ top }) => top ?? spot.alt) ?? spot.alt,
    base: blend(known, ({ air }) => air.cloudBase),
    storm: known.nearest?.storm ?? 0,
    isGiven: known.nearest?.hour.lift.isGiven ?? false,
    ground: known.nearest?.hour.ground ?? -Infinity,
    rough: known.nearest?.hour.rough ?? null
  };
}
/** Whether the lift of a moment is drawn on the time line. */
export const hasLift = ({ climb, storm, isGiven }: Moment): boolean =>
  (isGiven ? climb > 0 : rises(climb)) && !isStormy(storm);
