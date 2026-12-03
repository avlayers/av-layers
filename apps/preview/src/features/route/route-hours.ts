import type { RouteSampleValues } from '@av/client';
import { cumulativeM, flightMs, nearestFrame, pointAlong, type RouteSample, type Turnpoint } from './route-model';
import { condition, CONDITIONS, type Condition } from './route-reading';

interface Frame { readonly id: string; readonly validMs: number }

/** Start hours shown: the selected day's frames from this hour to the last before `LAST_HOUR`, a fixed row whatever the selected hour. */
const FIRST_HOUR = 6, LAST_HOUR = 21;
/** Points read per start hour: turnpoints and leg middles, thinned to this many. */
const POINTS = 16;
/** An hour takes the worst condition over at least this share of its route. */
const HOUR_SHARE = 0.25;

/** The days of the run and the daytime start hours of the selected frame's day, on the map's clock (`offsetMinutes`). */
export function startHours(frames: readonly Frame[], selected: string, offsetMinutes: (ms: number) => number, daylight?: (ms: number) => boolean): {
  day: string | null; days: { key: string; weekday: number; frame: string }[]; hours: { frame: string; hour: number }[];
} {
  const local = (ms: number) => new Date(ms + offsetMinutes(ms) * 60_000);
  const at = frames.find(frame => frame.id === selected);
  if (!at) return { day: null, days: [], hours: [] };
  const hourOf = local(at.validMs).getUTCHours(), dayOf = (ms: number) => local(ms).toISOString().slice(0, 10);
  // Hours with the sun up at the route's start; a fixed window where the sun is unknown.
  const daytime = (frame: Frame) => {
    if (daylight) return daylight(frame.validMs);
    const hour = local(frame.validMs).getUTCHours(); return hour >= FIRST_HOUR && hour < LAST_HOUR;
  };
  const byDay = new Map<string, Frame[]>();
  for (const frame of frames) if (daytime(frame)) byDay.set(dayOf(frame.validMs), [...(byDay.get(dayOf(frame.validMs)) ?? []), frame]);
  // Each day opens at the frame nearest the selected hour, so changing day keeps the plan's start time.
  const days = [...byDay].map(([key, list]) => ({
    key, weekday: local(list[0]!.validMs).getUTCDay(),
    frame: list.reduce((best, frame) => Math.abs(local(frame.validMs).getUTCHours() - hourOf) < Math.abs(local(best.validMs).getUTCHours() - hourOf) ? frame : best).id
  }));
  const hours = (byDay.get(dayOf(at.validMs)) ?? []).map(frame => ({ frame: frame.id, hour: local(frame.validMs).getUTCHours() }));
  return { day: dayOf(at.validMs), days, hours };
}

/** A few points along the route at their ETA from each start, sharing samples across starts; -1 marks a point past the run. */
export function hourSamples(points: readonly Turnpoint[], starts: readonly string[], frames: readonly Frame[], speedMps: number, legSpeedMps?: readonly number[]): {
  samples: RouteSample[]; byStart: number[][];
} {
  const cumulative = cumulativeM(points), length = cumulative.at(-1) ?? 0;
  const along = [...cumulative, ...cumulative.slice(1).map((m, i) => (m + cumulative[i]!) / 2)].sort((a, b) => a - b);
  const kept = along.length <= POINTS ? along : Array.from({ length: POINTS }, (_, i) => along[Math.round(i * (along.length - 1) / (POINTS - 1))]!);
  const samples: RouteSample[] = [], seen = new Map<string, number>();
  const byStart = starts.map(id => {
    const start = frames.find(frame => frame.id === id);
    if (!start || length <= 0) return [];
    return kept.flatMap(atM => {
      const etaMs = start.validMs + flightMs(cumulative, atM, speedMps, legSpeedMps), frame = nearestFrame(frames, etaMs);
      if (!frame) return [-1];
      const key = `${frame}|${atM}`;
      let index = seen.get(key);
      if (index === undefined) {
        const at = pointAlong(points, cumulative, atM);
        index = samples.push({ atM, lat: Math.round(at.lat * 1e4) / 1e4, lon: Math.round(at.lon * 1e4) / 1e4, leg: at.leg, etaMs, frame }) - 1;
        seen.set(key, index);
      }
      return [index];
    });
  });
  return { samples, byStart };
}

/**
 * Each start's condition: the worst one over at least a quarter of its points with data (a point past the run has
 * none); and whether any point meets a hazard.
 */
export function hourConditions(byStart: readonly number[][], values: readonly (RouteSampleValues | null)[], groundAt: (atM: number) => number, samples: readonly RouteSample[]): { condition: Condition; hazard: boolean }[] {
  return byStart.map(indices => {
    const met = indices.map(i => i < 0 ? 'none' : condition(values[i], groundAt(samples[i]!.atM)));
    const known = met.filter(item => item !== 'none');
    const share = (kind: Condition) => known.filter(item => item === kind).length / (known.length || 1);
    return { condition: known.length ? CONDITIONS.find(kind => share(kind) >= HOUR_SHARE) ?? 'good' : 'none', hazard: met.includes('hazard') };
  });
}
