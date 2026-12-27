/** Local solar day framing rolling over at 03:00 local solar time. */

const SOLAR_ROLLOVER_HOUR = 3;
const DAY_MS = 86_400_000;

export interface XcFrameMeta {
  readonly id: string;
  readonly validTime: string;
  readonly validMs: number;
}

/** Integer local solar day index rolling over at 03:00 local solar time at `lonDeg`. */
export function solarDayIndex(lonDeg: number, refMs: number): number {
  return Math.floor((refMs + (lonDeg / 15 - SOLAR_ROLLOVER_HOUR) * 3_600_000) / DAY_MS);
}

/**
 * Local solar day key (`YYYY-MM-DD`) and `[startMs, endMs)` bounds rolling over at 03:00 local solar time at `lonDeg`.
 * Keeps afternoon convective hours unbroken across `03:00 UTC` on global `wrapLongitude` grids (`GFS`).
 */
function localSolarDayWindow(lonDeg: number, refMs: number): { date: string; startMs: number; endMs: number } {
  const offsetMs = (lonDeg / 15 - SOLAR_ROLLOVER_HOUR) * 3_600_000;
  const dayIndex = Math.floor((refMs + offsetMs) / DAY_MS);
  const startMs = dayIndex * DAY_MS - offsetMs;
  const date = new Date((dayIndex + 0.5) * DAY_MS).toISOString().slice(0, 10);
  return { date, startMs, endMs: startMs + DAY_MS };
}

/**
 * Chronological frames falling inside the local solar day at `lonDeg` containing `refMs`.
 * Returns `outOfHorizon: true` and `frames: []` when `refMs` lies outside the mapped frame span.
 */
export function selectSolarDayFrames(
  frames: readonly XcFrameMeta[],
  lonDeg: number,
  refMs: number
): { date: string; frames: XcFrameMeta[]; outOfHorizon: boolean } {
  if (!frames.length) return { date: localSolarDayWindow(lonDeg, refMs).date, frames: [], outOfHorizon: true };
  const firstMs = frames[0]!.validMs, lastMs = frames.at(-1)!.validMs;
  const firstStepMs = frames.length > 1 ? Math.max(1_800_000, frames[1]!.validMs - firstMs) : 3_600_000;
  const lastStepMs = frames.length > 1 ? Math.max(1_800_000, lastMs - frames.at(-2)!.validMs) : 3_600_000;
  if (refMs < firstMs - firstStepMs * 0.5 || refMs > lastMs + lastStepMs * 0.5) {
    return { date: localSolarDayWindow(lonDeg, refMs).date, frames: [], outOfHorizon: true };
  }
  const clampedRefMs = Math.min(lastMs, Math.max(firstMs, refMs));
  const win = localSolarDayWindow(lonDeg, clampedRefMs);
  const picked = frames.filter(f => f.validMs >= win.startMs && f.validMs < win.endMs);
  return { date: win.date, frames: picked, outOfHorizon: !picked.length };
}
