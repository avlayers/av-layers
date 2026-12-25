/** Wind stations: the nearest ones to a place, the age of a reading, and its verdict. */
import { mapReading, valueOf, type Reading, type Seen } from '@av/feed';
import {
  boxAround,
  closeness,
  distance,
  freshness,
  isWarning,
  windVerdict,
  xy,
  type Observation,
  type Pos,
  type Spot,
  type Station
} from '@av/pilot';
import type { Fresh } from '@av/sky';
import { by } from '@av/sky/math';
import { clockNow, isNow, nowT } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { limitsNow } from '../core/limits.ts';

const MINUTE_MS = 60_000;
/** A reading may be this far in the future, because clocks differ, min. Beyond that its age is not known. */
const AHEAD_MIN = 10;
/** Age of a reading, min; null if it is not known. */
export function minutesOld({ at }: Observation): number | null {
  const minutes = at === null ? NaN : (clockNow().ms(nowT()) - at) / MINUTE_MS;
  return minutes >= -AHEAD_MIN ? Math.max(0, minutes) : null;
}
export const freshOf = ({ station, now }: Seen): Fresh => freshness(station.kind, minutesOld(now));
/** `4′`, `2 h`, `3 d`. */
export function ageText(minutes: number | null): string {
  if (minutes === null) return '?';
  if (minutes < 60) return `${Math.round(minutes)}′`;
  const hours = minutes / 60;
  return hours < 48 ? `${Math.round(hours)} h` : `${Math.round(hours / 24)} d`;
}
/** The warnings for a measured wind and for its gusts, for the data of their numbers. */
export function warningsOf({ speed, gust }: Observation) {
  const limits = limitsNow();
  const warning = (...wind: readonly [speed: number, gust?: number | null]): 'care' | 'no' | null => {
    const verdict = windVerdict(limits, ...wind);
    return isWarning(verdict) ? verdict : null;
  };
  return { verdict: warning(speed ?? 0), gust: warning(0, gust) };
}
export function isOver(seen: Observation): boolean {
  const { verdict, gust } = warningsOf(seen);
  return verdict !== null || gust !== null;
}
export const placeOf = ({ lat, lon }: Station): Pos => xy(lat, lon);

export interface Near extends Seen {
  readonly metres: number;
  /** Height above the launch, m; null if the height of the station is not known. */
  readonly up: number | null;
  readonly closeness: ReturnType<typeof closeness>;
}
/** Greatest distance of a station from a launch, m. */
export const REACH = 15_000;
const RANK = { here: 0, near: 1, far: 2 } as const;
/** Weight of a difference in height relative to distance, and the difference assumed for an unknown height, m. */
const HEIGHT_COUNTS = 4.5;
const UNKNOWN_UP = 400;
const awayFrom = ({ metres, up }: Near): number => metres + Math.abs(up ?? UNKNOWN_UP) * HEIGHT_COUNTS;
/** Stations near a place, most representative first. */
export const nearest = (spot: Spot, max = 5): Reading<readonly Near[]> =>
  mapReading(feed().stations(boxAround(spot.at, REACH)), all =>
    all
      .map((seen): Near => {
        const { z } = seen.station;
        const metres = distance(placeOf(seen.station), spot.at);
        const up = z === null ? null : z - spot.alt;
        return { ...seen, metres, up, closeness: closeness(metres / 1000, up) };
      })
      .filter(({ metres }) => metres < REACH)
      .sort(by(near => RANK[near.closeness], awayFrom))
      .slice(0, max)
  );
/** The station at the launch, with a recent reading, while the current time is now. */
export function stationAt(spot: Spot): (Near & { readonly now: { readonly speed: number } }) | null {
  const best = isNow() ? valueOf(nearest(spot, 1))?.[0] : null;
  if (!best || best.closeness !== 'here' || freshOf(best) === 'stale') return null;
  const { speed } = best.now;
  return speed === null ? null : { ...best, now: { ...best.now, speed } };
}
