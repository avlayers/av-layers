/** Wind stations: which one speaks for a place, how old its reading is, and whether it blows more than the pilot allows. */
import { mapReading, valueOf, type Reading, type Seen } from '@av/feed';
import {
  boxAround,
  distance,
  freshness,
  windVerdict,
  witness,
  xy,
  type Observation,
  type Pos,
  type Spot,
  type Station
} from '@av/pilot';
import type { Fresh } from '@av/sky';
import { by } from '@av/sky/math';
import { S } from '../core/state.ts';
import { clockNow, feed, isNow, nowT } from '../core/world.ts';

const MINUTE_MS = 60_000;
/** The clock of a station may run ahead by this much. Further ahead it says nothing about the age of a reading. */
const AHEAD_MIN = 10;
/** Age of a reading; null when nobody knows it. */
export function minutesOld({ at }: Observation): number | null {
  const minutes = at === null ? NaN : (clockNow().ms(nowT()) - at) / MINUTE_MS;
  return minutes >= -AHEAD_MIN ? Math.max(0, minutes) : null;
}
export const freshOf = ({ station, now }: Seen): Fresh => freshness(station.kind, minutesOld(now));
/** 4′, 2 h, 3 d. */
export function ageText(minutes: number | null): string {
  if (minutes === null) return '?';
  if (minutes < 60) return `${Math.round(minutes)}′`;
  const hours = minutes / 60;
  return hours < 48 ? `${Math.round(hours)} h` : `${Math.round(hours / 24)} d`;
}
export const isOver = ({ speed, gust }: Observation): boolean => windVerdict(S.limits, speed ?? 0, gust) !== 'ok';
export const placeOf = ({ lat, lon }: Station): Pos => xy(lat, lon);

/** A station beside a launch. */
export interface Near extends Seen {
  readonly metres: number;
  /** Above the launch, m; null when the station does not say how high it stands. */
  readonly up: number | null;
  readonly as: ReturnType<typeof witness>;
}
/** Farther away nobody speaks for a launch, m. */
const REACH = 15_000;
const RANK = { here: 0, near: 1, far: 2 } as const;
/** A metre of height counts like this many along the ground, and an unknown height like that many metres. */
const HEIGHT_COUNTS = 4.5;
const UNKNOWN_UP = 400;
const awayFrom = ({ metres, up }: Near): number => metres + Math.abs(up ?? UNKNOWN_UP) * HEIGHT_COUNTS;
/** Stations that can speak for a place, best first. */
export const nearest = (spot: Spot, most = 5): Reading<readonly Near[]> =>
  mapReading(feed().stations(boxAround(spot.at, REACH)), all =>
    all
      .map((seen): Near => {
        const { z } = seen.station;
        const metres = distance(placeOf(seen.station), spot.at);
        const up = z === null ? null : z - spot.alt;
        return { ...seen, metres, up, as: witness(metres / 1000, up) };
      })
      .filter(({ metres }) => metres < REACH)
      .sort(by(near => RANK[near.as], awayFrom))
      .slice(0, most)
  );
/** The station that measures at the launch itself, while its reading is fresh and the screen shows now. */
export function witnessOf(spot: Spot): (Near & { readonly now: { readonly speed: number } }) | null {
  const best = isNow() ? valueOf(nearest(spot, 1))?.[0] : null;
  if (!best || best.as !== 'here' || freshOf(best) === 'stale') return null;
  const { speed } = best.now;
  return speed === null ? null : { ...best, now: { ...best.now, speed } };
}
