import { HOUR_MS } from '@av/contracts/time';
import { eligibleRun, precipWindowHours, type PinnedBuild, type PointFrame } from '@av/client';
import type { Api, Place } from './runs.ts';
import { localTime, round } from './hours.ts';

type RainFrame = Pick<PointFrame, 'validTime' | 'intervalStart' | 'intervalEnd'> & { readonly layers: Partial<Record<string, { readonly status: string; readonly value: number | null }>> };
const EXPIRY_MARGIN_MS = 600_000;
/** The rest of the forecast is in hand by now: an answer waits this long for an earlier run. */
const EARLIER_MS = 3_000;

/** The rain `frames` hold from `from` to `to`, no hour twice: how much, how much of the time they cover, and when they start. A frame without a rate over a span of time counts for none of it. */
function fallen(frames: readonly RainFrame[], build: PinnedBuild, from: number, to: number) {
  let mm = 0, coveredMs = 0, startMs = to, upTo = from;
  for (const frame of frames) {
    const rate = frame.layers['precip-rate'], hours = precipWindowHours(build, frame), end = Date.parse(frame.validTime);
    if (!hours || rate?.status !== 'valid' || rate.value === null) continue;
    const start = Math.max(upTo, end - hours * HOUR_MS), stop = Math.min(to, end);
    if (stop <= start) continue;
    mm += rate.value * (stop - start) / HOUR_MS; coveredMs += stop - start;
    startMs = Math.min(startMs, start); upTo = stop;
  }
  return { mm, coveredMs, startMs };
}

/** Rain and snow before a flying day, from the evening before to sunrise. What the run started too late to hold comes from the newest kept run that has it. */
export async function overnightRain(api: Api, build: PinnedBuild, frames: readonly RainFrame[], place: Place, { from, to, timeZone, now, signal }: { from: number; to: number; timeZone: string; now: number; signal: AbortSignal }) {
  const own = fallen(frames, build, from, to);
  let mm = own.mm, coveredMs = own.coveredMs, earlierRun: string | undefined;
  // A kept run's earlier runs are not read: the hours before it stay unread, and said.
  if (Date.parse(build.manifest.cycle) > from && !('kept' in build)) {
    const reads = AbortSignal.any([signal, AbortSignal.timeout(EARLIER_MS)]);
    try {
      const { model } = build.manifest, ptr = build.retained ? build : await api.latest(model, { signal: reads }), ok = (id: string) => eligibleRun(ptr, id, api);
      const id = (ptr.retained ?? []).filter(row => Date.parse(row.cycle) <= from && Date.parse(row.expiresAt) - EXPIRY_MARGIN_MS > now && ok(row.buildId)).sort((a, b) => Date.parse(b.cycle) - Date.parse(a.cycle) || Date.parse(b.expiresAt) - Date.parse(a.expiresAt))[0]?.buildId;
      if (id) {
        const run = await api.run(model, id, { signal: reads });
        const wanted = ok(id) ? run.manifest.frames.filter(frame => Date.parse(frame.validTime) > from && Date.parse(frame.intervalStart) < own.startMs).map(frame => frame.id) : [];
        const before = wanted.length ? fallen((await api.sample(run, { ...place, frames: wanted, layers: ['precip-rate'], signal: reads })).frames, run, from, own.startMs) : null;
        if (before?.coveredMs && ok(id)) { mm += before.mm; coveredMs += before.coveredMs; earlierRun = id; }
      }
    } catch (error) {
      // The hours stay unread, and said.
      if (signal.aborted) throw error;
      console.error('MCP overnight rain failed', String(error));
    }
  }
  const unreadH = round((to - from - coveredMs) / HOUR_MS, 1)!;
  return { from: localTime(from, timeZone), to: localTime(to, timeZone), ...(unreadH ? { mm_partial: coveredMs ? round(mm, 1) : null, hours_not_read: unreadH } : { mm: round(mm, 1) }), ...(earlierRun ? { from_run: earlierRun } : {}) };
}
