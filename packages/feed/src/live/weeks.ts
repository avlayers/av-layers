/** One place through every day its runs cover, and a line of such places. */
import type { ApiClient, PinnedBuild, PointFrame, PointSeriesLoader } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import type { Hour } from '@av/sky';
import { distance, latLon, type LatLon, type Pos } from '@av/pilot';
import type { Along, Choice, Week } from '../feed.ts';
import type { Clock } from '../clock.ts';
import { blank, LOADING, ready, valueOf, type Reading } from '../reading.ts';
import { hourFrom } from './air.ts';
import type { Asks } from './asks.ts';
import type { LiveRun, Runs } from './runs.ts';

const HOUR_MS = 3_600_000, NOON = 14;
/** Places along a line that are asked for: one for each cell of the finest grid, but never more than this. */
const MOST_STOPS = 10;
interface Schedule { readonly ids: readonly string[]; readonly times: readonly number[]; readonly shown: ReadonlySet<string> }
const schedules = new WeakMap<PinnedBuild, Schedule>();
function scheduleOf(build: PinnedBuild): Schedule {
  let made = schedules.get(build);
  if (!made) { const { frames } = build.manifest; schedules.set(build, made = { ids: frames.map(({ id }) => id), times: frames.map(({ validTime }) => Date.parse(validTime)), shown: new Set(renderedFrames(build.manifest).map(({ id }) => id)) }); }
  return made;
}
/** The frame that stands for a moment: the nearest, no further away than half its own step. */
export function frameAt(build: PinnedBuild, ms: number): { readonly id: string; readonly at: number; readonly span: number; readonly shown: boolean } | null {
  const { ids, times, shown } = scheduleOf(build);
  let low = 0, high = times.length - 1;
  if (high < 0) return null;
  while (low < high) { const middle = (low + high) >> 1; if (times[middle]! < ms) low = middle + 1; else high = middle; }
  const i = low > 0 && ms - times[low - 1]! <= times[low]! - ms ? low - 1 : low, step = Math.min(...[times[i]! - (times[i - 1] ?? -Infinity), (times[i + 1] ?? Infinity) - times[i]!].filter(Number.isFinite), 6 * HOUR_MS), span = Math.max(1, Math.round(step / HOUR_MS));
  return Math.abs(times[i]! - ms) <= Math.max(HOUR_MS / 2, (span * HOUR_MS) / 2) ? { id: ids[i]!, at: times[i]!, span, shown: shown.has(ids[i]!) } : null;
}
interface Series { readonly loader: PointSeriesLoader; readonly frames: ReadonlyMap<string, PointFrame> }
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

export function createWeeks(api: ApiClient, asks: Asks, runs: Runs, clockOf: (place: LatLon) => Clock) {
  const series = ({ build }: LiveRun, place: LatLon): Reading<Series> => asks.ask<Series>('series', `${build.manifest.buildId}|${place.lat},${place.lon}`, async (signal, soFar) => {
    const loader = api.pointSeries(build, place, { terrain: false, visibility: true }), pack = (frames: readonly PointFrame[]): Series => ({ loader, frames: new Map(frames.map(frame => [frame.id, frame])) });
    try { return pack((await loader.load('forecast', signal, { onProgress: ({ frames }) => { if (frames.length) soFar(pack(frames)); } })).frames); } catch (error) { loader.dispose(); throw error; }
  }, { most: 60, drop: ({ loader }) => loader.dispose() });
  const hours = new WeakMap<PointFrame, Hour | null>(), weeks = new WeakMap<object, Week>();

  function week(where: LatLon, choice: Choice): Reading<Week> {
    const place = { lat: round4(where.lat), lon: round4(where.lon) }, chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const parts = chain.value.map(run => ({ run, own: series(run, place) })), known = parts.flatMap(({ run, own }) => { const value = valueOf(own); return value ? [{ run, series: value }] : []; });
    if (!known.length) { const wrong = parts.find(({ own }) => own.state === 'blank'); return wrong && parts.every(({ own }) => own.state === 'blank') ? wrong.own as Reading<never> : parts.length ? LOADING : blank('outside'); }
    const held = weeks.get(known.at(-1)!.series), clock = clockOf(place);
    if (held && known.length === 1) return ready(held);
    const reaches = ({ run }: (typeof known)[number], day: number) => run.end >= clock.ms(day * 24 + NOON);
    const own: Week = {
      run: day => known.find(one => reaches(one, day))?.run ?? null,
      at(t) {
        const ms = clock.ms(t), day = Math.floor(t / 24);
        for (const { run: { build }, series: { frames } } of [...known].sort((a, b) => Number(reaches(b, day)) - Number(reaches(a, day)))) {
          const at = frameAt(build, ms), frame = at && frames.get(at.id);
          if (!at || !frame) continue;
          if (!hours.has(frame)) hours.set(frame, hourFrom(frame, build, { at: at.at, hour: ((clock.t(at.at) % 24) + 24) % 24, span: at.span, outlook: !at.shown }));
          const hour = hours.get(frame);
          if (hour) return hour;
        }
        return null;
      }
    };
    if (known.length === 1) weeks.set(known[0]!.series, own);
    return ready(own);
  }
  return {
    week,
    along(points: readonly Pos[], choice: Choice): Reading<Along> {
      if (points.length < 2) return blank('outside');
      const chain = runs.chain(latLon(points[0]!), choice);
      if (chain.state !== 'ready') return chain;
      const legs = points.slice(1).map((to, i) => distance(points[i]!, to)), length = legs.reduce((a, b) => a + b, 0), every = Math.max((chain.value[0]?.gridKm ?? 7) * 1000, length / (MOST_STOPS - 1), 1), stops: Pos[] = [points[0]!];
      let left = every;
      legs.forEach((metres, i) => { const [ax, ay] = points[i]!, [bx, by] = points[i + 1]!; for (let at = left; at < metres; at += every) stops.push([ax + ((bx - ax) * at) / metres, ay + ((by - ay) * at) / metres]); left = (left - metres) % every; if (left <= 0) left += every; });
      stops.push(points.at(-1)!);
      const read = stops.map(at => ({ at, week: week(latLon(at), choice) })), known = read.flatMap(({ at, week: one }) => { const value = valueOf(one); return value ? [{ at, week: value }] : []; });
      if (!known.length) return read[0]!.week.state === 'blank' ? read[0]!.week as Reading<never> : LOADING;
      return read.some(({ week: one }) => one.state === 'loading') ? LOADING : ready({ near: at => known.reduce((a, b) => distance(b.at, at) < distance(a.at, at) ? b : a).week });
    }
  };
}
