import { solarPosition } from '@av/solar';
import type { RouteSample } from './model.ts';
import { conditionRuns, NAMED_MIN_M, type Condition } from './reading.ts';

/** Why a flight ends before its goal, in the order a tie at one place is named. */
type StopWhy = 'wind_blocks' | 'night' | 'past_run' | 'no_lift' | 'unknown';

/** Where a flight ends, `atM` along the line, and why. */
export interface Stop { readonly atM: number; readonly why: StopWhy }

const ORDER: readonly StopWhy[] = ['wind_blocks', 'night', 'past_run', 'no_lift', 'unknown'];
const JOINED: Partial<Record<Condition, StopWhy>> = { nolift: 'no_lift', none: 'unknown' };

/** Whether the sun is down where and when the pilot reaches `sample`. */
export const darkAt = (sample: Pick<RouteSample, 'lat' | 'lon' | 'etaMs'>): boolean => Number.isFinite(sample.etaMs) && !solarPosition(sample.lat, sample.lon, sample.etaMs).isDaylight;

/**
 * The first place a flight ends: where the wind stops progress, the first arrival after dark, the first arrival past the
 * run's last frame, or the start of the first stretch of no lift and unknown (adjacent ones joined) of `NAMED_MIN_M` or
 * more, named by its first condition. The earliest wins; a tie goes by `StopWhy` order. Null when the line is flown to its end.
 * `conditions` are per sample, as `condition()` gives them.
 */
export function firstStop(
  samples: readonly RouteSample[], conditions: readonly Condition[], lengthM: number,
  options: { readonly blockedAtM?: number | null } = {}
): Stop | null {
  const found: Stop[] = [];
  const blocked = samples.findIndex(sample => !Number.isFinite(sample.etaMs));
  if (options.blockedAtM != null) found.push({ atM: options.blockedAtM, why: 'wind_blocks' });
  else if (blocked >= 0) found.push({ atM: samples[blocked]!.atM, why: 'wind_blocks' });
  const night = samples.findIndex(sample => darkAt(sample));
  if (night >= 0) found.push({ atM: samples[night]!.atM, why: 'night' });
  const past = samples.findIndex(sample => Number.isFinite(sample.etaMs) && sample.frame === null);
  if (past >= 0) found.push({ atM: samples[past]!.atM, why: 'past_run' });
  let runStart = NaN, runWhy: StopWhy | null = null;
  // Past a stop of its own (wind, dark, past the run) a sample never starts a joined stretch.
  const own = conditions.map((kind, i) => Number.isFinite(samples[i]!.etaMs) && samples[i]!.frame !== null && !darkAt(samples[i]!) ? kind : 'past' as const);
  for (const [startM, endM, kind] of conditionRuns(samples, own, lengthM)) {
    const why = kind === 'past' ? undefined : JOINED[kind];
    if (!why) { runWhy = null; continue; }
    if (!runWhy) { runStart = startM; runWhy = why; }
    if (endM - runStart >= NAMED_MIN_M) { found.push({ atM: runStart, why: runWhy }); break; }
  }
  return found.reduce<Stop | null>((best, stop) =>
    !best || stop.atM < best.atM || (stop.atM === best.atM && ORDER.indexOf(stop.why) < ORDER.indexOf(best.why)) ? stop : best, null);
}
