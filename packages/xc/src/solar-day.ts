import { solarDayWindow } from '@av/contracts/xc-day';
export { solarDayIndex } from '@av/contracts/xc-day';

export interface XcFrameMeta {
  readonly id: string;
  readonly validTime: string;
  readonly validMs: number;
}

function localSolarDayWindow(lonDeg: number, refMs: number) {
  const { index, startMs, endMs } = solarDayWindow(lonDeg, refMs);
  return { date: new Date(index * 86_400_000).toISOString().slice(0, 10), startMs, endMs };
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

/**
 * Chronological frames falling inside the local solar date `date` (`YYYY-MM-DD`) at `lonDeg`.
 * Returns `outOfHorizon: true` and `frames: []` when no mapped frames belong to that local solar day.
 */
export function selectSolarDateFrames(
  frames: readonly XcFrameMeta[],
  lonDeg: number,
  date: string
): { date: string; frames: XcFrameMeta[]; outOfHorizon: boolean } {
  const utcMidnight = Number.isFinite(lonDeg) && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00.000Z`) : NaN;
  if (!Number.isFinite(utcMidnight) || new Date(utcMidnight).toISOString().slice(0, 10) !== date) {
    return { date, frames: [], outOfHorizon: true };
  }
  const win = localSolarDayWindow(lonDeg, utcMidnight + Math.round((12 - lonDeg / 15) * 3_600_000));
  const picked = frames.filter(f => f.validMs >= win.startMs && f.validMs < win.endMs);
  return { date: win.date, frames: picked, outOfHorizon: !picked.length };
}
