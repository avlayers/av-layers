/** Keyboard time steps shared by the global shortcuts and the focused rail, so a key means the same either way. */

/** The frame `step` frames from `index`, clamped to the run. */
export function stepFrameIndex(frames: readonly { validTime: string }[], index: number, step: number): number {
  if (!frames.length) return -1;
  return Math.max(0, Math.min(frames.length - 1, index + step));
}

/** The frame nearest the same instant `step` days away, within the run; -1 without a selection. */
export function stepDayIndex(frames: readonly { validTime: string }[], index: number, step: number): number {
  const from = frames[index];
  if (!from) return -1;
  const target = Date.parse(from.validTime) + step * 86_400_000;
  let best = index;
  frames.forEach((frame, i) => { if (Math.abs(Date.parse(frame.validTime) - target) < Math.abs(Date.parse(frames[best]!.validTime) - target)) best = i; });
  return best;
}
