/** One place through every day its runs cover. */
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { hourOfDay, type Clock } from '../clock.ts';
import type { Choice, Week } from '../feed.ts';
import { blank, LOADING, ready, valueOf, type Reading } from '../reading.ts';
import { hourFrom, type Frames } from './air.ts';
import { momentIn, type Moment } from './frames.ts';
import { createOnce } from './once.ts';
import { wholeDayFirst, type LiveRun, type Runs } from './runs.ts';
import { MOST_SERIES, type Series, type SeriesOf } from './series.ts';

interface Part {
  readonly run: LiveRun;
  readonly series: Reading<Series>;
}
interface Held {
  readonly parts: readonly Part[];
  readonly week: Reading<Week>;
  /** Some of it is still on its way. */
  readonly open: boolean;
}
type HourOf = (run: LiveRun, frames: Frames, when: Moment, ms: number, clock: Clock) => Hour | null;

/** An hour is worked out once for its frames, its moment and its time zone. */
function createHourOf(): HourOf {
  const once = createOnce();
  return ({ build }, frames, { next }, ms, clock) => {
    const made = once(frames.now, frames.next, () => new Map<string, Hour | null>());
    const key = `${ms}|${clock.zone}`;
    const held = made.get(key);
    if (held !== undefined) return held;
    const hour = hourFrom(frames, build, { at: ms, hour: hourOfDay(clock, ms), rough: !next.shown });
    made.set(key, hour);
    return hour;
  };
}

interface Answer {
  readonly hour: Hour;
  readonly run: LiveRun;
}
/** The hour from the finest run that has it, those that hold the whole day first. Undefined while it is on its way. */
function findHour(parts: readonly Part[], ms: number, clock: Clock, hourOf: HourOf): Answer | null | undefined {
  const order = wholeDayFirst(ms, clock);
  for (const { run, series } of [...parts].sort((a, b) => order(a.run, b.run))) {
    const moment = series.state === 'blank' ? null : momentIn(run.build, ms);
    if (!moment) continue;
    const got = valueOf(series);
    const now = got?.frames.get(moment.now.id);
    const next = got?.frames.get(moment.next.id);
    /* the finest forecast is worth the wait: another one in between would only flicker */
    if (!(now && next) && (!got || got.open)) return undefined;
    const hour = now && next && hourOf(run, { now, next }, moment, ms, clock);
    if (hour) return { hour, run };
  }
  return null;
}
function weekOf(parts: readonly Part[], clock: Clock, hourOf: HourOf): Week {
  const found = new Map<number, Answer | null | undefined>();
  const find = (ms: number): Answer | null | undefined => {
    if (!found.has(ms)) found.set(ms, findHour(parts, ms, clock, hourOf));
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
      return parts.find(({ run, series }) => series.state !== 'blank' && run.end >= ms)?.run ?? null;
    }
  };
}
function readingOf(parts: readonly Part[], clock: Clock, hourOf: HourOf): Reading<Week> {
  if (parts.some(({ series }) => series.state === 'ready')) return ready(weekOf(parts, clock, hourOf));
  return (parts.find(({ series }) => series.state === 'loading')?.series ?? parts[0]!.series) as Reading<never>;
}

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;
export function createWeeks(series: SeriesOf, runs: Runs, clockOf: (place: LatLon) => Clock) {
  const hourOf = createHourOf();
  const weeks = new Map<string, Held>();
  /** `first` is the moment on the screen, which comes before all others. */
  function weekAt(where: LatLon, choice: Choice, first?: number): Reading<Held> {
    const place = { lat: round4(where.lat), lon: round4(where.lon) };
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    if (!chain.value.length) return blank('outside');
    const clock = clockOf(place);
    const parts = chain.value.map((run): Part => ({ run, series: series.at(run, place, first ?? null) }));
    /* the same week for the same answers, so a drawing can tell that nothing changed */
    const key = [place.lat, place.lon, choice.model, choice.before, clock.zone, clock.date(0)].join('|');
    const held = weeks.get(key);
    if (held?.parts.length === parts.length && held.parts.every((part, i) => part.series === parts[i]!.series))
      return ready(held);
    const made = {
      parts,
      week: readingOf(parts, clock, hourOf),
      open: parts.some(({ series: own }) => own.state === 'loading' || valueOf(own)?.open)
    };
    if (weeks.size >= MOST_SERIES) weeks.clear();
    weeks.set(key, made);
    return ready(made);
  }
  return {
    week(place: LatLon, choice: Choice, first?: number): Reading<Week> {
      const held = weekAt(place, choice, first);
      return held.state === 'ready' ? held.value.week : held;
    },
    /** The week once all of it is here. */
    whole(place: LatLon, choice: Choice): Reading<Week> {
      const held = weekAt(place, choice);
      if (held.state !== 'ready') return held;
      return held.value.open ? LOADING : held.value.week;
    }
  };
}
export type Weeks = ReturnType<typeof createWeeks>;
