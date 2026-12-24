/** Measured wind. It only exists for now, so it only shows for now: on the map, on the launch picture and as one page of a launch. */
import { mapReading, valueOf, type Box, type Reading, type Seen } from '@av/feed';
import {
  distance,
  freshness,
  metresPerUnit,
  runsAt,
  witness,
  windOver,
  xy,
  type Observation,
  type Pos,
  type Spot,
  type Station
} from '@av/pilot';
import { streamer, type Fresh } from '@av/sky';
import { f } from '@av/sky/math';
import { feed, isNow, nowT, clockNow, U, weekOf } from '../core/world.ts';
import { isDark, S } from '../core/state.ts';
import { dayOf, FIRST_HOUR, LAST_HOUR } from '../core/time.ts';

/** Farther away nobody speaks for a launch, m. */
const REACH = 15_000;
const MINUTE = 60_000;

export const minutesOld = (seen: Observation): number | null =>
  seen.at === null ? null : Math.max(0, (clockNow().ms(nowT()) - seen.at) / MINUTE);
export const freshOf = ({ station, now }: Seen): Fresh => freshness(station.kind, minutesOld(now));
/** 4′, 2 h, 3 d. */
export const ageText = (minutes: number | null): string =>
  minutes === null
    ? '?'
    : minutes < 60
      ? `${Math.round(minutes)}′`
      : minutes < 2880
        ? `${Math.round(minutes / 60)} h`
        : `${Math.round(minutes / 1440)} d`;
export const isOver = ({ speed, gust }: Observation): boolean =>
  (speed ?? 0) > S.limits.wind || (gust ?? 0) > S.limits.gust;
export const stationAt = (station: Station): Pos => xy(station.lat, station.lon);

interface Near extends Seen {
  readonly metres: number;
  readonly up: number | null;
  readonly as: 'here' | 'near' | 'far';
}
const RANK = { here: 0, near: 1, far: 2 } as const;
const around = ([x, y]: Pos): Box => {
  const r = REACH / metresPerUnit(y);
  return [x - r, y - r, x + r, y + r];
};
/** Stations that can speak for a place, best first. */
export function nearest(spot: Spot, most = 5): Reading<readonly Near[]> {
  return mapReading(feed().stations(around(spot.at)), all =>
    all
      .map((seen): Near => {
        const metres = distance(stationAt(seen.station), spot.at);
        const up = seen.station.z === null ? null : seen.station.z - spot.alt;
        return { ...seen, metres, up, as: witness(metres / 1000, up) };
      })
      .filter(near => near.metres < REACH)
      .sort(
        (a, b) =>
          RANK[a.as] - RANK[b.as] || a.metres + Math.abs(a.up ?? 400) * 4.5 - b.metres - Math.abs(b.up ?? 400) * 4.5
      )
      .slice(0, most)
  );
}
/** The station that measures at the launch itself, while its reading is fresh and the screen shows now. */
function witnessOf(spot: Spot): Near | null {
  const best = isNow() ? valueOf(nearest(spot, 1))?.[0] : null;
  return best && best.as === 'here' && freshOf(best) !== 'stale' ? best : null;
}

/** The forecast at the station itself, so a difference is the model's own error there. */
function saidAt(station: Station, t: number) {
  const hour = valueOf(weekOf(station))?.at(t);
  return hour ? windOver(hour, (station.z ?? hour.ground) + 15) : null;
}
/** How a day ran against the forecast, m/s: positive when it blew harder. */
export function ranAt(station: Station, day: number, seen: readonly Observation[]): number | null {
  const clock = clockNow();
  return runsAt(
    seen.flatMap(one => {
      const t = one.at === null ? NaN : clock.t(one.at);
      return dayOf(t) === day && t - day * 24 >= FIRST_HOUR && t - day * 24 <= LAST_HOUR
        ? [{ seen: one.speed, said: saidAt(station, t)?.speed ?? null }]
        : [];
    })
  );
}

/** The mark on its side: which way it streams is on the compass, here only strength and age count. */
export const sideways = (seen: Observation, most: number): Observation => ({
  ...seen,
  from: seen.from === null ? null : 270,
  speed: seen.speed === null ? null : Math.min(seen.speed, most),
  gust: null
});
/** A small tag on the hill of the launch picture. */
export function liveTag(spot: Spot, w: number, h: number): string {
  const near = witnessOf(spot);
  if (!near || near.now.speed === null) return '';
  const { now } = near;
  const format = U();
  const mean = format.wind(now.speed!);
  const gust = now.gust === null ? '' : format.wind(now.gust);
  const over = isOver(now);
  const wide = 66 + mean.length * 9 + gust.length * 7;
  const x = w - wide - 8;
  const y = h - 30;
  return (
    `<g><rect x="${f(x)}" y="${f(y)}" width="${f(wide)}" height="23" rx="11.500" fill="var(--wm-paper)" fill-opacity=".96"/>${streamer(x + 15, y + 11.5, sideways(now, 1.95), freshOf(near), { over, size: 0.92, ...(isDark() ? { ink: 'var(--wm-ink)' } : {}) })}` +
    `<text x="${f(x + 38)}" y="${f(y + 16.5)}" font-size="15" font-weight="780" fill="${over ? 'var(--wm-no-text)' : 'var(--wm-ink)'}">${mean}<tspan font-size="12" font-weight="700" dx="3">${gust}</tspan><tspan font-size="11.500" font-weight="640" dx="6" fill="var(--wm-ink-soft)">${ageText(minutesOld(now))}</tspan></text></g>`
  );
}
