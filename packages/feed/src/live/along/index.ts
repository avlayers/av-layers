/** Forecast along a route: full profiles at intervals, and the surface weather of every grid cell on the current day. */
import { distance, latLon, lengthOf, stopsOn, xNear, xy, type LatLon, type Pos } from '@av/pilot';
import { PROFILE_SPACING_M, routeProfiles } from '@av/packs/ids';
import { atTime, weatherOf, type Hour } from '@av/air';
import { Cache, perObject } from '@av/air/cache';
import { minBy } from '@av/air/math';
import { hourOfDay, midnightOf, type Clock } from '../../clock.ts';
import type { Along, Choice } from '../../feed.ts';
import { blank, lackOf, LOADING, ready, valueOf, worstLack, type Reading } from '../../reading.ts';
import { groundIn, hourFrom, surfaceFrom } from '../air.ts';
import { cellOf } from '../cells.ts';
import { momentIn } from '../frames.ts';
import type { LiveRun, Runs } from '../runs/index.ts';
import type { LiveWeek, Weeks } from '../weeks.ts';
import type { Cells, Packs } from './packs.ts';

/** Profiles are loaded one grid cell apart, up to this number. */
const MAX_STOPS = 10;
/** Local hours of a flight. A pack begins at 03:00 solar time, so an earlier hour would need another one. */
const FLYING_HOURS = [5, 22] as const;

interface Stop {
  readonly at: Pos;
  readonly week: LiveWeek | null;
}
/** All points without a surface reading use the same nearby column. */
const nearby = perObject((hour: Hour): Hour => (hour.rough ? hour : { ...hour, rough: 'nearby' }));
/** A route saved by either planner uses exactly the same points, independent of the grid of the current run. */
const savedStops = perObject((line: readonly Pos[]) =>
  routeProfiles(line.map(latLon)).map(({ lat, lon }) => xy(lat, lon))
);
/** The weather at any point: the nearest profile, with the surface weather of the cell of the point. */
function readerOf(
  stops: readonly Stop[],
  cells: ReadonlyMap<LiveRun, Cells>,
  clock: Clock | null,
  spacing: number
): Along['at'] {
  // Keep a few hundred kilometres of recent samples as departure times and speeds change.
  const made = new Cache<string, Hour>(256);
  // Keep nearby samples with their profile. Reading the next departure must not evict earlier hours.
  const surfaces = perObject((_profile: Hour) => new Cache<string, Hour>(16));
  const withSurface = (stop: Stop, place: LatLon, ms: number, hour: Hour): Hour => {
    const run = stop.week!.run(ms);
    if (!run) return hour;
    if (cellOf(run.build, place) === cellOf(run.build, latLon(stop.at))) return hour;
    const cell = cells.get(run)?.at(place, ms);
    if (!cell) return nearby(hour);
    const { cover, ...surface } = surfaceFrom(cell, run.build, groundIn(cell.now, run.build) ?? hour.ground, ms);
    return { ...hour, ...surface, cover: { ...hour.cover, ...cover } };
  };
  // Offline, allow one live sampling interval, bounded so a short leg stays covered and a long loop cannot justify a distant wind.
  const reach = clock ? Math.max(PROFILE_SPACING_M / 2, Math.min(spacing, 2 * PROFILE_SPACING_M)) : Infinity;
  const sample = perObject((at: Pos) => {
    const metres = (one: Stop) => distance(one.at, [xNear(at[0], one.at[0]), at[1]]);
    const stop = minBy(stops, metres)!;
    return { key: at.join(), place: latLon(at), stop, far: metres(stop) > reach };
  });
  return (at, ms, relief) => {
    const { key, place, stop, far } = sample(at);
    const hour = far ? null : stop.week && stop.week.at(ms);
    if (clock && hour === null) {
      // Missing or distant profile. Keep the cell's own weather and leave winds aloft unknown.
      for (const [run, blocks] of cells) {
        const pair = blocks.at(place, ms);
        if (pair && !run.isWithdrawn()) {
          const when = {
            at: ms,
            hour: hourOfDay(clock, ms),
            validAt: momentIn(run.build, ms)!.now.at,
            rough: 'nearby' as const
          };
          return hourFrom(pair, run.build, when, relief?.at(...at));
        }
      }
    }
    if (!hour) return hour;
    return made.of(`${key}|${ms}`, () => {
      const profile = weatherOf(hour);
      const make = () => withSurface(stop, place, ms, profile);
      const base = surfaces(profile).of(key, make);
      return base === profile ? hour : atTime(base, ms, hour.hour);
    });
  };
}

interface AlongOptions {
  readonly weeks: Weeks;
  readonly runs: Runs;
  readonly packs: Packs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly isOnline?: () => boolean;
}
export function createAlong({ weeks, runs, packs, clockOf, isOnline }: AlongOptions) {
  /** Results by line, more than the XC finder lists. The same result is returned while all answers behind it are unchanged. */
  const results = new Cache<string, Reading<Along>>(16);
  const hoursOn = (place: LatLon, ms: number): readonly number[] => {
    const clock = clockOf(place);
    const [first, last] = FLYING_HOURS;
    return Array.from({ length: last - first + 1 }, (_, i) => clock.ms(midnightOf(clock, ms) + first + i));
  };
  /**
   * `first` is the current moment. Its day is loaded first, from one run. Cells between the profiles are loaded only for this day; on other
   * days they count as not checked.
   */
  function along(points: readonly Pos[], choice: Choice, first: number, onlyDay = false): Reading<Along> {
    if (points.length < 2) return blank('outside');
    const start = latLon(points[0]!);
    const chain = runs.chain(start, choice);
    if (chain.state !== 'ready') return chain;
    const cell = chain.value[0]!.gridKm * 1000;
    const held = chain.value[0]!.isStored || isOnline?.() === false;
    const spacing = Math.max(cell, lengthOf(points) / (MAX_STOPS - 1), 1);
    const stops = held ? savedStops(points) : stopsOn(points, spacing);
    const hours = hoursOn(start, first);
    const today = stops.map(at => weeks.day(latLon(at), choice, first));
    const isOpen = (answer: Reading<LiveWeek>): boolean =>
      answer.state === 'ready' ? hours.some(ms => answer.value.at(ms) === undefined) : answer.state === 'loading';
    if (today.some(isOpen)) return LOADING;
    const answers = onlyDay ? today : stops.map(at => weeks.week(latLon(at), choice, first));
    const missing = worstLack(answers.map(lackOf));

    const repeat = (): unknown => along(points, choice, first, onlyDay);
    const inUse = new Set(answers.flatMap(answer => hours.flatMap(ms => valueOf(answer)?.run(ms) ?? [])));
    if (held && !inUse.size) inUse.add(chain.value[0]!);
    const cells = new Map([...inUse].map(run => [run, packs(run.build, points, hours, repeat)]));
    const lack = worstLack([missing, ...[...cells.values()].map(one => one.lack)]);
    const parts = [...answers, ...[...cells.values()].flatMap(one => one.answers)];
    if (lack && !parts.some(one => one.state === 'ready'))
      return parts.some(one => one.state === 'loading') ? LOADING : lack;
    const behind = [held, ...parts];
    const make = (): Reading<Along> => {
      const places = answers.map((answer, i): Stop => ({ at: stops[i]!, week: valueOf(answer) }));
      return ready({ at: readerOf(places, cells, held ? clockOf(start) : null, spacing) }, lack);
    };
    return results.of(`${points.join(';')}|${hours[0]}|${onlyDay}`, make, behind);
  }
  return along;
}
