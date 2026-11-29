/** Frames to prepare, most urgent first: selected, scrub neighbours, day targets, then the rest outward. */
export function frameIntent(frames: readonly string[], selected: string, direction: -1 | 1, dayTargets: readonly string[]): string[] {
  const index = frames.indexOf(selected);
  if (index < 0) return [];
  const known = new Set(frames), out: string[] = [], seen = new Set<string>();
  const push = (frame: string | undefined) => { if (frame !== undefined && known.has(frame) && !seen.has(frame)) { seen.add(frame); out.push(frame); } };
  push(selected);
  for (const step of [direction, -direction, 2 * direction]) push(frames[index + step]);
  for (const frame of dayTargets) push(frame);
  for (let radius = 1; radius < frames.length; radius++) { push(frames[index + radius * direction]); push(frames[index - radius * direction]); }
  return out;
}
