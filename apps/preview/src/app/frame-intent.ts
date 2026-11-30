/** Frames to prepare, most urgent first, and how many lead the list at full detail. */
interface FrameIntent { readonly frames: readonly string[]; readonly near: number }

/**
 * Selected, scrub neighbours, day targets, then the rest outward. `near` counts the selected frame,
 * its neighbours and the day targets; a constrained network keeps only the selected frame and the next.
 */
export function frameIntent(frames: readonly string[], selected: string, direction: -1 | 1, dayTargets: readonly string[], constrained = false): FrameIntent {
  const index = frames.indexOf(selected);
  if (index < 0) return { frames: [], near: 0 };
  const known = new Set(frames), out: string[] = [], seen = new Set<string>();
  const push = (frame: string | undefined) => { if (frame !== undefined && known.has(frame) && !seen.has(frame)) { seen.add(frame); out.push(frame); } };
  push(selected);
  for (const step of [direction, -direction, 2 * direction]) push(frames[index + step]);
  for (const frame of dayTargets) push(frame);
  const near = constrained ? Math.min(2, out.length) : out.length;
  for (let radius = 1; radius < frames.length; radius++) { push(frames[index + radius * direction]); push(frames[index - radius * direction]); }
  return { frames: out, near };
}
