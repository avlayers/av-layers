/** One place through every day its runs cover, and a line of such places. */
import {
  hasNativeProfiles,
  pointLiftExpectation,
  type ApiClient,
  type PinnedBuild,
  type PointFrame,
  type PointSeriesLoader
} from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import type { Hour } from '@av/sky';
import { distance, latLon, type LatLon, type Pos } from '@av/pilot';
import type { Along, Choice, Week } from '../feed.ts';
import type { Clock } from '../clock.ts';
import { blank, LOADING, ready, valueOf, type Reading } from '../reading.ts';
import { hourFrom } from './air.ts';
import type { Asks } from './asks.ts';
import type { LiveRun, Runs } from './runs.ts';

const HOUR_MS = 3_600_000;
const NOON = 14;
/** The screen is drawn once a minute: what was not looked at since is not on it. */
const LATELY_MS = 90_000;
/** Places along a line that are asked for: one for each cell of the finest grid, but never more than this. */
const MOST_STOPS = 10;
interface Schedule {
  readonly ids: readonly string[];
  readonly times: readonly number[];
  readonly shown: ReadonlySet<string>;
}
const schedules = new WeakMap<PinnedBuild, Schedule>();
function scheduleOf(build: PinnedBuild): Schedule {
  let made = schedules.get(build);
  if (!made) {
    const { frames } = build.manifest;
    schedules.set(
      build,
      (made = {
        ids: frames.map(({ id }) => id),
        times: frames.map(({ validTime }) => Date.parse(validTime)),
        shown: new Set(renderedFrames(build.manifest).map(({ id }) => id))
      })
    );
  }
  return made;
}
/** The frame that stands for a moment: the nearest, no further away than half its own step. */
export function frameAt(
  build: PinnedBuild,
  ms: number
): { readonly id: string; readonly at: number; readonly span: number; readonly shown: boolean } | null {
  const { ids, times, shown } = scheduleOf(build);
  let low = 0;
  let high = times.length - 1;
  if (high < 0) return null;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle]! < ms) low = middle + 1;
    else high = middle;
  }
  const i = low > 0 && ms - times[low - 1]! <= times[low]! - ms ? low - 1 : low;
  const step = Math.min(
    ...[times[i]! - (times[i - 1] ?? -Infinity), (times[i + 1] ?? Infinity) - times[i]!].filter(Number.isFinite),
    6 * HOUR_MS
  );
  const span = Math.max(1, Math.round(step / HOUR_MS));
  return Math.abs(times[i]! - ms) <= Math.max(HOUR_MS / 2, (span * HOUR_MS) / 2)
    ? { id: ids[i]!, at: times[i]!, span, shown: shown.has(ids[i]!) }
    : null;
}
/** `open` while more frames are on their way. */
interface Series {
  readonly loader: PointSeriesLoader;
  readonly frames: ReadonlyMap<string, PointFrame>;
  readonly open: boolean;
}
interface Part {
  readonly run: LiveRun;
  readonly own: Reading<Series>;
}
/** A frame comes in two halves: the ground of the fine grid, and the air above it. An hour with one of them would be judged on gaps. */
function wholeIn(build: PinnedBuild): (frame: PointFrame) => boolean {
  const { layers, frames } = pointLiftExpectation(build);
  const air = hasNativeProfiles(build);
  return ({ id, profile, layers: own }) => (!air || !!profile) && (!frames.has(id) || layers.some(layer => own[layer]));
}
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const MOST_WEEKS = 60;

