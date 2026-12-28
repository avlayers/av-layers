import { solarDayWindow } from '@av/contracts/xc-solar';
export { solarDayIndex } from '@av/contracts/xc-solar';

export interface XcFrameMeta {
  readonly id: string;
  readonly validTime: string;
  readonly validMs: number;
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
  const firstStepMs = frames.length > 1 ? Math.max(1_800_000, frames[1]!.validMs - firstMs) : 3_600_000;
  const lastStepMs = frames.length > 1 ? Math.max(1_800_000, lastMs - frames.at(-2)!.validMs) : 3_600_000;
  const outside = !frames.length || refMs < firstMs - firstStepMs * 0.5 || refMs > lastMs + lastStepMs * 0.5;
  const { index, startMs, endMs } = solarDayWindow(lonDeg, outside ? refMs : Math.min(lastMs, Math.max(firstMs, refMs)));
  const date = new Date((index + 0.5) * 86_400_000).toISOString().slice(0, 10);
  const picked = outside ? [] : frames.filter(f => f.validMs >= startMs && f.validMs < endMs);
  return { date, frames: picked, outOfHorizon: !picked.length };
}
