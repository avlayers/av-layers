/** Forecast along a route: full profiles at up to ten points, and the surface weather of every grid cell on the current day. */
import { distance, latLon, type LatLon, type Pos } from '@av/pilot';
import type { Hour } from '@av/sky';
import { leastBy } from '@av/sky/math';
import type { Clock } from '../../clock.ts';
import type { Along, Choice } from '../../feed.ts';
import { blank, lackOf, LOADING, ready, valueOf, worstLack, type Reading } from '../../reading.ts';
import { groundIn, surfaceFrom } from '../air.ts';
import { cellOf } from '../cells.ts';
import type { LiveRun, Runs } from '../runs/index.ts';
import type { LiveWeek, Weeks } from '../weeks.ts';
import type { Cells, Packs } from './packs.ts';

/** Profiles are loaded one grid cell apart, up to this number. */
const MOST_STOPS = 10;
/** Assumed grid spacing of a model that does not tell it, km. */
const USUAL_KM = 7;
/** Local hours of a flight. */
const FLYING_HOURS = [5, 22] as const;
const MOST_KEPT = 8;

/** Points on a line, `every` metres apart, including both ends. */
function stopsOn(points: readonly Pos[], every: number): Pos[] {
  const stops = [points[0]!];
  let left = every;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const metres = distance(a, b);
    for (; left < metres; left += every)
      stops.push([a[0] + ((b[0] - a[0]) * left) / metres, a[1] + ((b[1] - a[1]) * left) / metres]);
    left -= metres;
  }
  return [...stops, points.at(-1)!];
}

interface Stop {
  readonly at: Pos;
  readonly week: LiveWeek | null;
}
/** The weather at any point: the nearest profile, with the surface weather of the cell of the point. */
function readerOf(stops: readonly Stop[], cells: ReadonlyMap<LiveRun, Cells>): Along['at'] {
  const made = new Map<string, Hour | null>();
  const read = (stop: Stop, place: LatLon, ms: number): Hour | null => {
    const hour = stop.week?.at(ms);
    const run = stop.week?.run(ms);
    if (!hour || !run) return null;
    if (cellOf(run.build, place) === cellOf(run.build, latLon(stop.at))) return hour;
    const cell = cells.get(run)?.at(place, ms);
    if (!cell) return { ...hour, rough: true };
    const { cover, ...surface } = surfaceFrom(cell, run.build, groundIn(cell.now, run.build) ?? hour.ground);
    return { ...hour, ...surface, cover: { ...hour.cover, ...cover } };
  };
  return (at, ms) => {
    const key = `${at.join()}|${ms}`;
    if (!made.has(key)) {
      const stop = leastBy(stops, one => distance(one.at, at))!;
      made.set(key, read(stop, latLon(at), ms));
    }
    return made.get(key)!;
  };
}

interface AlongOptions {
  readonly weeks: Weeks;
  readonly runs: Runs;
  readonly packs: Packs;
  readonly clockOf: (place: LatLon) => Clock;
}
interface Kept {
  readonly answers: readonly unknown[];
  readonly reading: Reading<Along>;
}
export function createAlong({ weeks, runs, packs, clockOf }: AlongOptions) {
  /** Results by line. The same result is returned while all answers behind it are unchanged. */
  const kept = new Map<string, Kept>();
  const hoursOn = (place: LatLon, ms: number): readonly number[] => {
    const clock = clockOf(place);
    const midnight = Math.floor(clock.t(ms) / 24) * 24;
    const [first, last] = FLYING_HOURS;
    return Array.from({ length: last - first + 1 }, (_, i) => clock.ms(midnight + first + i));
  };
  /** `first` is the current moment. Cells between the profiles are loaded only for its day; on other days they count as not checked. */
  function along(points: readonly Pos[], choice: Choice, first: number): Reading<Along> {
    if (points.length < 2) return blank('outside');
    const start = latLon(points[0]!);
    const chain = runs.chain(start, choice);
    if (chain.state !== 'ready') return chain;
    const length = points.slice(1).reduce((sum, to, i) => sum + distance(points[i]!, to), 0);
    const cell = (chain.value[0]?.gridKm ?? USUAL_KM) * 1000;
    const stops = stopsOn(points, Math.max(cell, length / (MOST_STOPS - 1), 1));
    const answers = stops.map(at => weeks.whole(latLon(at), choice));
    if (answers.some(({ state }) => state === 'loading')) return LOADING;
    const missing = worstLack(answers.map(lackOf));
    if (missing && !answers.some(({ state }) => state === 'ready')) return missing;

    const hours = hoursOn(start, first);
    const again = (): unknown => along(points, choice, first);
    const inUse = new Set(answers.flatMap(answer => hours.flatMap(ms => valueOf(answer)?.run(ms) ?? [])));
    const cells = new Map([...inUse].map(run => [run, packs(run.build, points, hours, again)]));
    const lack = worstLack([missing, ...[...cells.values()].map(one => one.lack)]);
    const behind = [...answers, ...[...cells.values()].flatMap(one => one.answers)];
    const key = `${points.join(';')}|${hours[0]}`;
    const cached = kept.get(key);
    if (cached?.answers.length === behind.length && cached.answers.every((one, i) => one === behind[i]))
      return cached.reading;
    const places = answers.map((answer, i): Stop => ({ at: stops[i]!, week: valueOf(answer) }));
    const reading = ready<Along>({ at: readerOf(places, cells) }, lack);
    if (kept.size >= MOST_KEPT) kept.clear();
    kept.set(key, { answers: behind, reading });
    return reading;
  }
  return along;
}
