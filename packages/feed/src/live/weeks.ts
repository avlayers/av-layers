/** The forecast of a place for its days, each hour from the finest run that has it. */
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/air';
import { Cache } from '@av/air/cache';
import { hourOfDay, type Clock } from '../clock.ts';
import { choiceKey, DAYS, type Choice, type Week } from '../feed.ts';
import { blank, lackOf, mapReading, ready, valueOf, worstLack, type Reading } from '../reading.ts';
import { fromRun } from '../standin.ts';
import { hourFrom, type Frames } from './air.ts';
import { MAX_DAYS, type DayFrames, type DayOf } from './days.ts';
import { inInterval, momentIn, type Moment } from './frames.ts';
import { createPairCache } from './paircache.ts';
import type { RequestCache } from './requests.ts';
import { inOrder, type LiveRun, type Runs } from './runs/index.ts';

/** A week with the build of each hour. */
export interface LiveWeek extends Week {
  run(ms: number): LiveRun | null;
}
type HourOf = (run: LiveRun, frames: Frames, when: Moment, ms: number, clock: Clock) => Hour | null;

/** A frame pair has two possible forecasts, inside and outside the rain and gust interval. Only the arrival time varies. */
export function createHourOf(): HourOf {
  const once = createPairCache();
  return ({ build, isWithdrawn }, frames, { now, next }, ms, clock) => {
    const made = once(frames.now, frames.next, () => new Map<boolean, Hour | null>());
    const key = inInterval(build, next.id, ms);
    const cached = made.get(key);
    const hour = hourOfDay(clock, ms);
    if (cached === null || (cached?.at === ms && cached.hour === hour)) return cached;
    const weather = cached
      ? { ...cached, at: ms, hour }
      : hourFrom(frames, build, {
          at: ms,
          hour,
          validAt: now.at,
          rough: next.hourly ? null : 'outlook'
        });
    made.set(key, weather);
    return fromRun(weather, isWithdrawn);
  };
}

/** The local hours of a day that are loaded: those that can have light, and one more on both sides for the clock of a neighbour. */
const FIRST_HOUR = 3;
const LAST_HOUR = 23;
const HOURS = Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, i) => FIRST_HOUR + i);
const dayAt = (clock: Clock, ms: number): number => Math.floor(clock.t(ms) / 24);

