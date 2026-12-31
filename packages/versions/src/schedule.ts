import {
  MIN_SPEED_KMH,
  MAX_SPEED_KMH,
  MIN_LEG_SPEED_KMH,
  MAX_LEG_SPEED_KMH,
  MAX_LEGS,
  MAX_DWELL_SECONDS
} from '@av/contracts/route-limits';
import { KPH_PER_MPS } from '@av/contracts/units';

/** A routeSchedule link carries its forecast identity, UTC departure, polar and timings as one value. */
interface Schedule<Polar extends string> {
  readonly model: string;
  readonly cycle: number;
  readonly buildId: string;
  readonly startMs: number;
  readonly polar: Polar;
  /** Average and per-leg speeds in m/s. */
  readonly speed: number;
  readonly launchDwellS: number;
  readonly legSpeeds: readonly number[];
}

const SPEED_PRECISION = 100;
export const scheduleKmh = (mps: number): number => Math.round(mps * (KPH_PER_MPS * SPEED_PRECISION)) / SPEED_PRECISION;
export function encodeSchedule(value: Schedule<string>): string {
  const { model, cycle, buildId, startMs, polar, speed, launchDwellS, legSpeeds } = value;
  return [
    1,
    model,
    cycle,
    buildId,
    startMs,
    polar,
    scheduleKmh(speed),
    Math.round(launchDwellS),
    ...legSpeeds.map(scheduleKmh)
  ].join();
}

export function readSchedule<P extends string>(
  text: string | null,
  startMs: number,
  legs: number,
  polars: readonly P[]
): Schedule<P> | null {
  if (!text || text.length > 256 || legs < 1 || legs > MAX_LEGS || !Number.isSafeInteger(startMs)) return null;
  const [version, model = '', epoch = '', buildId = '', start, wing, average = '', dwell = '', ...parts] =
    text.split(',');
  if (version !== '1' || start !== String(startMs) || parts.length !== legs) return null;
  if (
    !/^[a-z0-9-]{2,24}$/.test(model) ||
    !/^\d{13}$/.test(epoch) ||
    !/^(?:sample|\d{8}T\d{6}Z-[a-f0-9-]{36})$/.test(buildId)
  )
    return null;
  const polar = polars.find(p => p === wing);
  const launchDwellS = Number(dwell);
  if (!polar || !/^\d{1,5}$/.test(dwell) || launchDwellS > MAX_DWELL_SECONDS) return null;
  const [speed, ...legSpeeds] = [average, ...parts].map(n => (/^\d{1,3}(?:\.\d{1,2})?$/.test(n) ? Number(n) : NaN));
  if (
    !speed ||
    speed < MIN_SPEED_KMH ||
    speed > MAX_SPEED_KMH ||
    !legSpeeds.every(n => n >= MIN_LEG_SPEED_KMH && n <= MAX_LEG_SPEED_KMH)
  )
    return null;
  return {
    model,
    cycle: Number(epoch),
    buildId,
    startMs,
    polar,
    speed: speed / KPH_PER_MPS,
    launchDwellS,
    legSpeeds: legSpeeds.map(n => n / KPH_PER_MPS)
  };
}
