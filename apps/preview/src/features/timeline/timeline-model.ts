export interface TimelineFrame { readonly id: string; readonly validTime: string }

export function frameIndexFor(frames: readonly { validTime: string }[], requested: string | null, now: number): number {
  if (requested) {
    const exact = frames.findIndex(frame => frame.validTime === requested);
    if (exact >= 0) return exact;
    const target = Date.parse(requested);
    if (Number.isFinite(target)) {
      let best = 0;
      let distance = Number.POSITIVE_INFINITY;
      frames.forEach((frame, index) => {
        const delta = Math.abs(Date.parse(frame.validTime) - target);
        if (delta < distance) { best = index; distance = delta; }
      });
      return best;
    }
  }
  let best = 0;
  let bestAt = Number.NEGATIVE_INFINITY;
  frames.forEach((frame, index) => {
    const at = Date.parse(frame.validTime);
    if (at <= now && at >= bestAt) { best = index; bestAt = at; }
  });
  return best;
}

/** Whether `requested` lies outside what `frames` cover: before the first, or more than one frame step after the last. */
export function outsideFrames(frames: readonly { validTime: string }[], requested: string | null): boolean {
  const target = Date.parse(requested ?? ''), first = Date.parse(frames[0]?.validTime ?? ''), last = Date.parse(frames.at(-1)?.validTime ?? '');
  if (!Number.isFinite(target) || !Number.isFinite(first)) return false;
  const step = frames.length > 1 ? last - Date.parse(frames.at(-2)!.validTime) : 0;
  return target < first || target > last + step;
}
