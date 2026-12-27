/** The forecast of a place for all days of its runs. */
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { hourOfDay, type Clock } from '../clock.ts';
import type { Choice, Week } from '../feed.ts';
import { blank, lackOf, ready, valueOf, worstLack, type Reading } from '../reading.ts';
import { hourFrom, type Frames } from './air.ts';
import type { Moment } from './frames.ts';
import { createPairCache } from './paircache.ts';
import { runsWith, type LiveRun, type Runs } from './runs/index.ts';
import { MAX_SERIES, type Series, type SeriesOf } from './series.ts';

/** The series of all runs, in their order. */
type Parts = ReadonlyMap<LiveRun, Reading<Series>>;
/** A week with the build of each hour. */
export interface LiveWeek extends Week {
  run(ms: number): LiveRun | null;
}
type HourOf = (run: LiveRun, frames: Frames, when: Moment, ms: number, clock: Clock) => Hour | null;

/** Caches the calculated hour for its frames, moment and time zone. */
export function createHourOf(): HourOf {
  const once = createPairCache();
  return ({ build }, frames, { now, next }, ms, clock) => {
    const made = once(frames.now, frames.next, () => new Map<string, Hour | null>());
    const key = `${ms}|${clock.zone}`;
    const cached = made.get(key);
    if (cached !== undefined) return cached;
    const when = {
      at: ms,
      hour: hourOfDay(clock, ms),
      validAt: now.at,
      rough: next.shown ? null : ('outlook' as const)
    };
    const hour = hourFrom(frames, build, when);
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
      const { parts, clock } = sources;
      return runsWith([...parts.keys()], ms, clock).find(({ run }) => parts.get(run)!.state !== 'blank')?.run ?? null;
    }
  };
}
function readingOf(sources: Sources): Reading<LiveWeek> {
  const answers = [...sources.parts.values()];
  const lacks = [...answers.map(lackOf), sources.lack];
  if (answers.some(({ state }) => state === 'ready')) return ready(weekOf(sources), worstLack(lacks));
  return lacks.find(lack => lack?.state === 'loading') ?? worstLack(lacks)!;
}

/** Rounded to about a metre, as in the list of launches, so the forecasts of saved areas have the same key. */
const round5 = (v: number): number => Math.round(v * 1e5) / 1e5;
export function createWeeks(series: SeriesOf, runs: Runs, clockOf: (place: LatLon) => Clock) {
  const hourOf = createHourOf();
  /* returns the same week for the same answers, so drawings can compare it by identity */
  const weeks = new Cache<string, Reading<LiveWeek>>(MAX_SERIES);
  /** `first` is the current moment, which is loaded first. `pick` selects the runs. */
  function weekFrom(
    asked: LatLon,
    choice: Choice,
    first: number | undefined,
    pick: (chain: readonly LiveRun[], clock: Clock) => readonly LiveRun[]
  ): Reading<LiveWeek> {
    const place = { lat: round5(asked.lat), lon: round5(asked.lon) };
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    const picked = pick(chain.value, clock);
    if (!picked.length) return blank('outside');
    const repeat = (): unknown => weekFrom(asked, choice, first, pick);
    const parts: Parts = new Map(picked.map(run => [run, series(run, place, first ?? null, repeat)]));
    const lack = lackOf(chain);
    const builds = picked.map(({ build }) => build.manifest.buildId);
    const key = [place.lat, place.lon, ...builds, clock.zone, clock.date(0), lack?.state].join('|');
    return weeks.of(key, () => readingOf({ parts, lack, clock, hourOf }), [...parts.values()]);
  }
  return {
    week: (place: LatLon, choice: Choice, first?: number): Reading<LiveWeek> =>
      weekFrom(place, choice, first, chain => chain),
    /** The part of the week that is from the run of a moment. */
    day: (place: LatLon, choice: Choice, ms: number): Reading<LiveWeek> =>
      weekFrom(place, choice, ms, (chain, clock) =>
        runsWith(chain, ms, clock)
          .slice(0, 1)
          .map(({ run }) => run)
      )
  };
}
export type Weeks = ReturnType<typeof createWeeks>;
