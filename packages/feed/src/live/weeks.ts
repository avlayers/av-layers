/** The forecast of a place for all days of its runs. */
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { hourOfDay, type Clock } from '../clock.ts';
import type { Choice, Week } from '../feed.ts';
import { blank, lackOf, LOADING, ready, valueOf, worstLack, type Reading } from '../reading.ts';
import { hourFrom, type Frames } from './air.ts';
import type { Moment } from './frames.ts';
import { createPairCache } from './paircache.ts';
import { runsWith, type LiveRun, type Runs } from './runs/index.ts';
import { MOST_SERIES, type Series, type SeriesOf } from './series.ts';

/** The series of all runs, in their order. */
type Parts = ReadonlyMap<LiveRun, Reading<Series>>;
interface Held {
  readonly parts: Parts;
  readonly week: Reading<LiveWeek>;
}
/** A week with the build of each hour. */
export interface LiveWeek extends Week {
  run(ms: number): LiveRun | null;
}
type HourOf = (run: LiveRun, frames: Frames, when: Moment, ms: number, clock: Clock) => Hour | null;

/** Caches the calculated hour for its frames, moment and time zone. */
function createHourOf(): HourOf {
  const once = createPairCache();
  return ({ build }, frames, { next }, ms, clock) => {
    const made = once(frames.now, frames.next, () => new Map<string, Hour | null>());
    const key = `${ms}|${clock.zone}`;
    const cached = made.get(key);
    if (cached !== undefined) return cached;
    const hour = hourFrom(frames, build, { at: ms, hour: hourOfDay(clock, ms), rough: !next.shown });
    made.set(key, hour);
    return hour;
  };
}

interface Answer {
  readonly hour: Hour;
  readonly run: LiveRun;
}
/** Input of a week. */
interface Sources {
  readonly parts: Parts;
  /** State of other runs for the place that are loading. */
  readonly lack: Reading<never> | null;
  readonly clock: Clock;
  readonly hourOf: HourOf;
}
/** The hour from the finest run that has it. Runs with the whole day come first. Undefined while this run or a finer one is loading. */
function findHour({ parts, lack, clock, hourOf }: Sources, ms: number): Answer | null | undefined {
  for (const { run, moment } of runsWith([...parts.keys()], ms, clock)) {
    const series = parts.get(run)!;
    const got = valueOf(series);
    const now = got?.frames.get(moment.now.id);
    const next = got?.frames.get(moment.next.id);
    /* waits for the finest run, because a coarser one in the meantime would flicker */
    if (!(now && next) && lackOf(series)?.state === 'loading') return undefined;
    const hour = now && next && hourOf(run, { now, next }, moment, ms, clock);
    if (hour) return { hour, run };
  }
  return lack?.state === 'loading' ? undefined : null;
}
function weekOf(sources: Sources): LiveWeek {
  const found = new Map<number, Answer | null | undefined>();
  const find = (ms: number): Answer | null | undefined => {
    if (!found.has(ms)) found.set(ms, findHour(sources, ms));
    return found.get(ms);
  };
  return {
    at(ms) {
      const answer = find(ms);
      return answer && answer.hour;
    },
    run(ms) {
      const answer = find(ms);
      if (answer !== undefined) return answer && answer.run;
      return [...sources.parts].find(([run, series]) => series.state !== 'blank' && run.end >= ms)?.[0] ?? null;
    }
  };
}
function readingOf(sources: Sources): Reading<LiveWeek> {
  const answers = [...sources.parts.values()];
  const lacks = [...answers.map(lackOf), sources.lack];
  if (answers.some(({ state }) => state === 'ready')) return ready(weekOf(sources), worstLack(lacks));
  return lacks.find(lack => lack?.state === 'loading') ?? worstLack(lacks)!;
}

const isSame = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((one, i) => one === b[i]);
/** Rounded to about a metre, as in the list of launches, so the forecasts of saved areas have the same key. */
const round5 = (v: number): number => Math.round(v * 1e5) / 1e5;
export function createWeeks(series: SeriesOf, runs: Runs, clockOf: (place: LatLon) => Clock) {
  const hourOf = createHourOf();
  const weeks = new Map<string, Held>();
  /** `first` is the current moment, which is loaded first. */
  function weekAt(asked: LatLon, choice: Choice, first?: number): Reading<Held> {
    const place = { lat: round5(asked.lat), lon: round5(asked.lon) };
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    if (!chain.value.length) return blank('outside');
    const clock = clockOf(place);
    const again = (): unknown => weekAt(asked, choice, first);
    const parts: Parts = new Map(chain.value.map(run => [run, series(run, place, first ?? null, again)]));
    /* returns the same week for the same answers, so drawings can compare it by identity */
    const lack = lackOf(chain);
    const builds = chain.value.map(({ build }) => build.manifest.buildId);
    const key = [place.lat, place.lon, ...builds, clock.zone, clock.date(0), lack?.state].join('|');
    const cached = weeks.get(key);
    if (cached && isSame([...cached.parts.values()], [...parts.values()])) return ready(cached);
    const made = { parts, week: readingOf({ parts, lack, clock, hourOf }) };
    if (weeks.size >= MOST_SERIES) weeks.clear();
    weeks.set(key, made);
    return ready(made);
  }
  const week = (place: LatLon, choice: Choice, first?: number): Reading<LiveWeek> => {
    const cached = weekAt(place, choice, first);
    return cached.state === 'ready' ? cached.value.week : cached;
  };
  return {
    week,
    /** The week once all of it has loaded. */
    whole(place: LatLon, choice: Choice): Reading<LiveWeek> {
      const cached = week(place, choice);
      return lackOf(cached)?.state === 'loading' ? LOADING : cached;
    }
  };
}
export type Weeks = ReturnType<typeof createWeeks>;
