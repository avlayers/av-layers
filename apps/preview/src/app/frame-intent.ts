/** Frames to prepare, most urgent first, and how many lead the list at full detail. */
interface FrameIntent { readonly frames: readonly string[]; readonly near: number }

/** Off Wi-Fi, the hours either side of the selected one that background preparation reaches: about the Clock's visible tape. */
const BOUNDED_RADIUS = 6;
/** Size of that off-Wi-Fi window: the selected hour, `BOUNDED_RADIUS` either side, and the next day's hour. */
export const BOUNDED_FRAMES = 2 * BOUNDED_RADIUS + 2;

/**
 * Selected, scrub neighbours, day targets, then the rest outward. `near` counts the selected frame,
 * its neighbours and the day targets; a constrained network keeps only the selected frame and the next.
 * `bounded` (off Wi-Fi) keeps the next day's target and `BOUNDED_RADIUS` hours either side.
 */
export function frameIntent(frames: readonly string[], selected: string, direction: -1 | 1, dayTargets: readonly string[], constrained = false, bounded = false): FrameIntent {
  const index = frames.indexOf(selected);
  if (index < 0) return { frames: [], near: 0 };
  const known = new Set(frames), out: string[] = [], seen = new Set<string>();
  const push = (frame: string | undefined) => { if (frame !== undefined && known.has(frame) && !seen.has(frame)) { seen.add(frame); out.push(frame); } };
  push(selected);
  for (const step of [direction, -direction, 2 * direction]) push(frames[index + step]);
  for (const frame of bounded ? dayTargets.filter(target => frames.indexOf(target) > index).slice(0, 1) : dayTargets) push(frame);
  const near = constrained ? Math.min(2, out.length) : out.length;
  for (let radius = 1; radius <= (bounded ? BOUNDED_RADIUS : frames.length); radius++) { push(frames[index + radius * direction]); push(frames[index - radius * direction]); }
  return { frames: out, near };
}
