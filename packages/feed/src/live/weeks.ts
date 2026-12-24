/** One place through every day its runs cover. */
import type { PointFrame } from '@av/client';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import type { Clock } from '../clock.ts';
import type { Choice, Week } from '../feed.ts';
import { blank, LOADING, ready, valueOf, type Reading } from '../reading.ts';
import { hourFrom } from './air.ts';
import { frameAt, type Frame } from './frames.ts';
import type { LiveRun, Runs } from './runs.ts';
import { MOST_SERIES, type Series, type SeriesOf } from './series.ts';

/** Hour of a day that a run has to reach to stand for it. */
const AFTERNOON = 14;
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
type HourOf = (part: LiveRun, frame: PointFrame, moment: Frame, clock: Clock) => Hour | null;

/** An hour is worked out once for each frame and time zone. */
function createHourOf(): HourOf {
  const zones = new Map<string, WeakMap<PointFrame, Hour | null>>();
  return ({ build }, frame, { at, span, shown }, clock) => {
    const made = zones.get(clock.zone) ?? new WeakMap<PointFrame, Hour | null>();
    zones.set(clock.zone, made);
    const held = made.get(frame);
    if (held !== undefined) return held;
    const hour = hourFrom(frame, build, { at, hour: ((clock.t(at) % 24) + 24) % 24, span, outlook: !shown });
    made.set(frame, hour);
    return hour;
  };
}

const reaches = ({ run }: Part, day: number, clock: Clock): boolean => run.end >= clock.ms(day * 24 + AFTERNOON);
/** The hour from the finest run that has it, those that hold the whole day first. Undefined while it is on its way. */
function findHour(parts: readonly Part[], t: number, clock: Clock, hourOf: HourOf): Hour | null | undefined {
  const day = Math.floor(t / 24);
  const order = [...parts].sort((a, b) => Number(reaches(b, day, clock)) - Number(reaches(a, day, clock)));
  for (const { run, series } of order) {
    const moment = series.state === 'blank' ? null : frameAt(run.build, clock.ms(t));
    if (!moment) continue;
    const got = valueOf(series);
    const frame = got?.frames.get(moment.id);
    /* the finest forecast is worth the wait: another one in between would only flicker */
    if (!frame && (!got || got.open)) return undefined;
    const hour = frame && hourOf(run, frame, moment, clock);
    if (hour) return hour;
  }
  return null;
}
function weekOf(parts: readonly Part[], clock: Clock, hourOf: HourOf): Week {
  const found = new Map<number, Hour | null | undefined>();
  return {
    run: day => parts.find(part => part.series.state !== 'blank' && reaches(part, day, clock))?.run ?? null,
    at(t) {
      if (!found.has(t)) found.set(t, findHour(parts, t, clock, hourOf));
      return found.get(t);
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
  /** `first` is the hour on the screen, which comes before all others. */
  function weekAt(where: LatLon, choice: Choice, first?: number): Reading<Held> {
    const place = { lat: round4(where.lat), lon: round4(where.lon) };
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    if (!chain.value.length) return blank('outside');
    const clock = clockOf(place);
    const start = first === undefined ? null : clock.ms(first);
    const parts = chain.value.map((run): Part => ({ run, series: series.at(run, place, start) }));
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