/** A run for a day, and the hours that it has. */
interface Leg {
  readonly run: LiveRun;
  readonly moments: readonly (readonly [number, Moment])[];
  readonly ids: readonly string[];
}
const idsOf = (moments: Leg['moments']): readonly string[] => [
  ...new Set(moments.flatMap(([, { now, next }]) => [now.id, next.id]))
];
/** The runs that have a day, in the order of their use. */
function legsOn(chain: readonly LiveRun[], clock: Clock, day: number): readonly Leg[] {
  return inOrder(chain, clock.ms(day * 24 + FIRST_HOUR), clock).flatMap(run => {
    const moments: [number, Moment][] = [];
    for (const hour of HOURS) {
      const moment = momentIn(run.build, clock.ms(day * 24 + hour));
      if (moment) moments.push([hour, moment]);
    }
    if (!moments.length) return [];
    return [{ run, moments, ids: idsOf(moments) }];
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
  readonly chain: readonly LiveRun[];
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
    const day = valueOf(frames);
    const now = day?.get(moment.now.id);
    const next = day?.get(moment.next.id);
    const hour = now && next && hourOf(run, { now, next }, moment, ms, clock);
    if (hour) return { hour, run };
  }
  return lack?.state === 'loading' ? undefined : null;
}
function weekOf(sources: Sources): LiveWeek {
  // Enough for the whole time bar. Route samples at arbitrary milliseconds must age out.
  const found = new Cache<number, Answer>(DAYS * 24);
  const find = (ms: number) => found.of(ms, () => findHour(sources, ms));
  return {
    get start() {
      return Math.min(...sources.chain.map(run => run.start));
    },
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
const framesOf = (parts: readonly Part[]) => parts.map(part => part.frames);
function readingOf(sources: Sources): Reading<LiveWeek> {
  const answers = [...sources.parts.values()].flatMap(framesOf);
  const lacks = [...answers.map(lackOf), sources.lack];
  if (answers.some(({ state }) => state === 'ready')) return ready(weekOf(sources), worstLack(lacks));
  return lacks.find(lack => lack?.state === 'loading') ?? worstLack(lacks) ?? blank('outside');
}

/** Greatest number of cached weeks. */
const MAX_WEEKS = 25;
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
  function partsOn(
    all: readonly Leg[],
    ask: (run: LiveRun, ids: readonly string[]) => Reading<DayFrames>
  ): readonly Part[] {
    const open = new Set(HOURS);
    const parts: Part[] = [];
    for (const { run, moments, ids } of all) {
      const wanted = parts.length ? moments.filter(([hour]) => open.has(hour)) : moments;
      if (!wanted.length) continue;
      const frames = ask(run, wanted === moments ? ids : idsOf(wanted));
      parts.push({ run, frames });
      if (all.length === 1) return parts;
      const has = ({ id }: Moment['now']): boolean => frames.state === 'loading' || !!valueOf(frames)?.has(id);
      for (const [hour, { now, next }] of wanted) if (has(now) && has(next)) open.delete(hour);
      if (!open.size) break;
    }
    return parts;
  }
  /** `days` are the days that it has, counted from today, in the order in which they load. */
  function weekFrom(
    asked: LatLon,
    choice: Choice,
    daysAt: (clock: Clock) => readonly number[],
    cache = true
  ): Reading<LiveWeek> {
    const place = { lat: round5(asked.lat), lon: round5(asked.lon) };
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    /* A renewal can change the run's status without changing its build or frames. */
    const builds = chain.value.map(({ build }) => build.manifest.buildId).join('|');
    const repeat = (): unknown => weekFrom(asked, choice, daysAt, cache);
    const parts = new Map(
      daysAt(clock).map(day => {
        const all = legs.of(
          [builds, clock.zone, clock.date(day)].join('|'),
          () => legsOn(chain.value, clock, day),
          chain.value
        );
        return [day, partsOn(all, (run, ids) => dayOf(run, place, ids, repeat))];
      })
    );
    const lack = lackOf(chain);
    const make = () => readingOf({ chain: chain.value, parts, lack, clock, hourOf });
    if (!cache) return make();
    const days = [...parts.keys()].sort((a, b) => a - b);
    const key = [place.lat, place.lon, builds, clock.zone, clock.date(0), days.join(), lack?.state].join('|');
    const answers = days.flatMap(day => framesOf(parts.get(day)!));
    return weeks.of(key, make, [...chain.value, ...answers]);
  }
  return {
    /** `first` is the moment whose day loads first, then the days after it. */
    week: (place: LatLon, choice: Choice, first?: number): Reading<LiveWeek> =>
      inTask(['week', place.lat, place.lon, choiceKey(choice), first].join('|'), () =>
        weekFrom(place, choice, clock => {
          const open = first === undefined ? 0 : dayAt(clock, first);
          const from = Math.min(0, open);
          const days = Array.from({ length: DAYS }, (_, i) => from + i);
          return open > 0 ? days.slice(open).concat(days.slice(0, open)) : days;
        })
      ),
    /** A marker can read the tile directly. Keep only the hour when the tile leaves. */
    hour: (place: LatLon, choice: Choice, ms: number) =>
      mapReading(
        weekFrom(place, choice, clock => [dayAt(clock, ms)], false),
        week => week.at(ms)
      ),
    /** The day of a moment. */
    day: (place: LatLon, choice: Choice, ms: number): Reading<LiveWeek> =>
      inTask(['day', place.lat, place.lon, choiceKey(choice), ms].join('|'), () =>
        weekFrom(place, choice, clock => [dayAt(clock, ms)])
      )
  };
}
export type Weeks = ReturnType<typeof createWeeks>;
