/** The forecast of a place for its days, each hour from the finest run that has it. */
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { hourOfDay, type Clock } from '../clock.ts';
import { choiceKey, DAYS, type Choice, type Week } from '../feed.ts';
import { blank, lackOf, ready, valueOf, worstLack, type Reading } from '../reading.ts';
import { hourFrom, type Frames } from './air.ts';
import { MAX_DAYS, type DayFrames, type DayOf, type DayPlan } from './days.ts';
import { frameRange, momentIn, type Moment } from './frames.ts';
import { createPairCache } from './paircache.ts';
import type { RequestCache } from './requests.ts';
import { inOrder, type LiveRun, type Runs } from './runs/index.ts';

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

/** The local hours of a day that are loaded: those that can have light, and one more on both sides for the clock of a neighbour. */
const [FIRST_HOUR, LAST_HOUR] = [3, 23];
const HOURS = Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, i) => FIRST_HOUR + i);
const dayAt = (clock: Clock, ms: number): number => Math.floor(clock.t(ms) / 24);

/** A run for a day, and the hours that it has. */
interface Leg {
  readonly run: LiveRun;
  readonly moments: ReadonlyMap<number, Moment>;
  readonly plan: DayPlan;
}
const idsOf = (moments: readonly Moment[]): readonly string[] => [
  ...new Set(moments.flatMap(({ now, next }) => [now.id, next.id]))
];
/** The runs that have a day, in the order of their use. */
function legsOn(chain: readonly LiveRun[], clock: Clock, day: number): readonly Leg[] {
  const start = clock.ms(day * 24);
  const end = clock.ms((day + 1) * 24);
  return inOrder(chain, clock.ms(day * 24 + FIRST_HOUR), clock).flatMap(run => {
    const moments = new Map<number, Moment>();
    for (const hour of HOURS) {
      const moment = momentIn(run.build, clock.ms(day * 24 + hour));
      if (moment) moments.set(hour, moment);
    }
    if (!moments.size) return [];
    const plan = { ids: idsOf([...moments.values()]), range: frameRange(run.build, start, end) };
    return [{ run, moments, plan }];
  });
}
/** What has been asked of a run for a day. */
interface Part {
  readonly run: LiveRun;
  readonly frames: Reading<DayFrames>;
}
/** The runs of each day, as many as it needs. */
type Parts = ReadonlyMap<number, readonly Part[]>;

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
/** The hour from the first run that has it. Undefined while this run or one before it is loading. */
function findHour({ parts, lack, clock, hourOf }: Sources, ms: number): Answer | null | undefined {
  for (const { run, frames } of parts.get(dayAt(clock, ms)) ?? []) {
    const moment = momentIn(run.build, ms);
    if (!moment) continue;
    /* waits for the finest run, because a coarser one in the meantime would flicker */
    if (frames.state === 'loading') return undefined;
    const [now, next] = [moment.now, moment.next].map(({ id }) => valueOf(frames)?.get(id));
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
      const parts = sources.parts.get(dayAt(sources.clock, ms)) ?? [];
      return parts.find(({ run, frames }) => frames.state !== 'blank' && momentIn(run.build, ms))?.run ?? null;
    }
  };
}
function readingOf(sources: Sources): Reading<LiveWeek> {
  const answers = [...sources.parts.values()].flat().map(({ frames }) => frames);
  const lacks = [...answers.map(lackOf), sources.lack];
  if (answers.some(({ state }) => state === 'ready')) return ready(weekOf(sources), worstLack(lacks));
  return lacks.find(lack => lack?.state === 'loading') ?? worstLack(lacks) ?? blank('outside');
}

/** Greatest number of cached weeks. */
const MAX_WEEKS = 100;
/** Rounded to about a metre, as in the list of launches, so the forecasts of saved areas have the same key. */
const round5 = (v: number): number => Math.round(v * 1e5) / 1e5;
interface WeeksOptions {
  readonly requests: Pick<RequestCache, 'createTaskCache'>;
  readonly runs: Runs;
  readonly dayOf: DayOf;
  readonly clockOf: (place: LatLon) => Clock;
}
export function createWeeks({ requests, runs, dayOf, clockOf }: WeeksOptions) {
  const hourOf = createHourOf();
  const inTask = requests.createTaskCache<Reading<LiveWeek>>();
  const legs = new Cache<string, readonly Leg[]>(MAX_DAYS);
  /* returns the same week for the same answers, so drawings can compare it by identity */
  const weeks = new Cache<string, Reading<LiveWeek>>(MAX_WEEKS);
  /** Asks the runs of a day in their order, each only for the hours that are neither there nor on their way from an earlier one. */
  function partsOn(all: readonly Leg[], ask: (run: LiveRun, plan: DayPlan) => Reading<DayFrames>): readonly Part[] {
    if (all.length === 1) {
      const { run, plan } = all[0]!;
      return [{ run, frames: ask(run, plan) }];
    }
    const open = new Set(HOURS);
    return all.flatMap(({ run, moments, plan }): Part[] => {
      const wanted = [...moments].filter(([hour]) => open.has(hour));
      if (!wanted.length) return [];
      const ids = wanted.length === moments.size ? plan.ids : idsOf(wanted.map(([, moment]) => moment));
      const frames = ask(run, { ids, range: plan.range });
      const has = ({ id }: Moment['now']): boolean => frames.state === 'loading' || !!valueOf(frames)?.has(id);
      for (const [hour, { now, next }] of wanted) if (has(now) && has(next)) open.delete(hour);
      return [{ run, frames }];
    });
  }
  /** `days` are the days that it has, counted from today, in the order in which they load. */
  function weekFrom(asked: LatLon, choice: Choice, daysAt: (clock: Clock) => readonly number[]): Reading<LiveWeek> {
    const place = { lat: round5(asked.lat), lon: round5(asked.lon) };
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    const builds = chain.value.map(({ build }) => build.manifest.buildId).join('|');
    const repeat = (): unknown => weekFrom(asked, choice, daysAt);
    const parts = new Map(
      daysAt(clock).map(day => {
        const all = legs.of([builds, clock.zone, clock.date(day)].join('|'), () => legsOn(chain.value, clock, day));
        return [day, partsOn(all, (run, plan) => dayOf(run, place, plan, repeat))];
      })
    );
    const lack = lackOf(chain);
    const days = [...parts.keys()].toSorted((a, b) => a - b);
    const key = [place.lat, place.lon, builds, clock.zone, clock.date(0), days.join(), lack?.state].join('|');
    const answers = days.flatMap(day => parts.get(day)!.map(({ frames }) => frames));
    return weeks.of(key, () => readingOf({ parts, lack, clock, hourOf }), answers);
  }
  return {
    /** `first` is the moment whose day loads first, then the days after it. */
    week: (place: LatLon, choice: Choice, first?: number): Reading<LiveWeek> =>
      inTask(['week', place.lat, place.lon, choiceKey(choice), first].join('|'), () =>
        weekFrom(place, choice, clock => {
          const open = first === undefined ? 0 : dayAt(clock, first);
          const from = Math.min(0, open);
          const days = Array.from({ length: DAYS }, (_, i) => from + i);
          return [...days.filter(day => day >= open), ...days.filter(day => day < open)];
        })
      ),
    /** The day of a moment. */
    day: (place: LatLon, choice: Choice, ms: number): Reading<LiveWeek> =>
      inTask(['day', place.lat, place.lon, choiceKey(choice), ms].join('|'), () =>
        weekFrom(place, choice, clock => [dayAt(clock, ms)])
      )
  };
}
export type Weeks = ReturnType<typeof createWeeks>;
