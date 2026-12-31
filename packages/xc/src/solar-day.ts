import { DAY_MS, HOUR_MS } from '@av/contracts/time';
import { solarDayWindow } from '@av/contracts/xc-day';
export { solarDayIndex } from '@av/contracts/xc-day';

const MIN_FRAME_STEP_MS = HOUR_MS / 2;

export interface XcFrameMeta {
  readonly id: string;
  readonly validTime: string;
  readonly validMs: number;
}

function localSolarDayWindow(lonDeg: number, refMs: number) {
  const { index, startMs, endMs } = solarDayWindow(lonDeg, refMs);
  return { date: new Date(index * DAY_MS).toISOString().slice(0, 10), startMs, endMs };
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
  const firstMs = frames[0]?.validMs ?? Infinity, lastMs = frames.at(-1)?.validMs ?? -Infinity;
  const firstStepMs = frames.length > 1 ? Math.max(MIN_FRAME_STEP_MS, frames[1]!.validMs - firstMs) : HOUR_MS;
  const lastStepMs = frames.length > 1 ? Math.max(MIN_FRAME_STEP_MS, lastMs - frames.at(-2)!.validMs) : HOUR_MS;
  const outside = !frames.length || refMs < firstMs - firstStepMs * 0.5 || refMs > lastMs + lastStepMs * 0.5;
  const { date, startMs, endMs } = localSolarDayWindow(lonDeg, outside ? refMs : Math.min(lastMs, Math.max(firstMs, refMs)));
  const picked = outside ? [] : frames.filter(f => f.validMs >= startMs && f.validMs < endMs);
  return { date, frames: picked, outOfHorizon: !picked.length };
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
  const win = localSolarDayWindow(lonDeg, utcMidnight + Math.round((12 - lonDeg / 15) * HOUR_MS));
  const picked = frames.filter(f => f.validMs >= win.startMs && f.validMs < win.endMs);
  return { date: win.date, frames: picked, outOfHorizon: !picked.length };
}
