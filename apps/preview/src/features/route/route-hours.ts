import type { RouteSampleValues } from '@av/client';
import { cumulativeM, pointAlong, type RouteSample, type Turnpoint } from './route-model';
import { condition, type Condition } from './route-reading';

interface Frame { readonly id: string; readonly validMs: number }

/** Start hours shown: the selected frame's local day, from this hour to the last before `LAST_HOUR`. */
const FIRST_HOUR = 6, LAST_HOUR = 21;
/** Points read per start hour: turnpoints and leg middles, thinned to this many. */
const POINTS = 16;
const RANK: Readonly<Record<Condition, number>> = { hazard: 5, nolift: 4, low: 3, weak: 2, good: 1, none: 0 };

/** The days of the run and the daytime start hours of the selected frame's day, on the map's clock (`offsetMinutes`). */
export function startHours(frames: readonly Frame[], selected: string, offsetMinutes: (ms: number) => number): {
  day: string | null; days: { key: string; weekday: number; frame: string }[]; hours: { frame: string; hour: number }[];
} {
  const local = (ms: number) => new Date(ms + offsetMinutes(ms) * 60_000);
  const at = frames.find(frame => frame.id === selected);
  if (!at) return { day: null, days: [], hours: [] };
  const hourOf = local(at.validMs).getUTCHours(), dayOf = (ms: number) => local(ms).toISOString().slice(0, 10);
  const byDay = new Map<string, Frame[]>();
  for (const frame of frames) byDay.set(dayOf(frame.validMs), [...(byDay.get(dayOf(frame.validMs)) ?? []), frame]);
  // Each day opens at the frame nearest the selected hour, so changing day keeps the plan's start time.
  const days = [...byDay].map(([key, list]) => ({
    key, weekday: local(list[0]!.validMs).getUTCDay(),
    frame: list.reduce((best, frame) => Math.abs(local(frame.validMs).getUTCHours() - hourOf) < Math.abs(local(best.validMs).getUTCHours() - hourOf) ? frame : best).id
  }));
  const hours = (byDay.get(dayOf(at.validMs)) ?? []).map(frame => ({ frame: frame.id, hour: local(frame.validMs).getUTCHours() }))
    .filter(item => item.hour >= FIRST_HOUR && item.hour < LAST_HOUR || item.frame === selected);
  return { day: dayOf(at.validMs), days, hours };
}

/** One read per start hour: a few points along the route at their ETA from that start, sharing frames across starts. */
export function hourSamples(points: readonly Turnpoint[], starts: readonly string[], frames: readonly Frame[], speedMps: number): {
  samples: RouteSample[]; byStart: number[][];
} {
  const cumulative = cumulativeM(points), length = cumulative.at(-1) ?? 0;
  const along = [...cumulative, ...cumulative.slice(1).map((m, i) => (m + cumulative[i]!) / 2)].sort((a, b) => a - b);
  const kept = along.length <= POINTS ? along : Array.from({ length: POINTS }, (_, i) => along[Math.round(i * (along.length - 1) / (POINTS - 1))]!);
  const last = frames.at(-1);
  const nearest = (ms: number) => !last || ms > last.validMs + 1_800_000 ? null
    : frames.reduce((best, frame) => Math.abs(frame.validMs - ms) < Math.abs(best.validMs - ms) ? frame : best);
  const samples: RouteSample[] = [], seen = new Map<string, number>();
  const byStart = starts.map(id => {
    const start = frames.find(frame => frame.id === id);
    if (!start || length <= 0) return [];
    return kept.flatMap(atM => {
      const etaMs = start.validMs + atM / speedMps * 1000, frame = nearest(etaMs);
      if (!frame) return [];
      const key = `${frame.id}|${atM}`;
      let index = seen.get(key);
      if (index === undefined) {
        const at = pointAlong(points, cumulative, atM);
        index = samples.push({ atM, lat: Math.round(at.lat * 1e4) / 1e4, lon: Math.round(at.lon * 1e4) / 1e4, leg: at.leg, etaMs, frame: frame.id }) - 1;
        seen.set(key, index);
      }
      return [index];
    });
  });
  return { samples, byStart };
}

/** The worst condition met from each start (`none` without data), with ground under each sample from `groundAt`. */
export function hourConditions(byStart: readonly number[][], values: readonly (RouteSampleValues | null)[], groundAt: (atM: number) => number, samples: readonly RouteSample[]): Condition[] {
  return byStart.map(indices => indices.reduce<Condition>((worst, i) => {
    const next = condition(values[i], groundAt(samples[i]!.atM));
    return RANK[next] > RANK[worst] ? next : worst;
  }, 'none'));
}