export function createWeeks(api: ApiClient, asks: Asks, runs: Runs, clockOf: (place: LatLon) => Clock) {
  const series = ({ build }: LiveRun, place: LatLon, first: number | null): Reading<Series> =>
    asks.ask<Series>(
      'series',
      `${build.manifest.buildId}|${place.lat},${place.lon}`,
      async (signal, soFar) => {
        const loader = api.pointSeries(build, place, { terrain: false, visibility: true });
        const isWhole = wholeIn(build);
        const pack = (frames: readonly PointFrame[], open: boolean): Series => ({
          loader,
          frames: new Map(frames.map(frame => [frame.id, frame])),
          open
        });
        let here: readonly PointFrame[] = [];
        try {
          const { frames } = await loader.load('forecast', signal, {
            frameId: first === null ? null : (frameAt(build, first)?.id ?? null),
            onProgress(some, _all, open) {
              here = some.frames.filter(isWhole);
              if (open && here.length) soFar(pack(here, true));
            }
          });
          return pack(frames, false);
        } catch (error) {
          /* what came stays, and nobody waits for the rest */
          if (here.length) soFar(pack(here, false));
          else loader.dispose();
          throw error;
        }
      },
      { most: MOST_WEEKS, drop: ({ loader }) => loader.dispose() }
    );
  const hours = new Map<string, WeakMap<PointFrame, Hour | null>>();
  const weeks = new Map<string, { readonly parts: readonly Part[]; readonly week: Reading<Week> }>();
  const hoursIn = (zone: string): WeakMap<PointFrame, Hour | null> => {
    let own = hours.get(zone);
    if (!own) hours.set(zone, (own = new WeakMap()));
    return own;
  };

  function weekOf(parts: readonly Part[], clock: Clock): Week {
    const reaches = ({ run }: Part, day: number): boolean => run.end >= clock.ms(day * 24 + NOON);
    const made = hoursIn(clock.zone);
    const found = new Map<number, Hour | null | undefined>();
    const find = (t: number): Hour | null | undefined => {
      const ms = clock.ms(t);
      const day = Math.floor(t / 24);
      for (const {
        run: { build },
        own
      } of [...parts].sort((a, b) => Number(reaches(b, day)) - Number(reaches(a, day)))) {
        const at = own.state === 'blank' ? null : frameAt(build, ms);
        const got = valueOf(own);
        if (!at) continue;
        const frame = got?.frames.get(at.id);
        /* the finest forecast is worth the wait: another one in between would only flicker */
        if (!frame) {
          if (!got || got.open) return undefined;
          continue;
        }
        if (!made.has(frame))
          made.set(
            frame,
            hourFrom(frame, build, {
              at: at.at,
              hour: ((clock.t(at.at) % 24) + 24) % 24,
              span: at.span,
              outlook: !at.shown
            })
          );
        const hour = made.get(frame);
        if (hour) return hour;
      }
      return null;
    };
    return {
      run: day => parts.find(part => part.own.state !== 'blank' && reaches(part, day))?.run ?? null,
      at(t) {
        if (!found.has(t)) found.set(t, find(t));
        return found.get(t);
      }
    };
  }
  function partsOf(
    where: LatLon,
    choice: Choice,
    first?: number
  ): Reading<{ readonly parts: readonly Part[]; readonly week: Reading<Week> }> {
    const place = { lat: round4(where.lat), lon: round4(where.lon) };
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    const start = first === undefined ? null : clock.ms(first);
    const parts = chain.value.map((run): Part => ({ run, own: series(run, place, start) }));
    if (!parts.length) return blank('outside');
    /* the same week for the same answers, so a drawing can tell that nothing changed */
    const key = [place.lat, place.lon, choice.model, choice.before, clock.zone, clock.date(0)].join('|');
    const held = weeks.get(key);
    if (held && held.parts.length === parts.length && held.parts.every(({ own }, i) => own === parts[i]!.own))
      return ready(held);
    const week: Reading<Week> = parts.every(({ own }) => own.state === 'blank')
      ? (parts[0]!.own as Reading<never>)
      : parts.some(({ own }) => own.state === 'ready')
        ? ready(weekOf(parts, clock))
        : LOADING;
    const made = { parts, week };
    if (weeks.size >= MOST_WEEKS) weeks.clear();
    weeks.set(key, made);
    return ready(made);
  }
  /** Loads what is on the screen from a new run before it takes over. */
  async function follow(next: LiveRun, held: LiveRun): Promise<void> {
    const old = `${held.build.manifest.buildId}|`;
    const own = `${next.build.manifest.buildId}|`;
    await Promise.all(
      asks
        .held('series', LATELY_MS)
        .filter(([key]) => key.startsWith(old))
        .map(async ([key]) => {
          const [lat = 0, lon = 0] = key.slice(old.length).split(',').map(Number);
          const again = own + key.slice(old.length);
          series(next, { lat, lon }, null);
          await asks.done('series', again);
          if (series(next, { lat, lon }, null).state === 'blank') {
            asks.drop('series', again);
            throw new Error('The new run did not load');
          }
        })
    );
  }
  const week = (place: LatLon, choice: Choice, first?: number): Reading<Week> => {
    const all = partsOf(place, choice, first);
    return all.state === 'ready' ? all.value.week : all;
  };
  return {
    week,
    follow,
    along(points: readonly Pos[], choice: Choice): Reading<Along> {
      if (points.length < 2) return blank('outside');
      const chain = runs.chain(latLon(points[0]!), choice);
      if (chain.state !== 'ready') return chain;
      const legs = points.slice(1).map((to, i) => distance(points[i]!, to));
      const length = legs.reduce((a, b) => a + b, 0);
      const every = Math.max((chain.value[0]?.gridKm ?? 7) * 1000, length / (MOST_STOPS - 1), 1);
      const stops: Pos[] = [points[0]!];
      let left = every;
      legs.forEach((metres, i) => {
        const [ax, ay] = points[i]!;
        const [bx, by] = points[i + 1]!;
        for (let at = left; at < metres; at += every)
          stops.push([ax + ((bx - ax) * at) / metres, ay + ((by - ay) * at) / metres]);
        left = (left - metres) % every;
        if (left <= 0) left += every;
      });
      stops.push(points.at(-1)!);
      const read = stops.map(at => partsOf(latLon(at), choice));
      if (
        read.some(
          one =>
            one.state === 'loading' ||
            (one.state === 'ready' && one.value.parts.some(({ own }) => own.state === 'loading' || valueOf(own)?.open))
        )
      )
        return LOADING;
      const known = read.flatMap((one, i) => {
        const here = one.state === 'ready' ? valueOf(one.value.week) : null;
        return here ? [{ at: stops[i]!, week: here }] : [];
      });
      const [start] = read;
      return known.length
        ? ready({ near: at => known.reduce((a, b) => (distance(b.at, at) < distance(a.at, at) ? b : a)).week })
        : start!.state === 'ready'
          ? (start!.value.week as Reading<never>)
          : start!;
    }
  };
}
