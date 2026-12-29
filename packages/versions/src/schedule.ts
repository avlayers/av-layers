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

const kmh = (mps: number): number => Math.round(mps * 360) / 100;
export function encodeSchedule(value: Schedule<string>): string {
  const { model, cycle, buildId, startMs, polar, speed, launchDwellS, legSpeeds } = value;
  return [1, model, cycle, buildId, startMs, polar, kmh(speed), Math.round(launchDwellS), ...legSpeeds.map(kmh)].join();
}

export function readSchedule<P extends string>(
  text: string | null,
  startMs: number,
  legs: number,
  polars: readonly P[]
): Schedule<P> | null {
  if (!text || text.length > 256 || legs < 1 || legs > 12 || !Number.isSafeInteger(startMs)) return null;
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
  if (!polar || !/^\d{1,5}$/.test(dwell) || launchDwellS > 43_200) return null;
  const [speed, ...legSpeeds] = [average, ...parts].map(n => (/^\d{1,3}(?:\.\d{1,2})?$/.test(n) ? Number(n) : NaN));
  if (!speed || speed < 5 || speed > 80 || !legSpeeds.every(n => n >= 1.8 && n <= 150)) return null;
  return {
    model,
    cycle: Number(epoch),
    buildId,
    startMs,
    polar,
    speed: speed / 3.6,
    launchDwellS,
    legSpeeds: legSpeeds.map(n => n / 3.6)
  };
}
